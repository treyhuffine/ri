import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execSync } from 'node:child_process';
import type { WorkspaceRecord } from '@/db/types';
import { archiveSessionWorktree, createWorktreeForSession, openWorktreeHandle, preflightArchiveSessionWorktree, runWorktreeScript } from './index';
import { isLeftoverWorktree } from './leftover-worktree';
import { uncommittedFilesOf } from './uncommitted-files';

/**
 * Archiving an execution's worktree with real git: what stops it and what
 * doesn't. Archive keeps the branch, so only files git doesn't have yet are
 * at stake. Commits that aren't pushed are safe, and every execution has
 * them: its branch is rooted at origin/main and tracks it, so agentex
 * counts each commit as unpushed.
 */

const ROOT = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ri-archive-worktree-')));
const ORIGIN = path.join(ROOT, 'origin.git');
const CLONE = path.join(ROOT, 'clone');
afterAll(() => fs.rmSync(ROOT, { recursive: true, force: true }));

const GIT_ENV = { GIT_AUTHOR_NAME: 'a', GIT_AUTHOR_EMAIL: 'a@b', GIT_COMMITTER_NAME: 'a', GIT_COMMITTER_EMAIL: 'a@b' };
const sh = (cwd: string, cmd: string) => execSync(cmd, { cwd, env: { ...process.env, ...GIT_ENV } }).toString().trim();

const ws = {
  id: 'archive-ws',
  slug: 'archive-ws',
  cwd: CLONE,
  isGit: true,
  baseBranch: 'main',
  remoteName: 'origin',
  worktreeRoot: path.join(ROOT, 'worktrees'),
} as WorkspaceRecord;

let n = 0;
async function worktree(): Promise<{ path: string; branch: string }> {
  // The folder is named by six digits of the id, so each gets its own even when an earlier test leaves one behind.
  const id = `0190a1b2-c3d4-7e5f-8a9b-${String(++n).padStart(6, '0').repeat(2)}`;
  const wt = await createWorktreeForSession({ ws, sessionId: id, sessionLabel: `archive ${n}` });
  return { path: wt.path, branch: sh(wt.path, 'git branch --show-current') };
}

beforeAll(() => {
  Object.assign(process.env, GIT_ENV);
  sh(ROOT, 'git init -q --bare -b main origin.git');
  sh(ROOT, `git clone -q ${ORIGIN} clone`);
  fs.writeFileSync(path.join(CLONE, 'README.md'), '# app\n');
  sh(CLONE, 'git add -A && git commit -qm init && git push -q origin main');
  fs.appendFileSync(path.join(CLONE, '.git', 'info', 'exclude'), 'node_modules\n');
});

/** Writes into node_modules the way an install does. It ends by itself, so a failed test can't leave it running for good. */
const INSTALL = 'i=0; while [ $i -lt 5000 ]; do mkdir -p node_modules/p$((i % 40)) && echo x > node_modules/p$((i % 40))/$i; i=$((i + 1)); done';
const until = async (ready: () => boolean) => {
  for (let i = 0; i < 200 && !ready(); i++) await new Promise((r) => setTimeout(r, 25));
  expect(ready()).toBe(true);
};
/** Commit an agentex `archive` script, which runs after git's checks and right before it removes the worktree. */
function beforeRemoval(wt: { path: string }, archive: string) {
  fs.writeFileSync(path.join(wt.path, 'agentex.workspace.json'), JSON.stringify({ scripts: { archive } }));
  sh(wt.path, 'git add -A && git commit -qm hook');
}
const recordOf = (wt: { path: string }) => path.join(CLONE, '.git', 'worktrees', path.basename(wt.path));

describe('archiveSessionWorktree', () => {
  it('archives committed work that was never pushed, and the branch keeps it', async () => {
    const wt = await worktree();
    fs.writeFileSync(path.join(wt.path, 'feature.ts'), 'export const x = 1;\n');
    sh(wt.path, 'git add -A && git commit -qm feature');
    const head = sh(wt.path, 'git rev-parse HEAD');
    // The case agentex refuses on its own: one commit ahead of origin/main.
    expect(sh(wt.path, 'git status --porcelain=v2 --branch')).toContain('# branch.ab +1 -0');

    await archiveSessionWorktree({ session: { worktreePath: wt.path }, sourceCheckoutPath: CLONE });

    expect(fs.existsSync(wt.path)).toBe(false);
    expect(sh(CLONE, `git rev-parse refs/heads/${wt.branch}`)).toBe(head);
  });

  it('refuses work that is not committed, naming the files, before running the teardown', async () => {
    const wt = await worktree();
    fs.writeFileSync(path.join(wt.path, 'README.md'), '# changed\n');
    fs.writeFileSync(path.join(wt.path, 'notes.md'), 'draft\n');
    fs.mkdirSync(path.join(wt.path, 'scratch'));
    fs.writeFileSync(path.join(wt.path, 'scratch', 'a.txt'), 'a\n');
    // Ignored files aren't work: they stay out of the list, as in git status.
    fs.writeFileSync(path.join(wt.path, 'scratch', '.gitignore'), 'build.log\n.gitignore\n');
    fs.writeFileSync(path.join(wt.path, 'scratch', 'build.log'), 'noise\n');
    const marker = path.join(ROOT, `teardown-${n}`);

    const err = await archiveSessionWorktree({
      session: { worktreePath: wt.path },
      sourceCheckoutPath: CLONE,
      teardownCommand: `echo ran > ${JSON.stringify(marker)}`,
    }).catch((e: unknown) => e);

    expect((err as Error).name).toBe('DirtyWorktreeError');
    // A new folder is listed file by file, not folded into `scratch/` as git status does.
    expect(uncommittedFilesOf(err)).toEqual({
      files: [
        { path: 'notes.md', change: 'untracked' },
        { path: 'README.md', change: 'changed' },
        { path: 'scratch/a.txt', change: 'untracked' },
      ],
      omitted: 0,
    });
    // Nothing touched: the worktree, its files, and whatever the teardown would stop.
    expect(fs.readFileSync(path.join(wt.path, 'notes.md'), 'utf8')).toBe('draft\n');
    expect(fs.existsSync(marker)).toBe(false);
  });

  it('refuses a worktree whose only change is unpushed commits plus one new file', async () => {
    const wt = await worktree();
    sh(wt.path, 'git commit -q --allow-empty -m one');
    fs.writeFileSync(path.join(wt.path, 'left.txt'), 'x\n');

    const err = await archiveSessionWorktree({ session: { worktreePath: wt.path }, sourceCheckoutPath: CLONE }).catch((e: unknown) => e);

    expect(uncommittedFilesOf(err)).toEqual({ files: [{ path: 'left.txt', change: 'untracked' }], omitted: 0 });
    expect(fs.existsSync(wt.path)).toBe(true);
  });

  it('removes it anyway when forced, runs the teardown, and keeps the branch', async () => {
    const wt = await worktree();
    sh(wt.path, 'git commit -q --allow-empty -m kept');
    const head = sh(wt.path, 'git rev-parse HEAD');
    fs.writeFileSync(path.join(wt.path, 'gone.txt'), 'x\n');
    const marker = path.join(ROOT, `teardown-${n}`);

    await archiveSessionWorktree({
      session: { worktreePath: wt.path },
      sourceCheckoutPath: CLONE,
      teardownCommand: `echo ran > ${JSON.stringify(marker)}`,
      force: true,
    });

    expect(fs.existsSync(wt.path)).toBe(false);
    expect(fs.existsSync(marker)).toBe(true);
    expect(sh(CLONE, `git rev-parse refs/heads/${wt.branch}`)).toBe(head);
  });

  // An agent reviewing a pull request checks out the PR's branch or commit
  // directly, leaving the worktree on a detached HEAD. Archive's check for
  // uncommitted files used to throw there ("ref HEAD is not a symbolic ref").
  it('archives a worktree the agent left on a detached HEAD, keeping its branch', async () => {
    const wt = await worktree();
    sh(wt.path, 'git commit -q --allow-empty -m kept');
    const head = sh(wt.path, 'git rev-parse HEAD');
    sh(wt.path, 'git checkout -q --detach origin/main');

    await preflightArchiveSessionWorktree({ session: { worktreePath: wt.path }, sourceCheckoutPath: CLONE });
    await archiveSessionWorktree({ session: { worktreePath: wt.path }, sourceCheckoutPath: CLONE });

    expect(fs.existsSync(wt.path)).toBe(false);
    expect(sh(CLONE, `git rev-parse refs/heads/${wt.branch}`)).toBe(head);
  });

  it('names the files a detached worktree would lose, then removes it when confirmed', async () => {
    const wt = await worktree();
    sh(wt.path, 'git checkout -q --detach');
    fs.writeFileSync(path.join(wt.path, '.env'), 'KEY=1\n');

    const err = await preflightArchiveSessionWorktree({ session: { worktreePath: wt.path }, sourceCheckoutPath: CLONE }).catch((e: unknown) => e);
    expect((err as Error).name).toBe('DirtyWorktreeError');
    expect(uncommittedFilesOf(err)).toEqual({ files: [{ path: '.env', change: 'untracked' }], omitted: 0 });

    await archiveSessionWorktree({ session: { worktreePath: wt.path }, sourceCheckoutPath: CLONE, force: true });
    expect(fs.existsSync(wt.path)).toBe(false);
  });

  it('opens a detached worktree for its files and changes', async () => {
    const wt = await worktree();
    fs.writeFileSync(path.join(wt.path, 'reviewed.ts'), 'export const x = 1;\n');
    sh(wt.path, 'git add -A && git commit -qm reviewed && git checkout -q --detach');

    const handle = await openWorktreeHandle({ worktreePath: wt.path }, ws);

    expect(handle?.kind).toBe('git');
    if (handle?.kind !== 'git') return;
    expect(handle.git.branch).toBeNull();
    expect((await handle.git.diff('base')).files.map((f) => f.path)).toEqual(['reviewed.ts']);
  });

  it('treats a worktree that is already gone as archived', async () => {
    const wt = await worktree();
    sh(CLONE, `git worktree remove --force ${JSON.stringify(wt.path)}`);
    await expect(archiveSessionWorktree({ session: { worktreePath: wt.path }, sourceCheckoutPath: CLONE })).resolves.toBeUndefined();
  });

  // Seen twice in a real home: a chat archived seconds after it opened, while
  // `yarn install` ran. git dropped its record of the worktree, left the
  // folder behind ("Directory not empty"), and the chat could never be archived.
  it('stops a setup script that is still running, and everything it started, before removing the worktree', async () => {
    const wt = await worktree();
    const setup = runWorktreeScript({ command: `sh -c '${INSTALL}' & wait`, worktreePath: wt.path, sourceCheckoutPath: CLONE });
    await until(() => fs.existsSync(path.join(wt.path, 'node_modules', 'p39')));

    await archiveSessionWorktree({ session: { worktreePath: wt.path }, sourceCheckoutPath: CLONE });

    expect(await setup).toMatchObject({ ok: false, stopped: true });
    await new Promise((r) => setTimeout(r, 200));
    expect(fs.existsSync(wt.path)).toBe(false);
    expect(fs.existsSync(recordOf(wt))).toBe(false);
    expect(sh(CLONE, `git rev-parse refs/heads/${wt.branch}`)).toBeTruthy();
  });

  it('leaves the setup script running when the archive is refused', async () => {
    const wt = await worktree();
    fs.writeFileSync(path.join(wt.path, 'notes.md'), 'draft\n');
    const setup = runWorktreeScript({ command: 'sleep 0.5; echo done', worktreePath: wt.path, sourceCheckoutPath: CLONE });

    await expect(archiveSessionWorktree({ session: { worktreePath: wt.path }, sourceCheckoutPath: CLONE })).rejects.toMatchObject({ name: 'DirtyWorktreeError' });

    expect(await setup).toEqual({ ok: true, exitCode: 0, output: 'done\n' });
  });

  it('finishes the removal when git drops its record and leaves the folder', async () => {
    const wt = await worktree();
    beforeRemoval(wt, 'rm -rf "$(git rev-parse --absolute-git-dir)"');

    await archiveSessionWorktree({ session: { worktreePath: wt.path }, sourceCheckoutPath: CLONE });

    expect(fs.existsSync(wt.path)).toBe(false);
  });

  it('keeps the folder when the removal fails and git still has its record', async () => {
    const wt = await worktree();
    beforeRemoval(wt, 'mv .git moved-git; exit 1');

    await expect(archiveSessionWorktree({ session: { worktreePath: wt.path }, sourceCheckoutPath: CLONE })).rejects.toThrow();

    expect(fs.existsSync(path.join(wt.path, 'README.md'))).toBe(true);
  });

  it('asks about uncommitted files in a worktree whose .git is gone', async () => {
    const wt = await worktree();
    fs.writeFileSync(path.join(wt.path, 'notes.md'), 'draft\n');
    fs.rmSync(path.join(wt.path, '.git'));
    const session = { worktreePath: wt.path, branchName: wt.branch };

    for (const refuse of [preflightArchiveSessionWorktree, archiveSessionWorktree]) {
      const err = await refuse({ session, sourceCheckoutPath: CLONE }).catch((e: unknown) => e);
      expect(uncommittedFilesOf(err)?.files).toEqual([{ path: 'notes.md', change: 'untracked' }]);
    }
    fs.rmSync(path.join(wt.path, 'notes.md'));
    await archiveSessionWorktree({ session, sourceCheckoutPath: CLONE });
    expect(fs.existsSync(wt.path)).toBe(false);
    expect(fs.existsSync(recordOf(wt))).toBe(false);
  });

  it('asks about what setup writes in a forgotten worktree as it is stopped', async () => {
    const wt = await worktree();
    const setup = runWorktreeScript({ command: `trap 'echo draft > notes.md; exit 0' TERM; mkdir -p node_modules && touch node_modules/ready; sleep 20 & wait`, worktreePath: wt.path, sourceCheckoutPath: CLONE });
    await until(() => fs.existsSync(path.join(wt.path, 'node_modules', 'ready')));
    fs.rmSync(recordOf(wt), { recursive: true });

    const err = await archiveSessionWorktree({ session: { worktreePath: wt.path, branchName: wt.branch }, sourceCheckoutPath: CLONE }).catch((e: unknown) => e);

    expect(uncommittedFilesOf(err)?.files).toEqual([{ path: 'notes.md', change: 'untracked' }]);
    expect(await setup).toMatchObject({ ok: false, stopped: true });
  });

  it('archives a worktree git has already forgotten, when its branch has everything in it', async () => {
    const wt = await worktree();
    fs.writeFileSync(path.join(wt.path, 'feature.ts'), 'export const x = 1;\n');
    sh(wt.path, 'git add -A && git commit -qm feature');
    const head = sh(wt.path, 'git rev-parse HEAD');
    fs.mkdirSync(path.join(wt.path, 'node_modules'));
    fs.writeFileSync(path.join(wt.path, 'node_modules', 'x.js'), '');
    // What the removal that stopped partway leaves: some files gone, and no record.
    fs.rmSync(path.join(wt.path, 'README.md'));
    fs.rmSync(recordOf(wt), { recursive: true });
    const session = { worktreePath: wt.path, branchName: wt.branch };

    await preflightArchiveSessionWorktree({ session, sourceCheckoutPath: CLONE });
    await archiveSessionWorktree({ session, sourceCheckoutPath: CLONE });

    expect(fs.existsSync(wt.path)).toBe(false);
    expect(sh(CLONE, `git rev-parse refs/heads/${wt.branch}`)).toBe(head);
  });

  it('names what a forgotten worktree holds that its branch does not, then removes it when confirmed', async () => {
    const wt = await worktree();
    fs.writeFileSync(path.join(wt.path, 'README.md'), '# edited\n');
    fs.writeFileSync(path.join(wt.path, 'notes.md'), 'draft\n');
    fs.rmSync(recordOf(wt), { recursive: true });
    const session = { worktreePath: wt.path, branchName: wt.branch };

    for (const refuse of [preflightArchiveSessionWorktree, archiveSessionWorktree]) {
      const err = await refuse({ session, sourceCheckoutPath: CLONE }).catch((e: unknown) => e);
      expect((err as Error).name).toBe('DirtyWorktreeError');
      expect(uncommittedFilesOf(err)).toEqual({ files: [{ path: 'notes.md', change: 'untracked' }, { path: 'README.md', change: 'changed' }], omitted: 0 });
    }
    // Without its branch to compare with, every file counts.
    const unknown = await archiveSessionWorktree({ session: { worktreePath: wt.path }, sourceCheckoutPath: CLONE }).catch((e: unknown) => e);
    expect(uncommittedFilesOf(unknown)?.files.map((f) => f.path)).toEqual(['notes.md', 'README.md']);
    expect(fs.readFileSync(path.join(wt.path, 'notes.md'), 'utf8')).toBe('draft\n');

    await archiveSessionWorktree({ session, sourceCheckoutPath: CLONE, force: true });
    expect(fs.existsSync(wt.path)).toBe(false);
  });

  it('never takes a worktree of a repository that moved for a forgotten one', async () => {
    const wt = await worktree();
    expect(await isLeftoverWorktree(wt.path, CLONE)).toBe(false);
    fs.writeFileSync(path.join(wt.path, '.git'), `gitdir: ${path.join(ROOT, 'moved', '.git', 'worktrees', path.basename(wt.path))}\n`);
    expect(await isLeftoverWorktree(wt.path, CLONE)).toBe(false);
    await expect(preflightArchiveSessionWorktree({ session: { worktreePath: wt.path }, sourceCheckoutPath: CLONE })).rejects.toThrow();
    expect(fs.existsSync(path.join(wt.path, 'README.md'))).toBe(true);
  });
});
