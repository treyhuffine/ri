import { createHash } from 'node:crypto';
import { lstat, readFile } from 'node:fs/promises';
import path from 'node:path';
import type { z } from 'zod';
import type { WorkResultReviewScope, WorkResultWalkthrough } from '@/db/types';
import { ActionError } from '@/lib/actions/types';
import { saveAttachment } from '@/lib/attachments/save';
import { getAttachmentsDir } from '@/lib/config/paths';
import { getChatSession, listReferenceFoldersForWorkspace } from '@/lib/db/queries';
import { githubRepoFromRemoteUrl } from '@/lib/github/remote';
import { git } from '@/lib/github/review/changes';
import { gh, endpoint } from '@/lib/github/review/github';
import { assertPersonalCapability } from '@/lib/home/authority';
import { referenceFolderPath } from '@/lib/reference-folders/resolve';
import { getWorkResultSourceWorkspace } from './reviewer-preferences';
import type { reportChangesSchema } from './validation';

type Input = NonNullable<z.infer<typeof reportChangesSchema>>[number];
type Saved = NonNullable<WorkResultWalkthrough['changes']>;
/** The most diff one handoff may save, across all its changes. */
const PATCH_LIMIT = 16 * 1024 * 1024;
const tooBig = () => new ActionError('invalid_params', 'Use nonempty diffs totaling at most 16 MiB.');
const digest = (data: Buffer) => createHash('sha256').update(data).digest('hex');

async function published(change: Input, number: number) {
  if (!change.repo.includes('/')) throw new ActionError('invalid_params', 'Use owner/repository for a GitHub pull request.');
  const api = endpoint({ repo: change.repo, number });
  const observe = () => gh(['api', api, '--jq', '[.head.sha,.head.ref,.base.sha,.base.ref] | @tsv']);
  const before = await observe();
  const [head, branch, baseSha, base] = before.trim().split('\t');
  if (head !== change.head_sha || branch !== change.branch || !/^[a-f0-9]{40}$/.test(baseSha)
    || !base || (change.base_sha && change.base_sha !== baseSha)) {
    throw new ActionError('conflict', 'The pull request has moved. Check the branch and commits before handing it off.');
  }
  const patch = await gh(['api', api, '-H', 'Accept: application/vnd.github.diff']);
  if (before !== await observe()) throw new ActionError('conflict', 'The pull request changed while saving its diff.');
  return { patch, baseSha, base, number };
}

// Only the producing agent's registered folders are candidates. Other worktrees
// of the same repository share Git objects. Never read the working tree or index.
async function local(change: Input, folders: { alias: string; cwd: string }[]) {
  if (!change.base_sha) throw new ActionError('invalid_params', 'A local change needs its full base_sha.');
  for (const { alias, cwd } of folders) {
    const repo = change.repo.includes('/')
      ? await git(cwd, ['remote', 'get-url', 'origin']).then(githubRepoFromRemoteUrl).catch(() => null)
      : alias;
    if (repo?.toLowerCase() !== change.repo.toLowerCase()) continue;
    const ref = 'refs/heads/' + change.branch;
    const head = await git(cwd, ['check-ref-format', ref]).then(() =>
      git(cwd, ['show-ref', '--hash', '--verify', ref])).catch(() => '');
    if (head.trim() !== change.head_sha) continue;
    // One byte over the limit, so a diff that's too big says so instead of
    // failing as an unreadable commit.
    const patch = await git(cwd, ['--no-replace-objects', 'diff', '--no-ext-diff', '--no-textconv', '--no-color',
      change.base_sha + '...' + change.head_sha, '--'], PATCH_LIMIT + 1).catch(error => {
      if ((error as { code?: string }).code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') throw tooBig();
      throw error;
    });
    return { patch, baseSha: change.base_sha };
  }
  throw new ActionError('conflict', 'Cannot verify ' + change.repo + ' at that branch and commit in the agent’s folders.');
}

export async function captureChanges(sessionId: string, userId: string, requestId: string, inputs: Input[]) {
  assertPersonalCapability('Code review');
  const session = getChatSession(sessionId);
  if (!session || session.userId !== userId || session.surfaceKind === 'result_review') {
    throw new ActionError('unsupported', 'Only the producing chat can save changes.');
  }
  const workspace = getWorkResultSourceWorkspace(userId, sessionId, session.executionId);
  const folders = workspace?.isGit ? [{ alias: path.basename(workspace.cwd), cwd: workspace.cwd }] : [];
  for (const row of listReferenceFoldersForWorkspace(workspace?.id ?? null)) {
    const cwd = referenceFolderPath(row);
    if (cwd) folders.push({ alias: row.alias, cwd });
  }
  const seen = new Set<string>();
  const captured = [];
  let total = 0;
  // Read and check every change before saving any, so a refused handoff
  // leaves no patch files behind.
  for (const input of inputs) {
    const { repo, branch, head_sha: headSha, number } = input;
    const key = repo.toLowerCase() + (number ? '#' + number : ':' + branch);
    if (seen.has(key)) throw new ActionError('invalid_params', 'Include each change only once.');
    seen.add(key);
    const { patch, ...target } = await (number ? published(input, number) : local(input, folders)).catch(error => {
      if (error instanceof ActionError) throw error;
      throw new ActionError('conflict', 'Could not capture the diff for ' + key + '. Check access and the commits.');
    });
    const data = Buffer.from(patch);
    total += data.length;
    if (!patch.startsWith('diff --git ') || total > PATCH_LIMIT) throw tooBig();
    captured.push({ data, key, repo, branch, headSha, target });
  }
  const snapshots = [];
  for (const { data, key, repo, branch, headSha, target } of captured) {
    const file = await saveAttachment({
      data, originalName: repo.replace('/', '-') + '-' + headSha.slice(0, 10) + '.patch',
      idempotencyKey: JSON.stringify(['handoff-patch', userId, sessionId, requestId, key, headSha, target.baseSha]),
    });
    snapshots.push({ file, change: { repo, branch, headSha, ...target, fileName: file.fileName, digest: digest(data) } });
  }
  return snapshots;
}

export async function snapshotsIntact(changes: Saved, files: WorkResultReviewScope['requested']['attachments']) {
  for (const change of changes) {
    const file = files.find(f => f.file_name === change.fileName);
    if (!file || !/^[a-z0-9-]+\.[a-z0-9]+$/i.test(file.file_name)) return false;
    const name = path.join(/* turbopackIgnore: true */ getAttachmentsDir(), file.file_name);
    try {
      const stat = await lstat(/* turbopackIgnore: true */ name);
      if (!stat.isFile() || stat.size !== file.size || digest(await readFile(/* turbopackIgnore: true */ name)) !== change.digest) return false;
    } catch { return false; }
  }
  return true;
}
