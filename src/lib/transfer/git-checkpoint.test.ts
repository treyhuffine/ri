/**
 * The Git side of moving work (P4.1, P4.2), against real repositories: a
 * bare remote and two clones standing in for two devices. What's tracked
 * and what was chosen is committed and pushed without force, secrets stay
 * behind, and the other side builds its worktree only at the exact commit,
 * refusing a divergent or busy branch without touching it.
 */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CheckpointError, reviewCheckout, saveCheckpoint, workingState, worktreeAtCheckpoint } from './git-checkpoint';

// Real Git, many commands per test: past the 5s default when the whole suite runs at once.
vi.setConfig({ testTimeout: 30_000 });

let root: string;
let remote: string;
let laptop: string;
let mini: string;
let worktree: string;

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', args, { cwd, stdio: 'pipe', env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1' } }).toString().trim();
const write = (dir: string, file: string, text: string) => {
  fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
  fs.writeFileSync(path.join(dir, file), text);
};
function clone(name: string) {
  const dir = path.join(root, name);
  git(root, 'clone', '-q', remote, dir);
  git(dir, 'config', 'user.email', 'test@example.com');
  git(dir, 'config', 'user.name', 'Test');
  return dir;
}

beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ri-checkpoint-')));
  remote = path.join(root, 'remote.git');
  git(root, 'init', '-q', '--bare', '-b', 'main', remote);
  const seed = clone('seed');
  write(seed, 'README.md', '# demo\n');
  write(seed, '.gitignore', 'node_modules/\n');
  git(seed, 'add', '.');
  git(seed, 'commit', '-q', '-m', 'first');
  git(seed, 'push', '-q', 'origin', 'main');
  laptop = clone('laptop');
  mini = clone('mini');
  // The execution's worktree on the laptop, on its own branch.
  worktree = path.join(root, 'laptop-worktrees', 'demo-1');
  git(laptop, 'worktree', 'add', '-q', '-b', 'demo/fix-login', worktree, 'main');
});

afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

describe('saving a checkpoint', () => {
  it("never commits or pushes the base branch, the repository's default, or main when neither is known", async () => {
    write(laptop, 'README.md', '# not ready\n');
    const main = git(laptop, 'rev-parse', 'HEAD');
    const save = (baseBranch: string | null) => saveCheckpoint({ worktree: laptop, message: 'x', includeUntracked: [], baseBranch });
    for (const base of ['main', 'origin/main', 'develop', null]) await expect(save(base), String(base)).rejects.toMatchObject({ code: 'on_base_branch' });
    // The remote is asked, whether the clone has no record of its default or an old one.
    git(laptop, 'remote', 'set-head', 'origin', '--delete');
    await expect(save('develop')).rejects.toMatchObject({ code: 'on_base_branch' });
    git(laptop, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/before');
    await expect(save('develop')).rejects.toMatchObject({ code: 'on_base_branch' });
    // A remote that can't say falls back to that record, and then to main.
    git(remote, 'symbolic-ref', 'HEAD', 'refs/heads/nothing-yet');
    git(laptop, 'remote', 'set-head', 'origin', 'main');
    await expect(save('develop')).rejects.toMatchObject({ code: 'on_base_branch' });
    git(laptop, 'remote', 'set-head', 'origin', '--delete');
    await expect(save(null)).rejects.toMatchObject({ code: 'on_base_branch' });
    expect(git(laptop, 'rev-parse', 'HEAD')).toBe(main);
    expect(git(remote, 'rev-parse', 'main')).toBe(main);
  });

  it('commits tracked changes and the chosen untracked files, pushes without force, and leaves secrets', async () => {
    write(worktree, 'README.md', '# demo, edited\n');
    write(worktree, 'src/login.ts', 'export {};\n');
    write(worktree, 'scratch.txt', 'not wanted\n');
    write(worktree, '.env.local', 'SECRET=1\n');
    write(worktree, 'node_modules/x/index.js', '');
    const state = await workingState(worktree, ['.env*']);
    expect(state).toMatchObject({ branch: 'demo/fix-login', changed: ['README.md'] });
    expect(state.untracked.sort()).toEqual(['scratch.txt', 'src/login.ts']);
    expect(state.localOnly).toEqual(['.env.local']);

    const saved = await saveCheckpoint({ worktree, message: 'Checkpoint before continuing on Mac Mini', includeUntracked: ['src/login.ts'], filesToCopy: ['.env*'] });
    expect(saved).toMatchObject({ branch: 'demo/fix-login', remote: 'origin', committed: true });
    expect(saved.files.sort()).toEqual(['README.md', 'src/login.ts']);
    expect(git(remote, 'rev-parse', 'refs/heads/demo/fix-login')).toBe(saved.sha);
    expect(git(worktree, 'status', '--porcelain').split('\n').sort()).toEqual(['?? .env.local', '?? scratch.txt']);
    // Again after a crash: nothing new to commit, still published.
    expect(await saveCheckpoint({ worktree, message: 'again', includeUntracked: [] })).toMatchObject({ sha: saved.sha, committed: false });
  });

  it('refuses a secret or an ignored file, and a push that would need force', async () => {
    write(worktree, '.env.local', 'SECRET=1\n');
    await expect(saveCheckpoint({ worktree, message: 'x', includeUntracked: ['.env.local'] })).rejects.toMatchObject({ code: 'invalid_untracked' });
    // Someone else pushed to the same branch.
    await saveCheckpoint({ worktree, message: 'first save', includeUntracked: [] });
    const other = path.join(root, 'other-wt');
    git(mini, 'fetch', '-q', 'origin');
    git(mini, 'worktree', 'add', '-q', '-b', 'demo/fix-login', other, 'origin/main');
    write(other, 'OTHER.md', 'x\n');
    git(other, 'add', '.');
    git(other, 'commit', '-q', '-m', 'other');
    git(other, 'push', '-q', '--force', 'origin', 'demo/fix-login');
    write(worktree, 'README.md', 'mine\n');
    const err = await saveCheckpoint({ worktree, message: 'mine', includeUntracked: [] }).catch((e) => e);
    expect(err).toBeInstanceOf(CheckpointError);
    expect(err.code).toBe('push_rejected');
    // Nothing forced: the remote keeps the other commit.
    expect(git(remote, 'log', '--format=%s', '-1', 'refs/heads/demo/fix-login')).toBe('other');
  });
});

describe('the destination', () => {
  it('builds its worktree at the exact commit, on the branch, tracking the remote', async () => {
    write(worktree, 'src/login.ts', 'export {};\n');
    const saved = await saveCheckpoint({ worktree, message: 'save', includeUntracked: ['src/login.ts'] });
    const target = path.join(root, 'mini-worktrees', 'demo-1');
    const made = await worktreeAtCheckpoint({ repo: mini, path: target, checkpoint: saved });
    expect(made).toEqual({ path: target, branch: 'demo/fix-login', sha: saved.sha });
    expect(fs.readFileSync(path.join(target, 'src/login.ts'), 'utf8')).toBe('export {};\n');
    expect(git(target, 'rev-parse', '--abbrev-ref', '@{upstream}')).toBe('origin/demo/fix-login');
    // Retried: the same worktree.
    expect(await worktreeAtCheckpoint({ repo: mini, path: target, checkpoint: saved })).toEqual(made);
  });

  it("won't take a branch that moved, a branch with other commits, or one checked out elsewhere", async () => {
    write(worktree, 'README.md', 'saved\n');
    const saved = await saveCheckpoint({ worktree, message: 'save', includeUntracked: [] });
    const moved = { ...saved, sha: git(remote, 'rev-parse', 'refs/heads/main') };
    await expect(worktreeAtCheckpoint({ repo: mini, path: path.join(root, 'a'), checkpoint: moved })).rejects.toMatchObject({ code: 'checkpoint_mismatch' });

    // A branch of the same name here with a commit of its own.
    git(mini, 'branch', 'demo/fix-login', 'origin/main');
    const side = path.join(root, 'side');
    git(mini, 'worktree', 'add', '-q', side, 'demo/fix-login');
    write(side, 'MINE.md', 'x\n');
    git(side, 'add', '.');
    git(side, 'commit', '-q', '-m', 'mine');
    await expect(worktreeAtCheckpoint({ repo: mini, path: path.join(root, 'b'), checkpoint: saved })).rejects.toMatchObject({ code: 'branch_in_use' });
    git(mini, 'worktree', 'remove', side);
    await expect(worktreeAtCheckpoint({ repo: mini, path: path.join(root, 'c'), checkpoint: saved })).rejects.toMatchObject({ code: 'divergent_branch' });
    expect(git(mini, 'log', '--format=%s', '-1', 'demo/fix-login')).toBe('mine');
  });

  it('moves a branch that is only behind forward to the checkpoint', async () => {
    git(mini, 'branch', 'demo/fix-login', 'origin/main');
    write(worktree, 'NEW.md', 'x\n');
    const saved = await saveCheckpoint({ worktree, message: 'save', includeUntracked: ['NEW.md'] });
    const made = await worktreeAtCheckpoint({ repo: mini, path: path.join(root, 'd'), checkpoint: saved });
    expect(made.sha).toBe(saved.sha);
  });
});

describe('moving back to a device that ran it before', () => {
  it('reuses its old worktree, moved forward, and stops at uncommitted changes there', async () => {
    write(worktree, 'A.md', 'a\n');
    const first = await saveCheckpoint({ worktree, message: 'first', includeUntracked: ['A.md'] });
    const back = path.join(root, 'mini-worktrees', 'demo-1');
    await worktreeAtCheckpoint({ repo: mini, path: back, checkpoint: first });
    // More work on the laptop, then the move back to the mini.
    write(worktree, 'B.md', 'b\n');
    const second = await saveCheckpoint({ worktree, message: 'second', includeUntracked: ['B.md'] });
    expect(await worktreeAtCheckpoint({ repo: mini, path: back, checkpoint: second })).toEqual({ path: back, branch: 'demo/fix-login', sha: second.sha });
    expect(fs.existsSync(path.join(back, 'B.md'))).toBe(true);
    // An untracked file left there doesn't stop it, and stays.
    write(back, 'LEFT.md', 'left behind\n');
    write(worktree, 'C.md', 'c\n');
    const third = await saveCheckpoint({ worktree, message: 'third', includeUntracked: ['C.md'] });
    expect((await worktreeAtCheckpoint({ repo: mini, path: back, checkpoint: third })).sha).toBe(third.sha);
    expect(fs.readFileSync(path.join(back, 'LEFT.md'), 'utf8')).toBe('left behind\n');
    // An uncommitted edit to a tracked file does, with nothing touched.
    write(back, 'A.md', 'edited there\n');
    write(worktree, 'D.md', 'd\n');
    const fourth = await saveCheckpoint({ worktree, message: 'fourth', includeUntracked: ['D.md'] });
    await expect(worktreeAtCheckpoint({ repo: mini, path: back, checkpoint: fourth })).rejects.toMatchObject({ code: 'dirty_target' });
    expect(fs.readFileSync(path.join(back, 'A.md'), 'utf8')).toBe('edited there\n');
    expect(git(back, 'rev-parse', 'HEAD')).toBe(third.sha);
  });
});

describe('a review checkout', () => {
  it('opens the published commit on its own, refreshes while clean, and keeps edits', async () => {
    const first = await saveCheckpoint({ worktree, message: 'one', includeUntracked: [] });
    const review = path.join(root, 'review', 'demo-1');
    expect(await reviewCheckout({ repo: mini, path: review, checkpoint: first })).toMatchObject({ created: true, sha: first.sha });
    expect(git(review, 'branch', '--show-current')).toBe('');
    write(worktree, 'README.md', 'two\n');
    const second = await saveCheckpoint({ worktree, message: 'two', includeUntracked: [] });
    expect(await reviewCheckout({ repo: mini, path: review, checkpoint: second })).toMatchObject({ refreshed: true, sha: second.sha });
    write(review, 'README.md', 'my own edit\n');
    write(worktree, 'README.md', 'three\n');
    const third = await saveCheckpoint({ worktree, message: 'three', includeUntracked: [] });
    expect(await reviewCheckout({ repo: mini, path: review, checkpoint: third })).toMatchObject({ refreshed: false, dirty: true, sha: second.sha });
    expect(fs.readFileSync(path.join(review, 'README.md'), 'utf8')).toBe('my own edit\n');
  });
});

describe('what never goes, and what stops it (P4 review)', () => {
  it('leaves a changed local file uncommitted where it is, and takes the rest', async () => {
    write(worktree, 'config.local.json', '{"template": true}\n');
    git(worktree, 'add', 'config.local.json');
    git(worktree, 'commit', '-q', '-m', 'template');
    write(worktree, 'config.local.json', '{"token": "mine"}\n');
    write(worktree, 'README.md', '# demo, edited\n');
    const state = await workingState(worktree, ['config.local.json']);
    expect(state).toMatchObject({ changed: ['README.md'], localOnly: ['config.local.json'], problem: null });

    const saved = await saveCheckpoint({ worktree, message: 'checkpoint', includeUntracked: [], filesToCopy: ['config.local.json'] });
    expect(saved.files).toEqual(['README.md']);
    expect(git(remote, 'show', `${saved.sha}:config.local.json`)).toBe('{"template": true}');
    // Still here, still uncommitted.
    expect(fs.readFileSync(path.join(worktree, 'config.local.json'), 'utf8')).toBe('{"token": "mine"}\n');
    expect(git(worktree, 'status', '--porcelain')).toBe('M config.local.json');
  });

  it('says why before anything is touched: a staged secret, or a merge left half done', async () => {
    write(worktree, '.env.local', 'SECRET=1\n');
    git(worktree, 'add', '.env.local');
    expect((await workingState(worktree)).problem).toBe(
      '.env.local is staged, and local setup and secrets never move. Unstage it there first (git restore --staged).',
    );
    await expect(saveCheckpoint({ worktree, message: 'checkpoint', includeUntracked: [] })).rejects.toMatchObject({ code: 'local_files_staged' });
    expect(git(worktree, 'diff', '--cached', '--name-only')).toBe('.env.local');
    git(worktree, 'restore', '--staged', '.env.local');

    git(laptop, 'switch', '-q', '-c', 'other', 'main');
    write(laptop, 'README.md', 'theirs\n');
    git(laptop, 'commit', '-qam', 'theirs');
    write(worktree, 'README.md', 'ours\n');
    git(worktree, 'commit', '-qam', 'ours');
    try {
      git(worktree, 'merge', 'other');
    } catch {
      // The conflict this test is about.
    }
    expect((await workingState(worktree)).problem).toBe(
      'A merge is in progress, with conflicts in README.md. Finish or abort it there first: a checkpoint never commits a half-done merge.',
    );
    await expect(saveCheckpoint({ worktree, message: 'checkpoint', includeUntracked: [] })).rejects.toMatchObject({ code: 'unfinished_operation' });
  });

  it('takes chosen files whose names look like patterns as they are, and accepts them again on a retry', async () => {
    write(worktree, 'app/[id].tsx', 'export {};\n');
    write(worktree, 'app/[ib].tsx', 'not chosen\n');
    write(worktree, '*.md', 'a file named star dot md\n');
    const chosen = ['app/[id].tsx', '*.md'];
    const first = await saveCheckpoint({ worktree, message: 'checkpoint', includeUntracked: chosen });
    expect(first.files.sort()).toEqual(['*.md', 'app/[id].tsx']);
    expect(git(worktree, 'status', '--porcelain')).toBe('?? app/[ib].tsx');
    await expect(saveCheckpoint({ worktree, message: 'checkpoint', includeUntracked: chosen })).resolves.toMatchObject({ sha: first.sha, committed: false });
  });

  it('keeps a review checkout as it is when the newer commit would replace a local file, and says which', async () => {
    const first = await saveCheckpoint({ worktree, message: 'first', includeUntracked: [] });
    const review = path.join(root, 'review');
    await reviewCheckout({ repo: mini, path: review, checkpoint: first });
    write(review, 'node_modules/tool/config.json', 'local\n');
    write(worktree, 'node_modules/tool/config.json', 'vendored\n');
    git(worktree, 'add', '-f', 'node_modules/tool/config.json');
    git(worktree, 'commit', '-qm', 'vendor it');
    const next = await saveCheckpoint({ worktree, message: 'next', includeUntracked: [] });
    await expect(reviewCheckout({ repo: mini, path: review, checkpoint: next })).resolves.toMatchObject({
      refreshed: false,
      sha: first.sha,
      inTheWay: ['node_modules/tool/config.json'],
    });
  });

  it('lets a clean folder become a file, and names what is local inside one that does', async () => {
    write(worktree, 'lib/a.ts', 'a\n');
    const first = await saveCheckpoint({ worktree, message: 'first', includeUntracked: ['lib/a.ts'] });
    const target = path.join(root, 'mini-worktree');
    await worktreeAtCheckpoint({ repo: mini, path: target, checkpoint: first });
    // The folder becomes a file, committed on the source.
    fs.rmSync(path.join(worktree, 'lib'), { recursive: true });
    write(worktree, 'lib', 'now a file\n');
    git(worktree, 'add', '--all');
    git(worktree, 'commit', '-qm', 'lib is a file');
    const next = await saveCheckpoint({ worktree, message: 'next', includeUntracked: [] });
    // With something local in the folder there, it stops and says what.
    write(target, 'lib/notes.local', 'mine\n');
    await expect(worktreeAtCheckpoint({ repo: mini, path: target, checkpoint: next })).rejects.toMatchObject({ code: 'local_files_in_the_way', message: expect.stringContaining('lib/notes.local') });
    expect(fs.readFileSync(path.join(target, 'lib/notes.local'), 'utf8')).toBe('mine\n');
    // With only tracked files in it, it goes.
    fs.rmSync(path.join(target, 'lib/notes.local'));
    await expect(worktreeAtCheckpoint({ repo: mini, path: target, checkpoint: next })).resolves.toMatchObject({ sha: next.sha });
    expect(fs.readFileSync(path.join(target, 'lib'), 'utf8')).toBe('now a file\n');
  });
});
