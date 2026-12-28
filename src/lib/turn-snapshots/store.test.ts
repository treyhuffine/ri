import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { captureUnit, describeChanges, diffBlobs, filesIn, openSnapshot, openBlobs, rawChanges, storeDir, type CaptureOptions } from './store';
import { resolveUnits, type SnapshotUnit } from './roots';
import type { SnapshotError } from './errors';

let base: string;
let folder: string;
let n = 0;
const saved = { root: process.env.RI_ROOT, work: process.env.RI_WORK_DIR };

const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8' }).trim();
const at = (name: string) => path.join(folder, name);
const put = (name: string, content: string | Buffer, mode?: number) => {
  fs.mkdirSync(path.dirname(at(name)), { recursive: true });
  fs.writeFileSync(at(name), content);
  if (mode) fs.chmodSync(at(name), mode);
};
const unitOf = async (where = folder, label: string | null = null): Promise<SnapshotUnit> => {
  const { units, refused } = await resolveUnits([{ path: where, label }]);
  expect(refused).toEqual([]);
  return units[0]!;
};
const take = async (unit: SnapshotUnit, options: Partial<CaptureOptions> = {}) =>
  captureUnit(unit, { ref: `refs/ri/turns/w${++n}/${unit.unit}/after`, when: 'after_turn', ...options });
const changed = async (unit: SnapshotUnit, a: { id: string }, b: { id: string }) =>
  Object.fromEntries((await describeChanges(unit.store, a.id, b.id)).files.map((file) => [file.path, file.coverage ? `${file.status}:${file.coverage}` : file.status]));

function repo(): void {
  git(folder, 'init', '-q', '-b', 'main');
  put('kept.txt', 'kept\n');
  put('src/a.ts', 'one\ntwo\n');
  put('.gitignore', 'ignored/\n*.log\n');
  git(folder, 'add', '-A');
  git(folder, 'commit', '-qm', 'first');
}

/** Everything about the person's repository that a capture must leave alone. */
function userState(): string {
  const gitDir = at('.git');
  const files = fs.readdirSync(gitDir, { recursive: true }).map(String).sort()
    .filter((name) => fs.statSync(path.join(gitDir, name)).isFile())
    .map((name) => {
      const stat = fs.statSync(path.join(gitDir, name));
      return `${name} ${stat.size} ${stat.mtimeMs} ${stat.ino}`;
    });
  return files.join('\n');
}

beforeEach(() => {
  base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ri-snap-')));
  folder = path.join(base, 'project');
  fs.mkdirSync(folder);
  process.env.RI_ROOT = path.join(base, 'home');
  process.env.RI_WORK_DIR = path.join(base, 'work');
});
afterEach(() => {
  for (const [key, value] of [['RI_ROOT', saved.root], ['RI_WORK_DIR', saved.work]] as const) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  fs.rmSync(base, { recursive: true, force: true });
});

async function readBlob(store: string, id: string): Promise<Buffer> {
  const blobs = openBlobs(store);
  return blobs.read(id).finally(blobs.close);
}

describe('taking a picture of a Git folder', () => {
  it('sees shell edits, adds, deletes, renames, binary files and the executable bit, and leaves Git exactly as it was', async () => {
    repo();
    put('src/a.ts', 'one\nedited before the turn\n');
    put('staged.txt', 'staged\n');
    git(folder, 'add', 'staged.txt');
    put('untracked.txt', 'mine\n');
    put('big/old.txt', Array.from({ length: 40 }, (_, i) => `line ${i}`).join('\n'));
    // `git status` may refresh the index, so it goes first.
    const status = git(folder, 'status', '--porcelain');
    const state = userState();
    const unit = await unitOf();
    const before = await take(unit, { when: 'before_turn' });
    expect(before.git).toEqual({ head: git(folder, 'rev-parse', 'HEAD'), branch: 'main' });

    execFileSync('sh', ['-c', 'printf "three\\n" >> src/a.ts; rm kept.txt; mv big/old.txt big/new.txt; chmod +x staged.txt; printf "\\000\\001\\002" > pic.bin'], { cwd: folder });
    const after = await take(unit);
    expect(await changed(unit, before, after)).toEqual({ 'src/a.ts': 'modified', 'kept.txt': 'deleted', 'big/new.txt': 'renamed', 'staged.txt': 'modified', 'pic.bin': 'added' });
    const { files } = await describeChanges(unit.store, before.id, after.id);
    expect(files.find((file) => file.path === 'src/a.ts')).toMatchObject({ additions: 1, deletions: 0, binary: false });
    expect(files.find((file) => file.path === 'pic.bin')).toMatchObject({ binary: true });
    expect(files.find((file) => file.path === 'big/new.txt')).toMatchObject({ oldPath: 'big/old.txt' });
    // The turn's own edit, not the one that was there before it.
    const edit = (await rawChanges(unit.store, before.id, after.id)).find((change) => change.path === 'src/a.ts')!;
    expect((await diffBlobs(unit.store, edit.before!.id, edit.after!.id)).hunks[0]!.lines.filter((line) => line.kind !== 'ctx')).toEqual([{ kind: 'add', text: 'three' }]);
    expect((await readBlob(unit.store, edit.before!.id)).toString()).toBe('one\nedited before the turn\n');

    fs.renameSync(at('big/new.txt'), at('big/old.txt'));
    fs.rmSync(at('pic.bin'));
    put('kept.txt', 'kept\n');
    put('src/a.ts', 'one\nedited before the turn\n');
    fs.chmodSync(at('staged.txt'), 0o644);
    expect(userState()).toBe(state);
    expect(git(folder, 'status', '--porcelain')).toBe(status);
    // Back where it started, so it's the same picture, not another one.
    expect((await take(unit)).id).toBe(before.id);
  });

  it('keeps bytes exact where Git would convert line endings or run a filter', async () => {
    repo();
    put('.gitattributes', '* text=auto eol=lf\n*.dat filter=broken\n');
    git(folder, 'config', 'filter.broken.clean', 'false');
    git(folder, 'config', 'filter.broken.required', 'true');
    git(folder, 'config', 'core.autocrlf', 'true');
    put('crlf.txt', 'a\r\nb\r\n');
    put('x.dat', 'raw\r\n');
    const unit = await unitOf();
    const shot = await take(unit);
    const files = await filesIn(unit.store, shot.id, ['crlf.txt', 'x.dat']);
    expect((await readBlob(unit.store, files.get('crlf.txt')!.id)).toString()).toBe('a\r\nb\r\n');
    expect((await readBlob(unit.store, files.get('x.dat')!.id)).toString()).toBe('raw\r\n');
  });

  it('leaves out ignored files, untracked secrets, large files and nested repositories, and says so', async () => {
    repo();
    put('ignored/deep/x', 'x');
    put('debug.log', 'log');
    put('.env', 'TOKEN=1');
    put('config/server.pem', 'key');
    put('huge.bin', Buffer.alloc(3000));
    put('node_modules/p/index.js', 'p');
    fs.mkdirSync(at('vendor/lib'), { recursive: true });
    git(at('vendor/lib'), 'init', '-q');
    put('vendor/lib/inner.txt', 'inner');
    const unit = await unitOf();
    const shot = await take(unit, { limits: { fileBytes: 2000 } });
    const { uncovered } = await openSnapshot(unit.store, shot.id);
    expect(Object.fromEntries(uncovered.entries)).toEqual({
      '.env': 'secret', 'config/server.pem': 'secret', 'huge.bin': 'too_large', 'vendor/lib/': 'nested_repository',
      'ignored/': 'ignored', 'debug.log': 'ignored', 'node_modules/': 'ignored',
    });
    for (const file of ['ignored/deep/x', 'node_modules/p/index.js', 'vendor/lib/inner.txt', '.env']) expect(uncovered.has(file), file).toBe(true);
    expect(uncovered.has('src/a.ts')).toBe(false);
    expect(shot.uncovered.counts).toMatchObject({ ignored: 3, secret: 2, too_large: 1, nested_repository: 1 });
    expect(shot.uncovered.examples.map((each) => each.path)).not.toContain('debug.log');
    // No secret's content reached the store under any name.
    const objects = execFileSync('git', ['cat-file', '--batch-all-objects', '--batch'], { env: { ...process.env, GIT_DIR: storeDir(unit.store) } }).toString('latin1');
    expect(objects).not.toContain('TOKEN=1');
  });

  it('captures a tracked file that an ignore rule matches, and a secret-looking one Git already has', async () => {
    repo();
    put('ignored/tracked.txt', 'tracked');
    put('.env', 'PUBLIC=1');
    git(folder, 'add', '-f', 'ignored/tracked.txt', '.env');
    git(folder, 'commit', '-qm', 'force');
    const unit = await unitOf();
    const before = await take(unit);
    put('ignored/tracked.txt', 'changed');
    put('.env', 'PUBLIC=2');
    expect(await changed(unit, before, await take(unit))).toEqual({ 'ignored/tracked.txt': 'modified', '.env': 'modified' });
  });

  it('never calls a file new when it was only ignored', async () => {
    repo();
    put('debug.log', 'was here before the turn');
    put('ignored/old.txt', 'also here');
    const unit = await unitOf();
    const before = await take(unit);
    put('.gitignore', '\n');
    expect(await changed(unit, before, await take(unit))).toEqual({ '.gitignore': 'modified', 'debug.log': 'added:not_covered_before', 'ignored/old.txt': 'added:not_covered_before' });
  });

  it('stops recording a secret once the repository stops tracking it', async () => {
    repo();
    put('.env', 'TOKEN=old\n');
    put('app/.env.local', 'TOKEN=old\n');
    put('app/server.key', 'still tracked\n');
    git(folder, 'add', '-f', '.env', 'app');
    git(folder, 'commit', '-qm', 'oops');
    const unit = await unitOf();
    const before = await take(unit);
    git(folder, 'rm', '-q', '--cached', '.env', 'app/.env.local');
    fs.appendFileSync(at('.gitignore'), '.env\n');
    put('.env', 'TOKEN=private\n');
    put('app/.env.local', 'TOKEN=private\n');
    const after = await take(unit);
    expect(await changed(unit, before, after)).toEqual({ '.gitignore': 'modified' });
    expect([...(await filesIn(unit.store, after.id, ['.env', 'app/.env.local', 'app/server.key'])).keys()]).toEqual(['app/server.key']);
    expect((await openSnapshot(unit.store, after.id)).uncovered.entries.get('app/.env.local')).toBe('secret');
    put('.env', 'TOKEN=newer\n');
    expect(await changed(unit, after, await take(unit))).toEqual({});
  });

  it('honors .git/info/exclude and the person\'s own global ignore file', async () => {
    repo();
    fs.appendFileSync(at('.git/info/exclude'), 'private-notes/\n');
    const globalIgnore = path.join(base, 'global-ignore');
    fs.writeFileSync(globalIgnore, '*.swp\n');
    git(folder, 'config', 'core.excludesFile', globalIgnore);
    put('private-notes/a.md', 'a');
    put('x.swp', 'x');
    const unit = await unitOf();
    const { uncovered } = await openSnapshot(unit.store, (await take(unit)).id);
    expect(Object.fromEntries(uncovered.entries)).toEqual({ 'private-notes/': 'ignored', 'x.swp': 'ignored' });
  });

  it('follows a file that becomes a folder and a folder that becomes a file', async () => {
    repo();
    put('was-file', 'f');
    put('was-dir/in', 'd');
    const unit = await unitOf();
    const before = await take(unit);
    fs.rmSync(at('was-file'));
    put('was-file/in', 'now inside');
    fs.rmSync(at('was-dir'), { recursive: true });
    put('was-dir', 'now a file');
    const after = await take(unit);
    expect((await rawChanges(unit.store, before.id, after.id)).map((change) => [change.path, !!change.before, !!change.after]).sort()).toEqual([
      ['was-dir', false, true], ['was-dir/in', true, false], ['was-file', true, false], ['was-file/in', false, true],
    ]);
  });

  it('follows a folder that became a link, without looking behind it', async () => {
    repo();
    const shared = path.join(base, 'shared');
    fs.mkdirSync(shared);
    fs.writeFileSync(path.join(shared, 'a.ts'), 'something else by the same name\n');
    const unit = await unitOf();
    const before = await take(unit);
    fs.rmSync(at('src'), { recursive: true });
    fs.symlinkSync('../shared', at('src'));
    expect(await changed(unit, before, await take(unit))).toEqual({ src: 'added', 'src/a.ts': 'deleted' });
  });

  it('starts its index over when a stop or a cleanup left it broken', async () => {
    repo();
    const unit = await unitOf();
    const before = await take(unit);
    const index = path.join(storeDir(unit.store), 'ri-index', unit.unit);
    fs.truncateSync(index, 40);
    put('kept.txt', 'changed\n');
    expect(await changed(unit, before, await take(unit))).toEqual({ 'kept.txt': 'modified' });
    // Cut off after the index had new content, and before anything named it.
    put('new.txt', 'only the index knows this one\n');
    await take(unit);
    const store = { cwd: storeDir(unit.store), encoding: 'utf8' as const };
    execFileSync('git', ['update-ref', '-d', `refs/ri/index/${unit.unit}`], store);
    execFileSync('git', ['update-ref', '-d', `refs/ri/turns/w${n}/${unit.unit}/after`], store);
    execFileSync('git', ['prune', '--expire=now'], store);
    expect(await changed(unit, before, await take(unit))).toEqual({ 'kept.txt': 'modified', 'new.txt': 'added' });
  });

  it('stores a symlink as a link and never reads through it', async () => {
    repo();
    const outside = path.join(base, 'outside');
    fs.mkdirSync(outside);
    fs.writeFileSync(path.join(outside, 'private.txt'), 'not for Ri');
    fs.symlinkSync(outside, at('link'));
    fs.symlinkSync('kept.txt', at('alias'));
    const unit = await unitOf();
    const shot = await take(unit);
    const files = await filesIn(unit.store, shot.id, ['link', 'alias', 'link/private.txt']);
    expect(files.get('link')?.mode).toBe('120000');
    expect((await readBlob(unit.store, files.get('link')!.id)).toString()).toBe(outside);
    expect(files.has('link/private.txt')).toBe(false);
  });

  it('covers only the chat\'s folder when it is part of a repository, with paths from that folder', async () => {
    repo();
    put('packages/app/x.ts', 'x');
    put('packages/app/skip.log', 'log');
    const unit = await unitOf(at('packages/app'));
    expect(unit).toMatchObject({ kind: 'git', prefix: 'packages/app', top: folder });
    const before = await take(unit);
    put('packages/app/x.ts', 'y');
    put('src/a.ts', 'outside the chat\'s folder');
    const after = await take(unit);
    expect(await changed(unit, before, after)).toEqual({ 'x.ts': 'modified' });
    expect((await openSnapshot(unit.store, after.id)).uncovered.has('packages/app/skip.log')).toBe(true);
  });

  it('shares one store between a repository\'s worktrees and keeps their pictures apart', async () => {
    repo();
    const other = path.join(base, 'other');
    git(folder, 'worktree', 'add', '-q', '-b', 'side', other);
    const [here, there] = [await unitOf(), await unitOf(other)];
    expect(here.store).toBe(there.store);
    expect(here.unit).not.toBe(there.unit);
    const [a, b] = await Promise.all([take(here), take(there)]);
    fs.writeFileSync(path.join(other, 'kept.txt'), 'side\n');
    expect(await changed(there, b, await take(there))).toEqual({ 'kept.txt': 'modified' });
    expect((await take(here)).id).toBe(a.id);
  });

  it('stops recording a file once it is ignored, and doesn\'t call that a change', async () => {
    repo();
    put('local.json', 'mine\n');
    put('build/out.js', 'built\n');
    put('tracked.log', 'in Git\n');
    git(folder, 'add', '-f', 'tracked.log');
    const unit = await unitOf();
    const before = await take(unit);
    fs.appendFileSync(at('.gitignore'), 'local.json\nbuild/\n');
    const after = await take(unit);
    expect(await changed(unit, before, after)).toEqual({ '.gitignore': 'modified' });
    const { uncovered } = await openSnapshot(unit.store, after.id);
    expect([uncovered.reason('local.json'), uncovered.reason('build/out.js'), uncovered.reason('tracked.log')]).toEqual(['ignored', 'ignored', null]);
    put('local.json', 'private\n');
    put('tracked.log', 'edited\n');
    const later = await take(unit);
    expect(await changed(unit, after, later)).toEqual({ 'tracked.log': 'modified' });
    expect(await filesIn(unit.store, later.id, ['local.json', 'build/out.js'])).toEqual(new Map());
  });

  it('covers a folder whose only other files are ignored, like one with a .log left in it', async () => {
    repo();
    put('old/only.txt', 'one\n');
    put('old/run.log', 'mine\n');
    put('fresh/deep/run.log', 'mine\n');
    const unit = await unitOf();
    const before = await take(unit);
    fs.rmSync(at('old/only.txt'));
    put('fresh/deep/new.txt', 'new\n');
    const after = await take(unit);
    expect(await changed(unit, before, after)).toEqual({ 'old/only.txt': 'deleted', 'fresh/deep/new.txt': 'added' });
    expect(Object.fromEntries((await openSnapshot(unit.store, after.id)).uncovered.entries)).toEqual({ 'old/run.log': 'ignored', 'fresh/deep/run.log': 'ignored' });
  });

  it('works in a repository with no commit yet, and keeps following when the person cleans up their own', async () => {
    git(folder, 'init', '-q', '-b', 'main');
    put('first.txt', 'first');
    const unit = await unitOf();
    const before = await take(unit);
    expect(before.git).toEqual({ head: null, branch: 'main' });
    git(folder, 'add', '-A');
    git(folder, 'commit', '-qm', 'first');
    put('first.txt', 'second');
    git(folder, 'commit', '-qam', 'second');
    git(folder, 'reflog', 'expire', '--expire=now', '--all');
    git(folder, 'gc', '-q', '--prune=now');
    const files = await filesIn(unit.store, before.id, ['first.txt']);
    expect((await readBlob(unit.store, files.get('first.txt')!.id)).toString()).toBe('first');
  });

  it.runIf(process.platform !== 'win32' && process.getuid?.() !== 0)('leaves out a file it may not read, and still captures the rest', async () => {
    repo();
    put('locked.txt', 'locked');
    fs.chmodSync(at('locked.txt'), 0o000);
    const unit = await unitOf();
    const before = await take(unit);
    put('kept.txt', 'changed');
    const after = await take(unit);
    fs.chmodSync(at('locked.txt'), 0o644);
    expect((await openSnapshot(unit.store, after.id)).uncovered.entries.get('locked.txt')).toBe('unreadable');
    expect(await changed(unit, before, after)).toEqual({ 'kept.txt': 'modified' });
  });
});

describe('reading files back', () => {
  it('answers any number in a row, says when one is missing, damaged or too large, and goes on after', async () => {
    const large = randomBytes(3 * 1024 * 1024);
    put('large.bin', large);
    put('empty', '');
    put('small.txt', 'small\n');
    const unit = await unitOf();
    const files = await filesIn(unit.store, (await take(unit)).id, ['large.bin', 'empty', 'small.txt']);
    const [big, empty, small] = ['large.bin', 'empty', 'small.txt'].map((name) => files.get(name)!.id) as [string, string, string];
    const blobs = openBlobs(unit.store);
    try {
      for (let i = 0; i < 3; i++) {
        expect((await blobs.read(big)).equals(large)).toBe(true);
        expect((await blobs.read(empty)).length).toBe(0);
        expect((await blobs.read(small)).toString()).toBe('small\n');
      }
      await expect(blobs.read('1'.repeat(40))).rejects.toThrow('damaged or gone');
      expect((await blobs.read(small)).toString()).toBe('small\n');
      const object = path.join(storeDir(unit.store), 'objects', small.slice(0, 2), small.slice(2));
      fs.chmodSync(object, 0o600);
      fs.writeFileSync(object, 'not an object');
      await expect(blobs.read(small)).rejects.toThrow('damaged or gone');
      expect((await blobs.read(empty)).length).toBe(0);
    } finally {
      blobs.close();
    }
    const strict = openBlobs(unit.store, 1024);
    await expect(strict.read(big)).rejects.toThrow('damaged or gone');
    expect((await strict.read(empty)).length).toBe(0);
    strict.close();
  });
});

describe('taking a picture of a folder without Git', () => {
  it('captures it without making a repository there, and leaves out dependency folders', async () => {
    put('notes/a.md', 'a');
    put('node_modules/x.js', 'x');
    put('dist/out.js', 'out');
    const unit = await unitOf();
    expect(unit).toMatchObject({ kind: 'folder', prefix: '', commonDir: null });
    const before = await take(unit);
    expect(before.git).toBeNull();
    put('notes/a.md', 'b');
    put('dist/out.js', 'changed');
    fs.rmSync(at('node_modules'), { recursive: true });
    expect(await changed(unit, before, await take(unit))).toEqual({ 'notes/a.md': 'modified' });
    expect(fs.readdirSync(folder).sort()).toEqual(['dist', 'notes']);
  });
});

describe('refusing', () => {
  const reason = async (work: Promise<unknown>) => ((await work.catch((error: SnapshotError) => error)) as SnapshotError).reason;

  it('refuses folders too broad to picture, and missing ones', async () => {
    fs.mkdirSync(process.env.RI_ROOT!, { recursive: true });
    const { refused } = await resolveUnits([
      { path: '/', label: null }, { path: os.homedir(), label: 'home' }, { path: base, label: 'holds the app' }, { path: path.join(base, 'gone'), label: 'gone' },
    ]);
    expect(refused.map((each) => each.reason)).toEqual(['folder_too_broad', 'folder_too_broad', 'folder_too_broad', 'folder_missing']);
  });

  it('stops at its limits and publishes nothing', async () => {
    for (let i = 0; i < 6; i++) put(`f${i}`, 'x'.repeat(100));
    const unit = await unitOf();
    expect(await reason(take(unit, { limits: { files: 5 } }))).toBe('too_many_files');
    expect(await reason(take(unit, { limits: { newBytes: 500 } }))).toBe('too_large');
    expect(await reason(take(unit, { limits: { freeBytes: Number.MAX_SAFE_INTEGER } }))).toBe('low_disk');
    const aborted = AbortSignal.abort();
    expect(await reason(take(unit, { signal: aborted }))).toBe('timed_out');
    const refs = execFileSync('git', ['for-each-ref', 'refs/ri/turns'], { env: { ...process.env, GIT_DIR: storeDir(unit.store) }, encoding: 'utf8' });
    expect(refs).toBe('');
    // And a refusal leaves nothing that stops the next one.
    fs.writeFileSync(path.join(storeDir(unit.store), 'ri-index', `${unit.unit}.lock`), '');
    expect((await take(unit)).status).toBe('taken');
  });

  it('copies no more of a repository than it may store, and doesn\'t try again each time', async () => {
    repo();
    for (let i = 0; i < 3; i++) put(`big${i}.bin`, randomBytes(1024 * 1024));
    git(folder, 'add', '-A');
    git(folder, 'commit', '-qm', 'big');
    const unit = await unitOf();
    const stored = () => (fs.readdirSync(storeDir(unit.store), { recursive: true }) as string[]).reduce((sum, name) => sum + fs.statSync(path.join(storeDir(unit.store), name)).size, 0);
    for (let i = 0; i < 2; i++) {
      expect(await reason(take(unit, { limits: { newBytes: 1024 * 1024 } }))).toBe('too_large');
      expect(stored()).toBeLessThan(100_000);
    }
    expect((await take(unit)).status).toBe('taken');
  });

  it('covers one folder once when it is named twice, or inside another', async () => {
    repo();
    put('packages/app/x.ts', 'x');
    fs.mkdirSync(at('sub'));
    git(at('sub'), 'init', '-q');
    fs.symlinkSync(folder, path.join(base, 'alias'));
    const { units } = await resolveUnits([
      { path: folder, label: null }, { path: path.join(base, 'alias'), label: 'same' }, { path: at('packages/app'), label: 'inside' }, { path: at('sub'), label: 'its own repository' },
    ]);
    expect(units.map((unit) => [unit.path, unit.label])).toEqual([[folder, null], [at('sub'), 'its own repository']]);
  });
});
