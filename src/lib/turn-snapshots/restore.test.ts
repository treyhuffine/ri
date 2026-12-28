import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { runnerState } from '@/lib/runner/live-state';
import { assertNotReserved, reservationOver } from './reservations';
import { applyRestore, planRestore, restoreStatus } from './restore';
import { ask, at, base, conflicts, everything, files, folder, git, gitState, put, repo, restore, text, turn, inTemporaryFolder } from '@/test/fixtures/restore-folders';
import type { RestoreStep } from './restore-types';
import { ignoresCase, storeDir } from './store';
import { storeGitOk } from './git';

inTemporaryFolder();

/** What a chat that was also at work here saw, as another chat's restore is told. */
const seen = (step: RestoreStep, when: { beganFirst?: boolean; endedLast?: boolean } = {}) =>
  step.roots.map(({ store, path: place, before, after }) => ({ store, path: place, before, after, beganFirst: false, endedLast: false, ...when }));

const WORK = `
  printf 'one\\nchanged\\n' > src/a.ts
  rm kept.txt
  mkdir -p made/deep; echo new > made/deep/new.ts
  printf '\\000\\001' > pic.bin
  chmod +x src/b.ts
  ln -s src/a.ts link`;

describe('restoring to before a turn', () => {
  it('puts back edits, deletes, adds, binary files, links and the executable bit, and leaves everything else and Git alone', async () => {
    repo();
    put('src/a.ts', 'one\nmine, uncommitted\n');
    put('staged.txt', 'staged\n');
    git(folder, 'add', 'staged.txt', 'src/a.ts');
    put('staged.txt', 'staged, then edited\n');
    put('untracked.txt', 'mine\n');
    put('.env', 'SECRET=1\n');
    put('ignored/cache', 'cache\n');
    const before = everything();
    const step = await turn(WORK);
    // Somebody's own work since, in files the chat never touched.
    put('later.txt', 'later\n');
    put('.env', 'SECRET=2\n');
    const state = gitState();
    const request = ask(step);
    const plan = await planRestore(request);
    expect(plan).toMatchObject({ status: 'ready', blockers: [], unknownTurns: 0 });
    expect(files(plan)).toEqual({ 'src/a.ts': 'write', 'src/b.ts': 'write', 'kept.txt': 'create', 'made/deep/new.ts': 'delete', 'pic.bin': 'delete', link: 'delete' });
    expect(plan.roots[0]!.files.filter((file) => file.staged).map((file) => file.path)).toEqual(['src/a.ts']);
    expect(plan.roots[0]!.kept).toEqual({ count: 1, examples: ['later.txt'] });
    // Looking changes nothing.
    expect(everything()['made/deep/new.ts']).toBeDefined();

    const result = await restore(request);
    expect(result).toMatchObject({ state: 'done', problem: null, fileCount: 6, files: [] });
    expect(everything()).toEqual({ ...before, 'later.txt': everything()['later.txt'], '.env': everything()['.env'] });
    expect(text('later.txt')).toBe('later\n');
    expect(text('.env')).toBe('SECRET=2\n');
    expect(gitState()).toBe(state);
    expect(() => assertNotReserved([folder])).not.toThrow();
  });

  it('undoes itself the same way', async () => {
    repo();
    const step = await turn(WORK);
    const after = everything();
    const result = await restore(ask(step));
    expect(result.step).not.toBeNull();
    expect((await restore(ask(result.step!))).state).toBe('done');
    expect(everything()).toEqual(after);
  });

  it('goes back past several turns and an earlier restore, keeping what was edited in between only when it can', async () => {
    repo();
    const before = everything();
    const one = await turn("echo 1 > src/a.ts; echo x > x.txt");
    const two = await turn("echo 2 > src/a.ts; rm x.txt; echo 2 > y.txt");
    const undone = await restore(ask(two));
    expect(text('src/a.ts')).toBe('1\n');
    const three = await turn("echo 3 > src/a.ts");
    expect((await restore(ask(one, two, undone.step!, three))).state).toBe('done');
    expect(everything()).toEqual(before);
  });

  it('works in a folder without Git, and across a linked folder', async () => {
    put('notes.md', 'notes\n');
    const linked = path.join(base, 'linked');
    fs.mkdirSync(linked);
    fs.writeFileSync(path.join(linked, 'data.csv'), 'a,b\n');
    const before = [everything(), everything(linked)];
    const step = await turn('echo changed > notes.md; echo more >> ../linked/data.csv; echo n > ../linked/new', [folder, linked]);
    const plan = await planRestore(ask(step));
    expect(plan.roots.map((root) => [root.label, root.kind, root.fileCount])).toEqual([[null, 'folder', 1], ['linked', 'folder', 2]]);
    expect((await restore(ask(step))).state).toBe('done');
    expect([everything(), everything(linked)]).toEqual(before);
  });

  it('lets a file and a folder trade places', async () => {
    put('thing', 'a file\n');
    put('other/inner.txt', 'inside\n');
    const before = everything();
    const step = await turn('rm thing; mkdir thing; echo in > thing/file; rm -r other; echo now a file > other');
    expect((await restore(ask(step))).state).toBe('done');
    expect(everything()).toEqual(before);
  });

  it('takes names that differ only in their case for one file where the disk does', async () => {
    repo();
    const before = everything();
    const ignores = ignoresCase(folder);
    const one = await turn('rm src/a.ts');
    const two = await turn('echo other > src/A.ts');
    const request = ask(one, two);
    expect(files(await planRestore(request))).toEqual(ignores ? { 'src/A.ts': 'write' } : { 'src/A.ts': 'delete', 'src/a.ts': 'create' });
    const result = await restore(request);
    // The name can keep its capitals on a Mac, which Git doesn't notice there.
    if (ignores) expect(Object.values(everything()).sort()).toEqual(Object.values(before).sort());
    else expect(everything()).toEqual(before);
    expect(text('src/a.ts')).toBe('one\ntwo\n');
    await restore(ask(result.step!));
    expect(text('src/A.ts')).toBe('other\n');
  });

  it('keeps commits, and says so', async () => {
    repo();
    const step = await turn(() => {
      put('src/a.ts', 'committed\n');
      git(folder, 'commit', '-qam', 'by the turn');
    });
    const head = git(folder, 'rev-parse', 'HEAD');
    const request = ask(step);
    expect((await planRestore(request)).roots[0]).toMatchObject({ commitsStay: true, fileCount: 1 });
    await restore(request);
    expect(git(folder, 'rev-parse', 'HEAD')).toBe(head);
    expect(text('src/a.ts')).toBe('one\ntwo\n');
    expect(git(folder, 'status', '--porcelain')).toBe('M src/a.ts');
  });

  it.each([
    ['in the turn, with a commit on it', () => { git(folder, 'checkout', '-qb', 'made'); put('src/a.ts', 'x\n'); git(folder, 'commit', '-qam', 'work'); }, () => {}],
    ['in the turn, without one', () => { git(folder, 'checkout', '-qb', 'made'); put('src/a.ts', 'x\n'); }, () => {}],
    ['by the person since', () => { put('src/a.ts', 'x\n'); }, () => { git(folder, 'checkout', '-qb', 'made'); git(folder, 'commit', '-qam', 'work'); }],
  ])('works across a new branch made %s, and stays on it', async (_, work, since) => {
    repo();
    const step = await turn(work);
    since();
    const [head, request] = [git(folder, 'rev-parse', 'HEAD'), ask(step)];
    expect((await planRestore(request)).roots[0]).toMatchObject({ problem: null, branch: 'made', fileCount: 1 });
    await restore(request);
    expect(text('src/a.ts')).toBe('one\ntwo\n');
    expect([git(folder, 'branch', '--show-current'), git(folder, 'rev-parse', 'HEAD')]).toEqual(['made', head]);
  });

  it('names every file it will change, and changes many without a Git process for each', async () => {
    repo();
    const step = await turn(() => { for (let i = 0; i < 501; i++) put(`many/${String(i).padStart(3, '0')}.txt`, `${i}\n`); });
    const plan = await planRestore(ask(step));
    expect(plan.roots[0]!.files).toHaveLength(501);
    const edited = await turn(() => { for (let i = 0; i < 501; i++) put(`many/${String(i).padStart(3, '0')}.txt`, `${i} edited\n`); });
    const started = Date.now();
    expect(await restore(ask(edited))).toMatchObject({ state: 'done', fileCount: 501 });
    expect(Date.now() - started).toBeLessThan(30_000);
    expect(text('many/500.txt')).toBe('500\n');
  }, 60_000);

  it('minds nothing about a linked folder the chat never changed, and holds nobody up there', async () => {
    repo();
    const linked = path.join(base, 'linked');
    fs.mkdirSync(linked);
    git(linked, 'init', '-q', '-b', 'main');
    fs.writeFileSync(path.join(linked, 'lib.ts'), 'lib\n');
    git(linked, 'add', '-A');
    git(linked, 'commit', '-qm', 'first');
    const step = await turn(WORK, [folder, linked]);
    // Another chat works there, on a branch of its own.
    git(linked, 'checkout', '-q', '--orphan', 'other');
    runnerState.sessionInfo.set('other', { folders: { harness: 'claude', roots: [{ path: linked, label: null }] } } as never);
    runnerState.runningSessions.add('other');
    try {
      const request = { ...ask(step), linked: [] };
      const plan = await planRestore(request);
      expect(plan).toMatchObject({ status: 'ready', blockers: [], roots: [{ problem: null, fileCount: 6 }, { problem: null, fileCount: 0 }] });
      const applying = applyRestore(request, plan.hash, false);
      await vi.waitFor(() => { if (!reservationOver([folder])) throw new Error('not yet'); }, { timeout: 10_000, interval: 1 });
      expect(reservationOver([linked])).toBeNull();
      expect(await applying).toMatchObject({ ok: true, result: { state: 'done' } });
    } finally {
      runnerState.runningSessions.delete('other');
    }
  });

  it('keeps no picture of a plan nobody went on with', async () => {
    repo();
    const step = await turn(WORK);
    const refs = async () => (await storeGitOk(['for-each-ref', '--format=%(refname)', 'refs/ri/restores'], { gitDir: storeDir(step.roots[0]!.store) })).toString().trim();
    const request = ask(step);
    const { hash } = await planRestore(request);
    expect(await refs()).toBe('');
    put('src/a.ts', 'mine now\n');
    expect(await applyRestore(request, hash, false)).toMatchObject({ ok: false, refused: 'stale' });
    expect(await refs()).toBe('');
    // One that is carried out can be gone back from.
    await restore(request, true);
    expect((await refs()).split('\n').map((ref) => ref.split('/').at(-1))).toEqual(['after', 'before']);
  });

  it('answers a repeat with the first result, and has nothing to do the second time', async () => {
    repo();
    const step = await turn(WORK);
    const request = ask(step);
    const plan = await planRestore(request);
    const [one, two] = await Promise.all([applyRestore(request, plan.hash, false), applyRestore(request, plan.hash, false)]);
    expect(one).toEqual(two);
    put('src/a.ts', 'edited since\n');
    expect(await applyRestore(request, plan.hash, false)).toEqual(one);
    expect(text('src/a.ts')).toBe('edited since\n');
    put('src/a.ts', 'one\ntwo\n');
    expect((await planRestore(ask(step))).status).toBe('nothing');
  });
});

describe('what it refuses', () => {
  it('leaves files somebody else changed, and restores the rest only when told to', async () => {
    repo();
    put('env.local', 'x');
    const step = await turn(`${WORK}; echo theirs > shared.txt`);
    put('src/a.ts', 'one\nchanged\nand mine\n');
    put('shared.txt', 'edited by me\n');
    const request = ask(step);
    const plan = await planRestore(request);
    expect(plan.status).toBe('partial');
    expect(conflicts(plan)).toEqual({ 'src/a.ts': 'changed_since', 'shared.txt': 'changed_since' });
    expect(await applyRestore(request, plan.hash, false)).toMatchObject({ ok: false, refused: 'needs_choice' });
    expect(fs.existsSync(at('pic.bin'))).toBe(true);
    expect((await restore(request, true)).state).toBe('done');
    expect(text('src/a.ts')).toBe('one\nchanged\nand mine\n');
    expect(text('shared.txt')).toBe('edited by me\n');
    expect(fs.existsSync(at('pic.bin'))).toBe(false);
  });

  it('never removes the only copy left of what a file had', async () => {
    repo();
    put('draft.md', 'my draft\n');
    const step = await turn('mv draft.md chapter.md; mv src/b.ts src/c.ts; echo new > new.md');
    put('draft.md', 'another draft\n');
    const plan = await planRestore(ask(step));
    expect(files(plan)).toEqual({ 'src/b.ts': 'create', 'src/c.ts': 'delete', 'new.md': 'delete' });
    expect(conflicts(plan)).toEqual({ 'draft.md': 'changed_since', 'chapter.md': 'only_copy' });
    await restore(ask(step), true);
    expect([text('draft.md'), text('chapter.md'), text('src/b.ts')]).toEqual(['another draft\n', 'my draft\n', 'b\n']);
  });

  it('never removes what a person added to a file the chat then moved, edited on the way or not', async () => {
    repo();
    const lines = Array.from({ length: 30 }, (_, i) => `line ${i}`).join('\n');
    const steps = [await turn(() => { put('draft.md', `${lines}\n`); put('plan.md', `plan\n${lines}\n`); put('own.md', 'own\n'); })];
    fs.appendFileSync(at('draft.md'), 'my notes\n');
    fs.appendFileSync(at('plan.md'), 'my notes\n');
    steps.push(await turn('mv draft.md final.md; mv plan.md later.md; echo polished >> later.md; mv own.md moved.md'));
    const plan = await planRestore(ask(...steps));
    expect(files(plan)).toEqual({ 'moved.md': 'delete' });
    expect(conflicts(plan)).toEqual({ 'final.md': 'only_copy', 'later.md': 'only_copy' });
    await restore(ask(...steps), true);
    expect([text('final.md'), text('later.md')].every((each) => each.includes('my notes'))).toBe(true);
    // Going back past the move alone puts them where they were, notes and all.
    expect((await restore(ask(steps[1]!))).state).toBe('done');
    expect(text('draft.md')).toBe(`${lines}\nmy notes\n`);
    expect(fs.existsSync(at('final.md'))).toBe(false);
  });

  it('keeps an edited move whose first place is taken, and one out of a folder it may not write to any more', async () => {
    repo();
    const linked = path.join(base, 'linked');
    fs.mkdirSync(linked);
    fs.writeFileSync(path.join(linked, 'notes.md'), 'from the linked folder\n');
    put('guide.md', Array.from({ length: 30 }, (_, i) => `line ${i}`).join('\n'));
    const step = await turn('mv guide.md handbook.md; echo more >> handbook.md; mv ../linked/notes.md notes.md; echo n > new.md', [folder, linked]);
    put('guide.md', 'another guide\n');
    const plan = await planRestore({ ...ask(step), linked: [] });
    expect(plan.roots.map((root) => root.problem)).toEqual([null, 'not_linked']);
    expect(files(plan)).toEqual({ 'new.md': 'delete' });
    expect(conflicts(plan)).toEqual({ 'guide.md': 'changed_since', 'handbook.md': 'only_copy', 'notes.md': 'only_copy' });
  });

  it('leaves a file alone once Git ignores it, and says nothing about one that never changed', async () => {
    repo();
    put('same.json', 'as it was\n');
    const steps = [await turn(() => { put('local.json', 'made by the chat\n'); put('new.md', 'n\n'); })];
    fs.appendFileSync(at('.gitignore'), 'local.json\nsame.json\n');
    put('local.json', 'private\n');
    steps.push(await turn('echo again >> new.md'));
    const plan = await planRestore(ask(...steps));
    expect(files(plan)).toEqual({ 'new.md': 'delete' });
    expect(conflicts(plan)).toEqual({ 'local.json': 'changed_since' });
    // Only the ignore file itself changed since. The two it names are just out of the picture.
    expect(plan.roots[0]!.kept).toEqual({ count: 1, examples: ['.gitignore'] });
    await restore(ask(...steps), true);
    expect([text('local.json'), text('same.json')]).toEqual(['private\n', 'as it was\n']);
    // Ignored by the turn itself, and untouched by it, isn't something that can't go back.
    put('mine.json', 'mine\n');
    expect(await planRestore(ask(await turn('echo mine.json >> .gitignore')))).toMatchObject({ status: 'ready' });
  });

  it('writes nothing in a folder the chat may not change any more', async () => {
    repo();
    const linked = path.join(base, 'linked');
    fs.mkdirSync(linked);
    const step = await turn('echo x > src/a.ts; echo n > ../linked/new', [folder, linked]);
    const request = { ...ask(step), linked: [] };
    const plan = await planRestore(request);
    expect(plan).toMatchObject({ status: 'partial', roots: [{ problem: null, fileCount: 1 }, { problem: 'not_linked', fileCount: 0 }] });
    expect(await applyRestore(request, plan.hash, true)).toMatchObject({ ok: true });
    expect(fs.readdirSync(linked)).toEqual(['new']);
    // Under a link to it, or one of a folder around it, it's the same folder.
    fs.symlinkSync(base, path.join(base, 'around'));
    expect((await planRestore({ ...ask(step), linked: [path.join(base, 'around')] })).roots[1]).toMatchObject({ problem: null, fileCount: 1 });
  });

  it('notices an edit made between two of the chat\'s turns', async () => {
    repo();
    const one = await turn('echo 1 > src/a.ts');
    put('src/a.ts', '1\nmine\n');
    const two = await turn('echo 2 >> src/a.ts');
    expect(conflicts(await planRestore(ask(one, two)))).toEqual({ 'src/a.ts': 'changed_between' });
    // Before the second turn is before the edit's end, so that one is fine.
    expect((await planRestore(ask(two))).status).toBe('ready');
  });

  it('leaves what another chat may have changed meanwhile, and everything when there\'s no telling', async () => {
    repo();
    let theirs!: RestoreStep;
    const step = await turn(async () => {
      put('src/a.ts', 'by this chat, before the other began\n');
      theirs = await turn('echo theirs > src/b.ts; echo theirs > feature.ts');
      put('notes.md', 'by this chat, after\n');
    });
    const others = seen(theirs);
    const plan = await planRestore(ask({ ...step, others }));
    expect(conflicts(plan)).toEqual({ 'src/b.ts': 'other_chat', 'feature.ts': 'other_chat' });
    expect(files(plan)).toEqual({ 'src/a.ts': 'write', 'notes.md': 'delete' });
    // One that works in a folder inside this one counts the same.
    const inside = await turn('echo nested > src/b.ts', [at('src')]);
    expect(conflicts(await planRestore(ask({ ...step, others: seen(inside) })))['src/b.ts']).toBe('other_chat');
    const unknown = await planRestore(ask({ ...step, others: [{ ...others[0]!, after: null }] }));
    expect(unknown).toMatchObject({ status: 'blocked' });
    expect(Object.values(conflicts(unknown)).every((reason) => reason === 'other_chat' || reason === 'changed_since')).toBe(true);
  });

  it('counts what another chat changed and changed back, like a stash it popped during the turn', async () => {
    repo();
    put('src/b.ts', 'their work\n');
    put('feature.ts', 'their new file\n');
    git(folder, 'add', 'feature.ts');
    const pop = () => { git(folder, 'stash', 'pop', '--index'); };
    const caught = async (step: RestoreStep, theirs: RestoreStep, endedLast: boolean) => {
      expect([text('src/b.ts'), text('feature.ts')]).toEqual(['their work\n', 'their new file\n']);
      const plan = await planRestore(ask({ ...step, others: seen(theirs, { beganFirst: true, endedLast }) }));
      expect(conflicts(plan)).toMatchObject({ 'src/b.ts': 'other_chat', 'feature.ts': 'other_chat' });
      return plan;
    };
    // Theirs begins, stashes, and pops while this chat is at work. First it ends before this one does.
    const popped = Promise.withResolvers<void>();
    const theirsOver = Promise.withResolvers<void>();
    let mine!: Promise<RestoreStep>;
    const theirs = await turn(async () => {
      git(folder, 'stash');
      mine = turn(async () => { pop(); popped.resolve(); await theirsOver.promise; put('src/a.ts', 'by this chat\n'); });
      await popped.promise;
    });
    theirsOver.resolve();
    expect(files(await caught(await mine, theirs, false))).toEqual({ 'src/a.ts': 'write' });
    // And then after it.
    git(folder, 'checkout', 'src/a.ts');
    let step!: RestoreStep;
    const longer = await turn(async () => {
      git(folder, 'stash');
      step = await turn(pop);
    });
    await caught(step, longer, true);
  });

  it('only holds back the folder two chats share, when each has one of its own', async () => {
    repo();
    const linked = path.join(base, 'linked');
    fs.mkdirSync(linked);
    fs.writeFileSync(path.join(linked, 'notes.md'), 'notes\n');
    fs.writeFileSync(path.join(linked, 'plan.md'), 'plan\n');
    const own = path.join(base, 'theirs');
    fs.mkdirSync(own);
    let theirs!: RestoreStep;
    const step = await turn(async () => {
      put('src/a.ts', 'by this chat\n');
      fs.writeFileSync(path.join(linked, 'plan.md'), 'by this chat\n');
      theirs = await turn(() => {
        fs.writeFileSync(path.join(own, 'x'), 'x');
        fs.writeFileSync(path.join(linked, 'notes.md'), 'by the other\n');
      }, [own, linked]);
    }, [folder, linked]);
    const others = seen(theirs);
    const plan = await planRestore(ask({ ...step, others }));
    expect(files(plan)).toEqual({ 'src/a.ts': 'write', 'plan.md': 'write' });
    expect(conflicts(plan)).toEqual({ 'notes.md': 'other_chat' });
    // No telling what it did there holds back all of that folder, and only that.
    const unknown = await planRestore(ask({ ...step, others: others.map((other) => ({ ...other, after: null })) }));
    expect(files(unknown)).toEqual({ 'src/a.ts': 'write' });
    expect(conflicts(unknown)).toEqual({ 'notes.md': 'other_chat', 'plan.md': 'other_chat' });
  });

  it('sees another chat\'s work in a folder inside this one through its own pictures', async () => {
    fs.rmSync(folder, { recursive: true });
    fs.mkdirSync(at('inner'), { recursive: true });
    put('mine.txt', 'mine\n');
    put('inner/theirs.txt', 'their work\n');
    let step!: RestoreStep;
    const theirs = await turn(async () => {
      put('inner/theirs.txt', 'set aside\n');
      step = await turn(() => {
        put('inner/theirs.txt', 'their work\n');
        put('mine.txt', 'changed\n');
      });
    }, [at('inner')]);
    const plan = await planRestore(ask({ ...step, others: seen(theirs, { beganFirst: true }) }));
    expect(files(plan)).toEqual({ 'mine.txt': 'write' });
    expect(conflicts(plan)).toEqual({ 'inner/theirs.txt': 'other_chat' });
  });

  it('follows a file through a change of capitals between turns, and never over somebody\'s edit', async () => {
    repo();
    const ignores = ignoresCase(folder);
    const first = await turn('rm src/a.ts');
    const second = await turn('echo again > src/A.ts');
    for (let round = 0; round < 2; round++) {
      const answer = await restore(ask(first, second));
      expect([round, answer.state]).toEqual([round, 'done']);
      expect(text('src/a.ts')).toBe('one\ntwo\n');
      expect((await restore(ask(answer.step!))).state).toBe('done');
      expect(text('src/A.ts')).toBe('again\n');
    }
    if (!ignores) return;
    put('src/A.ts', 'mine now\n');
    expect(conflicts(await planRestore(ask(first, second)))).toEqual({ [fs.readdirSync(at('src')).includes('A.ts') ? 'src/A.ts' : 'src/a.ts']: 'changed_since' });
  });

  it('removes a file made again after the person deleted it, whatever it was called', async () => {
    repo();
    const first = await turn('echo 1 > src/a.ts');
    fs.rmSync(at('src/b.ts'));
    const second = await turn('echo made > src/b.ts');
    expect(files(await planRestore(ask(first, second)))).toEqual({ 'src/a.ts': 'write', 'src/b.ts': 'delete' });
  });

  it('puts a file back where an empty folder took its place, and never where one with something in it did', async () => {
    repo();
    const step = await turn('rm kept.txt src/a.ts; mkdir -p kept.txt/one/two kept.txt/three src/a.ts');
    put('src/a.ts/mine', 'mine\n');
    const plan = await planRestore(ask(step));
    expect(files(plan)).toEqual({ 'kept.txt': 'create' });
    expect(conflicts(plan)).toEqual({ 'src/a.ts': 'in_the_way' });
    expect((await restore(ask(step), true)).state).toBe('done');
    expect(text('kept.txt')).toBe('kept\n');
    expect(text('src/a.ts/mine')).toBe('mine\n');
  });

  it('never removes a file whose name only changed its capitals, whatever the repository says about case', async () => {
    repo();
    git(folder, 'config', 'core.ignorecase', 'false');
    const step = await turn('mv src/b.ts src/B.ts; mv src Src; echo new > made.txt');
    const contents = () => Object.values(everything()).filter((value) => value !== 'folder').sort();
    const before = contents().length;
    await restore(ask(step));
    expect(fs.existsSync(at('made.txt'))).toBe(false);
    expect(contents()).toHaveLength(before - 1);
    expect(text('src/b.ts')).toBe('b\n');
    expect(text('src/a.ts')).toBe('one\ntwo\n');
  });

  it('keeps a file\'s permissions where the repository doesn\'t track them', async () => {
    repo();
    git(folder, 'config', 'core.filemode', 'false');
    put('run.sh', 'echo 1\n');
    put('private.txt', 'a\n');
    fs.chmodSync(at('run.sh'), 0o755);
    fs.chmodSync(at('private.txt'), 0o600);
    const before = everything();
    const step = await turn('echo echo 2 > run.sh; echo b > private.txt');
    await restore(ask(step));
    expect(everything()).toEqual(before);
  });

  it.runIf(process.platform !== 'win32' && process.getuid?.() !== 0)('never takes a folder it couldn\'t open for an empty one', async () => {
    repo();
    put('data/rows', 'years of it\n');
    fs.chmodSync(at('data'), 0o000);
    const step = await turn('chmod 755 data; echo x > made.txt');
    const plan = await planRestore(ask(step));
    expect(files(plan)).toEqual({ 'made.txt': 'delete' });
    expect(conflicts(plan)).toEqual({ 'data/rows': 'not_covered_before' });
    await restore(ask(step), true);
    expect(text('data/rows')).toBe('years of it\n');
  });

  it('puts back the last file of a folder that only has ignored ones left, and takes away one added beside them', async () => {
    repo();
    put('.gitignore', 'ignored/\n.env\n*.log\n');
    put('old/only.txt', 'one\n');
    put('old/run.log', 'mine\n');
    put('fresh/run.log', 'mine\n');
    const before = everything();
    const request = ask(await turn('rm old/only.txt; echo new > fresh/new.txt'));
    const plan = await planRestore(request);
    expect(plan.status).toBe('ready');
    expect(files(plan)).toEqual({ 'old/only.txt': 'create', 'fresh/new.txt': 'delete' });
    const { step } = await restore(request);
    expect(everything()).toEqual(before);
    await restore(ask(step!));
    expect([fs.existsSync(at('old/only.txt')), text('fresh/new.txt')]).toEqual([false, 'new\n']);
  });

  it('says what is gone that it never had a copy of', async () => {
    repo();
    put('.env', 'SECRET=1\n');
    put('ignored/local.db', 'rows\n');
    const step = await turn('echo changed > src/a.ts; rm -r .env ignored');
    expect((await planRestore(ask(step))).roots[0]!.lost).toEqual({ count: 2, examples: ['.env', 'ignored/'] });
    put('.env', 'SECRET=1\n');
    expect((await planRestore(ask(step))).roots[0]!.lost).toEqual({ count: 1, examples: ['ignored/'] });
  });

  it('never deletes or replaces what the pictures don\'t cover', async () => {
    repo();
    put('ignored/data', 'mine\n');
    const step = await turn(() => {
      // It stops being ignored, so it shows up after the turn without being made by it.
      put('.gitignore', '.env\n');
      put('key.txt', 'new\n');
    });
    const plan = await planRestore(ask(step));
    expect(conflicts(plan)['ignored/data']).toBe('not_covered_before');
    expect(files(plan)).toEqual({ '.gitignore': 'write', 'key.txt': 'delete' });
    await restore(ask(step), true);
    expect(text('ignored/data')).toBe('mine\n');
  });

  it('won\'t write through a link, over something unknown, or where it isn\'t allowed', async () => {
    repo();
    put('gone/one.txt', '1\n');
    put('blocked/two.txt', '2\n');
    put('locked/three.txt', '3\n');
    put('stay/four.txt', '4\n');
    const outside = path.join(base, 'outside');
    fs.mkdirSync(outside);
    const step = await turn('rm -r gone blocked; rm locked/three.txt stay/four.txt');
    fs.symlinkSync(outside, at('gone'));
    put('.git/info/exclude', 'unknown\n');
    put('blocked/two.txt/unknown', 'mine\n');
    put('blocked/two.txt/known', 'mine too\n');
    fs.chmodSync(at('locked'), 0o500);
    const request = ask(step);
    const plan = await planRestore(request);
    expect(conflicts(plan)).toEqual({ 'gone/one.txt': 'link_in_path', 'blocked/two.txt': 'in_the_way', 'locked/three.txt': 'no_permission' });
    await restore(request, true);
    expect(fs.readdirSync(outside)).toEqual([]);
    expect(text('blocked/two.txt/unknown')).toBe('mine\n');
    expect(text('stay/four.txt')).toBe('4\n');
  });

  it('refuses a plan the folder has moved on from, and writes nothing', async () => {
    repo();
    const step = await turn(WORK);
    const request = ask(step);
    const { hash } = await planRestore(request);
    put('pic.bin', 'edited after looking');
    const before = everything();
    const answer = await applyRestore(request, hash, true);
    expect(answer).toMatchObject({ ok: false, refused: 'stale' });
    expect(!answer.ok && conflicts(answer.plan)).toEqual({ 'pic.bin': 'changed_since' });
    expect(everything()).toEqual(before);
    expect(await restoreStatus(request.id)).toBeNull();
    // Something it doesn't touch isn't a reason to ask again.
    const next = await planRestore(request);
    put('unrelated.txt', 'x');
    expect(await applyRestore(request, next.hash, true)).toMatchObject({ ok: true });
  });

  it.each([
    ['a branch with other work', 'branch_changed', () => { git(folder, 'checkout', '-q', '--orphan', 'other'); git(folder, 'commit', '-qm', 'other work'); }],
    ['a rewritten one', 'history_rewritten', () => { git(folder, 'commit', '-q', '--amend', '--allow-empty', '-m', 'rewritten'); }],
    ['a merge in progress', 'unfinished_operation', () => { fs.writeFileSync(at('.git/MERGE_HEAD'), `${git(folder, 'rev-parse', 'HEAD')}\n`); }],
    ['a repository made again', 'folder_replaced', () => { fs.renameSync(at('.git'), path.join(base, 'old-git')); }],
    ['no folder', 'folder_missing', () => { fs.renameSync(folder, path.join(base, 'moved')); fs.mkdirSync(folder); fs.rmdirSync(folder); }],
  ])('stops on %s', async (_, problem, change) => {
    repo();
    const step = await turn(WORK);
    change();
    const plan = await planRestore(ask(step));
    expect(plan).toMatchObject({ status: 'blocked', roots: [{ problem, fileCount: 0 }] });
    expect(await applyRestore(ask(step), plan.hash, true)).toMatchObject({ ok: false, refused: 'blocked' });
  });

  it('stops when the turn itself switched to other work, or its pictures are missing or gone', async () => {
    repo();
    const switched = await turn(() => { git(folder, 'checkout', '-q', '--orphan', 'made'); put('src/a.ts', 'x\n'); git(folder, 'commit', '-qam', 'other work'); });
    expect((await planRestore(ask(switched))).roots[0]!.problem).toBe('turn_switched_branch');
    const step = await turn('echo 1 > n1');
    const later = await turn('echo 2 > n2');
    const without = (each: RestoreStep): RestoreStep => ({ ...each, roots: each.roots.map((root) => ({ ...root, before: null })) });
    expect(await planRestore(ask(without(step)))).toMatchObject({ status: 'blocked', roots: [{ problem: 'no_pictures' }] });
    // A later turn without pictures keeps its changes, and that has to be chosen.
    const plan = await planRestore(ask(step, without(later)));
    expect(plan).toMatchObject({ status: 'partial', unknownTurns: 1 });
    expect(files(plan)).toEqual({ n1: 'delete' });
    fs.rmSync(storeDir(step.roots[0]!.store), { recursive: true });
    expect((await planRestore(ask(step))).roots[0]!.problem).toBe('pictures_gone');
  });

  it('waits for nobody: a chat at work in an overlapping folder, or another restore, stops it', async () => {
    repo();
    const step = await turn(WORK);
    const request = ask(step);
    const { hash } = await planRestore(request);
    const info = { folders: { harness: 'claude', roots: [{ path: at('src'), label: null }] } };
    runnerState.sessionInfo.set('other', info as never);
    runnerState.runningSessions.add('other');
    try {
      const plan = await planRestore(request);
      expect(plan).toMatchObject({ status: 'blocked', blockers: [{ kind: 'chat', chatSessionId: 'other', doing: 'working' }] });
      expect(await applyRestore(request, hash, true)).toMatchObject({ ok: false, refused: 'blocked' });
    } finally {
      runnerState.runningSessions.delete('other');
    }
    expect(await applyRestore(request, hash, true)).toMatchObject({ ok: true });
  });
});
