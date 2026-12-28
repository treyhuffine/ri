import fs from 'node:fs';
import path from 'node:path';
import { uuidv7 } from 'uuidv7';
import { describe, expect, it, vi } from 'vitest';
import { _resetReservations, assertNotReserved, reservationOver } from './reservations';
import { _forgetRunning, activeRestores, applyRestore, planRestore, recoverRestores, restoreStatus, settleRestore } from './restore';
import { ask, at, base, conflicts, everything, files, folder, put, repo, restore, sh, text, turn, inTemporaryFolder } from '@/test/fixtures/restore-folders';
import type { RestoreRequest, RestoreResult } from './restore-types';

inTemporaryFolder();

const MUTATIONS = ['unlink', 'rmdir', 'mkdir', 'symlink', 'open', 'rename'] as const;

/** Run `act` with the nth write to the folder going wrong. Returns whether there was an nth. */
async function failAt(n: number, wrong: () => Promise<never>, act: () => Promise<void>): Promise<boolean> {
  let count = 0;
  let hit = false;
  for (const name of MUTATIONS) {
    const real = fs.promises[name] as (...args: unknown[]) => Promise<unknown>;
    vi.spyOn(fs.promises, name).mockImplementation((async (...args: unknown[]) => {
      // Links name their target first, and the link second.
      const place = String(name === 'symlink' ? args[1] : args[0]);
      if (place.startsWith(`${folder}/`) && !hit && !(name === 'open' && args[1] !== 'wx') && ++count === n) {
        hit = true;
        return wrong();
      }
      return real.apply(fs.promises, args);
    }) as never);
  }
  try {
    await act();
  } finally {
    for (const name of MUTATIONS) vi.mocked(fs.promises[name]).mockRestore();
  }
  return hit;
}

describe('when something goes wrong', () => {
  const SMALL = "echo 2 > src/a.ts; rm kept.txt; mkdir made; echo new > made/new.ts; ln -s x link; rm old; echo f > old2; chmod +x src/b.ts";
  async function ready(): Promise<{ request: RestoreRequest; hash: string; now: Record<string, string> }> {
    repo();
    fs.symlinkSync('kept.txt', at('old'));
    const request = ask(await turn(SMALL));
    return { request, hash: (await planRestore(request)).hash, now: everything() };
  }

  it('puts every file back when any single write fails', async () => {
    const { request, hash, now } = await ready();
    let n = 0;
    for (;;) {
      const each = { ...request, id: uuidv7() };
      let result: RestoreResult | undefined;
      const hit = await failAt(++n, () => Promise.reject(Object.assign(new Error('EIO'), { code: n % 2 ? 'EIO' : 'ENOSPC' })), async () => {
        const answer = await applyRestore(each, hash, false);
        result = answer.ok ? answer.result : undefined;
      });
      if (!hit) {
        expect(result!.state).toBe('done');
        break;
      }
      // A folder that can't be removed isn't worth undoing a restore over.
      if (result!.state === 'done') {
        await restore(ask(result!.step!));
        sh('mkdir -p made');
        continue;
      }
      expect([n, result!.state]).toEqual([n, 'put_back']);
      expect(result!.problem).toBeTruthy();
      expect([n, everything()]).toEqual([n, now]);
      expect(reservationOver([folder])).toBeNull();
    }
    expect(n).toBeGreaterThan(8);
  }, 60_000);

  it('puts every file back at the next start when it dies at any write', async () => {
    const { request, hash, now } = await ready();
    let n = 0;
    for (;;) {
      const each = { ...request, id: uuidv7() };
      const never = new Promise<never>(() => {});
      let died!: () => void;
      const death = new Promise<void>((resolve) => { died = resolve; });
      let finished = false;
      const hit = await failAt(++n, () => { died(); return never; }, async () => {
        await Promise.race([death, applyRestore(each, hash, false).then(() => { finished = true; })]);
      });
      if (!hit) {
        expect(finished).toBe(true);
        break;
      }
      expect((await restoreStatus(each.id))!.state).toBe('applying');
      expect(activeRestores()).toContain(each.id);
      _forgetRunning();
      _resetReservations();
      await recoverRestores();
      expect([n, await restoreStatus(each.id)]).toMatchObject([n, { state: 'put_back', problem: 'Ri stopped before it finished.' }]);
      expect([n, everything()]).toEqual([n, now]);
      expect(reservationOver([folder])).toBeNull();
    }
    expect(n).toBeGreaterThan(8);
  }, 60_000);

  it('stops when a file changes as it gets to it, keeping that edit and putting the others back', async () => {
    const { request, hash, now } = await ready();
    let result!: RestoreResult;
    await failAt(4, async () => {
      put('src/a.ts', 'typed just now\n');
      throw new Error('and then this');
    }, async () => {
      const answer = await applyRestore(request, hash, false);
      if (answer.ok) result = answer.result;
    });
    expect(result.state).toBe('put_back');
    expect(result.files.find((file) => file.path === 'src/a.ts')).toMatchObject({ state: 'changed_by_someone' });
    expect(everything()).toEqual({ ...now, 'src/a.ts': everything()['src/a.ts'] });
    expect(text('src/a.ts')).toBe('typed just now\n');
  });

  it('leaves an edit that happens to be what it would have written, to a file it never got to', async () => {
    const { request, hash, now } = await ready();
    let result!: RestoreResult;
    // The person puts the next file back themselves, just as this fails.
    await failAt(1, async () => {
      put('src/a.ts', 'one\ntwo\n');
      throw new Error('and then this');
    }, async () => {
      const answer = await applyRestore(request, hash, false);
      if (answer.ok) result = answer.result;
    });
    expect(result.state).toBe('put_back');
    expect(result.files.find((file) => file.path === 'src/a.ts')).toMatchObject({ state: 'changed_by_someone' });
    expect(text('src/a.ts')).toBe('one\ntwo\n');
    expect(everything()).toEqual({ ...now, 'src/a.ts': everything()['src/a.ts'] });
  });

  it('settles by itself when a file changed right before it would have been replaced', async () => {
    const { request, hash, now } = await ready();
    const open = fs.promises.open.bind(fs.promises);
    vi.spyOn(fs.promises, 'open').mockImplementation(async (...args) => {
      if (args[1] === 'wx' && String(args[0]).startsWith(`${at('src')}/`)) put('src/a.ts', 'typed just now\n');
      return open(...args);
    });
    const answer = await applyRestore(request, hash, false);
    vi.mocked(fs.promises.open).mockRestore();
    expect(answer).toMatchObject({ ok: true, result: { state: 'put_back' } });
    expect(text('src/a.ts')).toBe('typed just now\n');
    expect(everything()).toEqual({ ...now, 'src/a.ts': everything()['src/a.ts'] });
    expect(reservationOver([folder])).toBeNull();
  });

  it('asks a person when it can\'t put a file back, holds the folder until they answer, and can try again', async () => {
    const { request, hash, now } = await ready();
    // Every write from here fails, so nothing can go back either.
    const rename = vi.spyOn(fs.promises, 'rename').mockRejectedValue(Object.assign(new Error('EACCES'), { code: 'EACCES' }));
    const symlink = vi.spyOn(fs.promises, 'symlink').mockRejectedValue(Object.assign(new Error('EACCES'), { code: 'EACCES' }));
    const answer = await applyRestore(request, hash, false);
    expect(answer).toMatchObject({ ok: true, result: { state: 'needs_attention', problem: "Ri isn't allowed to write one of the files." } });
    expect(answer.ok && answer.result.files.some((file) => file.state === 'failed')).toBe(true);
    expect(() => assertNotReserved([at('src')])).toThrow(/didn't finish/);
    // A restart keeps holding it.
    _resetReservations();
    await recoverRestores();
    expect(() => assertNotReserved([folder])).toThrow(/didn't finish/);
    expect((await settleRestore(request.id, 'put_back'))!.state).toBe('needs_attention');
    rename.mockRestore();
    symlink.mockRestore();
    expect((await settleRestore(request.id, 'put_back'))!.state).toBe('put_back');
    expect(everything()).toEqual(now);
    expect(() => assertNotReserved([folder])).not.toThrow();
  });

  it('can be left as it is instead, and undone later', async () => {
    const { request, hash, now } = await ready();
    vi.spyOn(fs.promises, 'rename').mockRejectedValue(new Error('no'));
    vi.spyOn(fs.promises, 'symlink').mockRejectedValue(new Error('no'));
    await applyRestore(request, hash, false);
    vi.mocked(fs.promises.rename).mockRestore();
    vi.mocked(fs.promises.symlink).mockRestore();
    const kept = await settleRestore(request.id, 'keep');
    expect(kept!.state).toBe('kept');
    // The two it removed, out of the six it was to change.
    expect(Object.keys(files(await planRestore(ask(kept!.step!))))).toHaveLength(kept!.fileCount);
    expect(kept!.fileCount).toBeLessThan(6);
    expect(() => assertNotReserved([folder])).not.toThrow();
    expect((await restore(ask(kept!.step!))).state).toBe('done');
    expect(everything()).toEqual(now);
  });

  it('says so when a restored file is changed again right away', async () => {
    const { request, hash } = await ready();
    const real = fs.promises.rename.bind(fs.promises);
    vi.spyOn(fs.promises, 'rename').mockImplementation(async (from, to) => {
      await real(from, to);
      if (String(to).endsWith('a.ts')) fs.writeFileSync(at('src/a.ts'), 'a watcher rewrote it\n');
    });
    const answer = await applyRestore(request, hash, false);
    expect(answer).toMatchObject({ ok: true, result: { state: 'done', files: [{ path: 'src/a.ts', state: 'changed_by_someone' }] } });
    // That edit was never the restore's, so undoing it leaves that be.
    vi.mocked(fs.promises.rename).mockRestore();
    const undo = await planRestore(ask((answer as { result: RestoreResult }).result.step!));
    expect(conflicts(undo)).toEqual({ 'src/a.ts': 'changed_since' });
  });

  it('counts only what it wrote as its own, whatever else happened before a person settled it', async () => {
    const { request, hash } = await ready();
    vi.spyOn(fs.promises, 'rename').mockRejectedValue(new Error('no'));
    vi.spyOn(fs.promises, 'symlink').mockRejectedValue(new Error('no'));
    await applyRestore(request, hash, false);
    vi.mocked(fs.promises.rename).mockRestore();
    vi.mocked(fs.promises.symlink).mockRestore();
    put('mine.txt', 'written while it waited\n');
    put('src/b.ts', 'and this\n');
    const kept = await settleRestore(request.id, 'keep');
    const undo = ask(kept!.step!);
    const touched = [...Object.keys(files(await planRestore(undo))), ...Object.keys(conflicts(await planRestore(undo)))];
    expect(touched).not.toContain('mine.txt');
    await restore(undo, true);
    expect(text('mine.txt')).toBe('written while it waited\n');
    expect(text('src/b.ts')).toBe('and this\n');
  });

  it('puts back around somebody\'s edit to a file that also changed its capitals', async () => {
    repo();
    const steps = [await turn('rm src/a.ts kept.txt'), await turn('echo again > src/A.ts')];
    const request = ask(...steps);
    const { hash } = await planRestore(request);
    let died!: () => void;
    const death = new Promise<void>((resolve) => { died = resolve; });
    // Dies as it writes the last file, and the person saves the other one before Ri starts again.
    vi.spyOn(fs.promises, 'rename').mockImplementation(() => { died(); return new Promise(() => {}); });
    void applyRestore(request, hash, false);
    await death;
    vi.mocked(fs.promises.rename).mockRestore();
    put('src/a.ts', 'typed since\n');
    _forgetRunning();
    _resetReservations();
    await recoverRestores();
    expect(text('src/a.ts')).toBe('typed since\n');
    expect(fs.existsSync(at('kept.txt'))).toBe(false);
  });

  it('lets go of the folder when a full disk that kept an answer from being saved has room again', async () => {
    const { request, hash } = await ready();
    const journals = path.join(base, 'work', 'turn-snapshots', 'home', 'restores');
    vi.spyOn(fs.promises, 'rename').mockRejectedValue(new Error('no'));
    vi.spyOn(fs.promises, 'symlink').mockImplementation(async () => {
      fs.chmodSync(journals, 0o500);
      throw new Error('no');
    });
    expect(await applyRestore(request, hash, false)).toMatchObject({ ok: true, result: { state: 'needs_attention' } });
    vi.mocked(fs.promises.rename).mockRestore();
    vi.mocked(fs.promises.symlink).mockRestore();
    await expect(settleRestore(request.id, 'keep')).rejects.toThrow();
    expect(() => assertNotReserved([folder])).toThrow(/didn't finish/);
    fs.chmodSync(journals, 0o700);
    expect((await settleRestore(request.id, 'keep'))!.state).toBe('kept');
    expect(() => assertNotReserved([folder])).not.toThrow();
  });

  it('starts no other restore until how the last one ended is on disk', async () => {
    const { request, hash, now } = await ready();
    const journals = path.join(base, 'work', 'turn-snapshots', 'home', 'restores');
    vi.spyOn(fs.promises, 'symlink').mockImplementationOnce(async () => {
      fs.chmodSync(journals, 0o500);
      throw Object.assign(new Error('ENOSPC'), { code: 'ENOSPC' });
    });
    expect(await applyRestore(request, hash, false)).toMatchObject({ ok: true, result: { state: 'put_back', problem: 'The disk is full.' } });
    vi.mocked(fs.promises.symlink).mockRestore();
    const again = { ...request, id: uuidv7() };
    await expect(applyRestore(again, hash, false)).rejects.toThrow();
    expect(everything()).toEqual(now);
    fs.chmodSync(journals, 0o700);
    expect((await applyRestore(again, hash, false))).toMatchObject({ ok: true, result: { state: 'done' } });
    const restored = everything();
    _forgetRunning();
    _resetReservations();
    await recoverRestores();
    expect(everything()).toEqual(restored);
  });
});
