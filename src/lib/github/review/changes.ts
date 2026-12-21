import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { getDbPath } from '@/lib/config/paths';
import { reviewFolders } from '@/lib/db/queries';
import { processState } from '@/lib/process-state';
import { sanitizeChildEnv } from '@/lib/utils/sanitize-child-env';
import { untraced } from '@/lib/utils/untraced';
import { githubRepoFromRemoteUrl } from '../remote';
import { gh, endpoint } from './github';
import type { Pull, PullFile } from './types';

const execute = promisify(execFile);
export async function git(cwd: string, args: string[], maxBuffer = 4 * 1024 * 1024) {
  const { stdout } = await execute(untraced('git'), args, {
    cwd, env: sanitizeChildEnv({ GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' }),
    timeout: 20000, maxBuffer,
  });
  return stdout;
}

type Folder = { workspaceId: string; path: string; repo: string | null };
const folders = processState('review.folders', () => new Map<string, { until: number; rows: Promise<Folder[]> }>());
export async function matchingFolders(repo: string) {
  const key = getDbPath();
  let entry = folders.get(key);
  if (!entry || entry.until < Date.now()) {
    const candidates = reviewFolders();
    const rows = async () => {
      const found: Folder[] = [];
      for (let i = 0; i < candidates.length; i += 6) {
        found.push(...await Promise.all(candidates.slice(i, i + 6).map(async folder => ({
          ...folder, repo: await git(folder.path, ['remote', 'get-url', 'origin']).then(githubRepoFromRemoteUrl).catch(() => null),
        }))));
      }
      return found;
    };
    entry = { until: Date.now() + 60000, rows: rows() };
    folders.set(key, entry);
  }
  return (await entry.rows).filter(f => f.repo?.toLowerCase() === repo.toLowerCase());
}

export function localFiles(names: string, counts: string[]): PullFile[] {
  const parts = names.split('\0');
  const files: PullFile[] = [];
  let i = 0;
  while (parts[i]) {
    const code = parts[i++][0];
    const oldPath = code === 'R' ? parts[i++] : undefined;
    const path = parts[i++];
    const [added, deleted] = counts[files.length].split('\t');
    const binary = added === '-';
    files.push({ path, oldPath, binary, additions: binary ? 0 : Number(added), deletions: binary ? 0 : Number(deleted),
      status: code === 'A' ? 'added' : code === 'D' ? 'removed' : code === 'R' ? 'renamed' : 'modified' });
  }
  return files;
}

type Changes = { files: PullFile[]; local?: { cwd: string; base: string } };

export async function localChanges(cwd: string, pull: Pull): Promise<Changes> {
  const { headSha, baseSha } = pull;
  const mergeBase = () => git(cwd, ['merge-base', baseSha, headSha]);
  const base = (await mergeBase().catch(async () => {
    const origin = githubRepoFromRemoteUrl(await git(cwd, ['remote', 'get-url', 'origin']));
    if (origin?.toLowerCase() !== pull.repo.toLowerCase()) throw new Error('Repository changed.');
    // Fetch objects only. No checkout, branch update, submodules or FETCH_HEAD.
    await git(cwd, ['fetch', '--no-tags', '--no-write-fetch-head', '--no-recurse-submodules',
      '--refmap=', 'origin', 'refs/pull/' + pull.number + '/head', baseSha]);
    return mergeBase();
  })).trim();
  const diff = ['diff', '--no-ext-diff', '--no-textconv', '-M', '-z', base, headSha, '--'];
  const [names, counts] = await Promise.all(['--name-status', '--numstat'].map(flag => git(cwd, ['diff', flag, ...diff.slice(1)])));
  // numstat -z encodes renames as counts, an empty name, old name, new name.
  const fields = counts.split('\0');
  const stats: string[] = [];
  for (let i = 0; fields[i]; i++) {
    stats.push(fields[i]);
    if (/^(?:\d+|-)\t(?:\d+|-)\t$/.test(fields[i])) i += 2;
  }
  return { files: localFiles(names, stats), local: { cwd, base } };
}

async function remoteChanges(pull: Pull): Promise<Changes> {
  const files: PullFile[] = [];
  for (let page = 1; page <= 30; page++) {
    const rows = JSON.parse(await gh(['api', endpoint(pull) + '/files?per_page=100&page=' + page]));
    for (const row of rows) {
      files.push({ path: row.filename, oldPath: row.previous_filename, status: row.status,
        additions: row.additions, deletions: row.deletions, patch: row.patch });
    }
    if (rows.length < 100 || files.length >= pull.changedFiles) break;
  }
  // The files endpoint follows the PR, so don't cache a racing push under
  // the previously reviewed revision.
  const shas = await gh(['api', endpoint(pull), '--jq', '[.base.sha,.head.sha] | join(" ")']);
  if (shas.trim() !== pull.baseSha + ' ' + pull.headSha) throw new Error('Changes moved. Refresh this pull request.');
  return { files };
}

const cache = processState('review.changes', () => new Map<string, Promise<Changes>>());
async function changes(viewer: string, pull: Pull) {
  const key = [getDbPath(), viewer, pull.repo, pull.number, pull.baseSha, pull.headSha].join(':');
  const cached = cache.get(key);
  if (cached) return cached;
  const read = async () => {
    const [folder] = await matchingFolders(pull.repo);
    if (folder) {
      const local = await localChanges(folder.path, pull).catch(() => null);
      if (local) return local;
    }
    return remoteChanges(pull);
  };
  if (cache.size >= 6) cache.delete(cache.keys().next().value!);
  const next = read().catch(error => { cache.delete(key); throw error; });
  cache.set(key, next);
  return next;
}

export async function changedFiles(viewer: string, pull: Pull) {
  const { files, local } = await changes(viewer, pull);
  return { local: !!local, files: files.map(({ path, oldPath, additions, deletions, status, binary }) =>
    ({ path, oldPath, additions, deletions, status, binary })) };
}

// A client names a file by its path in this PR's list. Git only ever sees
// the list's own entry, never a path, folder or object from the client. A
// position would point at another file whenever the list is rebuilt in a
// different order (a GitHub read one time, a local one the next).
export async function fileContents(viewer: string, pull: Pull, path: string) {
  const { files, local } = await changes(viewer, pull);
  const file = files.find(entry => entry.path === path);
  if (!file) throw new Error('Refresh the file list.');
  if (!local) return { kind: 'patch' as const, patch: file.patch ?? null };
  if (file.binary) return { kind: 'binary' as const };
  const blob = (sha: string, path: string) => git(local.cwd, ['cat-file', 'blob', sha + ':' + path], 1024 * 1024);
  try {
    const [base, current, diff] = await Promise.all([
      file.status === 'added' ? '' : blob(local.base, file.oldPath ?? file.path),
      file.status === 'removed' ? '' : blob(pull.headSha, file.path),
      git(local.cwd, ['--literal-pathspecs', 'diff', '--no-color', '--no-ext-diff', '--no-textconv', '-M', '-U3',
        local.base, pull.headSha, '--', ...(file.oldPath ? [file.oldPath] : []), file.path]).catch(() => ''),
    ]);
    if (base.includes('\0') || current.includes('\0')) return { kind: 'binary' as const };
    const start = diff.indexOf('\n@@ ');
    return { kind: 'split' as const, base, current, patch: start < 0 ? '' : diff.slice(start + 1) };
  } catch {
    return { kind: 'unavailable' as const };
  }
}
