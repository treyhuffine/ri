import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { lstat, mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { sanitizeChildEnv } from '@/lib/utils/sanitize-child-env';

const execFileAsync = promisify(execFile);

/**
 * A worktree git has forgotten while its folder is still on disk.
 *
 * `git worktree remove` deletes the files, then its own record of the
 * worktree, and it drops the record even when a file couldn't be deleted
 * ("Directory not empty", when something is still writing there). What's
 * left has a `.git` file pointing at a record that's gone, or no `.git` at
 * all if that was deleted. In the first case every git command in it fails,
 * and archiving failed on it for good, forced or not.
 */

/** Where git keeps its record of a worktree, from the `.git` file in it. Null when that's missing or something else. */
export async function worktreeRecord(worktreePath: string): Promise<string | null> {
  const pointer = await readFile(/* turbopackIgnore: true */ path.join(/* turbopackIgnore: true */ worktreePath, '.git'), 'utf8').catch(() => '');
  return pointer.match(/^gitdir: (.+)$/m)?.[1]?.trim() ?? null;
}

/** Whether git has dropped a worktree's record, rather than the whole repository being out of reach. */
export function recordDropped(record: string): boolean {
  return !existsSync(/* turbopackIgnore: true */ record) && existsSync(/* turbopackIgnore: true */ path.dirname(path.dirname(record)));
}

/**
 * Whether `worktreePath` is one: its `.git` is gone, or names a record that
 * this repository no longer has. A record in any other place says nothing:
 * the repository may have moved, or be on a drive that isn't connected.
 */
export async function isLeftoverWorktree(worktreePath: string, sourceCheckoutPath: string | undefined): Promise<boolean> {
  if (!sourceCheckoutPath || sourceCheckoutPath === worktreePath || !existsSync(/* turbopackIgnore: true */ worktreePath)) return false;
  const record = await worktreeRecord(worktreePath);
  if (record ? !recordDropped(record) : await hasGitEntry(worktreePath)) return false;
  const common = await commonGitDir(sourceCheckoutPath).catch(() => null);
  return common !== null && (!record || path.dirname(record) === path.join(/* turbopackIgnore: true */ common, 'worktrees'));
}

/** Whether there's a `.git` of any kind. One that can't be read counts, so only a missing one says it's gone. */
async function hasGitEntry(worktreePath: string): Promise<boolean> {
  return lstat(/* turbopackIgnore: true */ path.join(/* turbopackIgnore: true */ worktreePath, '.git')).then(
    () => true,
    (err: NodeJS.ErrnoException) => err.code !== 'ENOENT',
  );
}

/**
 * The files a leftover holds that the chat's branch doesn't, in the shape of
 * agentex's status. The worktree's own index and HEAD went with its record,
 * so this compares with the branch, through an index of its own. Files that
 * are missing aren't work: the removal that stopped partway deleted them.
 * Without the branch, every file counts, so nothing goes unasked.
 */
export async function leftoverStatus(
  worktreePath: string,
  sourceCheckoutPath: string,
  branch: string | null | undefined,
): Promise<import('@agentex/workspace').WorkspaceStatus> {
  const scratch = await mkdtemp(path.join(/* turbopackIgnore: true */ os.tmpdir(), 'ri-leftover-'));
  try {
    const env = {
      ...sanitizeChildEnv(),
      GIT_DIR: await commonGitDir(sourceCheckoutPath),
      GIT_WORK_TREE: worktreePath,
      GIT_INDEX_FILE: path.join(/* turbopackIgnore: true */ scratch, 'index'),
    };
    const git = async (...args: string[]): Promise<string[]> => {
      const { stdout } = await execFileAsync('git', args, { cwd: worktreePath, env, maxBuffer: 64 * 1024 * 1024 });
      return stdout.split('\0').filter(Boolean).sort();
    };
    const tip = branch ? await git('rev-parse', '--verify', '--quiet', `refs/heads/${branch}`).catch(() => []) : [];
    await git('read-tree', tip[0]?.trim() || '--empty');
    const modified = await git('diff', '--name-only', '--diff-filter=d', '-z');
    const untracked = await git('ls-files', '--others', '--exclude-standard', '-z');
    return { dirty: modified.length + untracked.length > 0, modified, untracked, staged: [], ahead: 0, behind: 0 };
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

/** Delete what's left of a worktree, trying again while something finishes writing in it. */
export async function removeLeftoverWorktree(worktreePath: string): Promise<void> {
  await rm(/* turbopackIgnore: true */ worktreePath, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}

/** The repository's own git folder, resolved the way git writes it into a worktree's `.git`. */
async function commonGitDir(checkout: string): Promise<string> {
  const { stdout } = await execFileAsync('git', ['rev-parse', '--git-common-dir'], { cwd: checkout, env: sanitizeChildEnv(), timeout: 10_000 });
  return realpath(/* turbopackIgnore: true */ path.resolve(/* turbopackIgnore: true */ checkout, stdout.trim()));
}
