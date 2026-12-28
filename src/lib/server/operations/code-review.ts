import { assertPersonalCapability } from '@/lib/home/authority';
import { getDbPath } from '@/lib/config/paths';
import { processState } from '@/lib/process-state';
import { yieldToRequests } from '@/lib/utils/yield-to-requests';
import { chatChanges, ownPulls, cachedInbox, saveInbox, cachedPull, savePull, indexHandoffPage, pullChats } from '@/lib/db/queries';
import { matchingFolders, changedFiles, fileContents } from '@/lib/github/review/changes';
import { account, discussion, editPull, fetchPull, pullOptions, search, submitReview, type Address, type ReviewInput } from '@/lib/github/review/github';
import type { Pull, PullEdit, PullOwner } from '@/lib/github/review/types';

const state = processState('review.work', () => ({
  index: new Map<string, Promise<void>>(),
  reads: new Map<string, Promise<unknown>>(),
  // Bumped by every write, so a read asked for after a review, comment or
  // merge never joins one that started before it and shows the old state.
  writes: 0,
}));

function once<T>(key: string, run: () => Promise<T>): Promise<T> {
  const id = getDbPath() + ':' + state.writes + ':' + key;
  const pending = state.reads.get(id);
  if (pending) return pending as Promise<T>;
  const result = run().finally(() => state.reads.delete(id));
  state.reads.set(id, result);
  return result;
}

function viewer() {
  assertPersonalCapability('Code review');
  return once('viewer', account);
}

export function attached(sessionId: string) {
  assertPersonalCapability('Code review');
  return chatChanges(sessionId);
}

export async function inbox(saved: boolean) {
  const login = await viewer();
  if (saved) return cachedInbox(login);
  return once('list:' + login, async () => {
    const at = new Date().toISOString();
    const [authored, requested] = await Promise.all([search(login, 'authored'), search(login, 'requested')]);
    saveInbox(login, { authored, requested }, at);
    return cachedInbox(login);
  });
}

async function indexLinks() {
  const db = getDbPath();
  if (!state.index.has(db)) {
    state.index.set(db, (async () => {
      let cursor: string | undefined;
      do {
        cursor = indexHandoffPage(cursor);
        if (cursor) await yieldToRequests();
      } while (cursor);
    })().catch(error => { state.index.delete(db); throw error; }));
  }
  await state.index.get(db);
}

/** What a chat or an agent made, for the list beside it. */
export async function own(owner: PullOwner) {
  const login = await viewer();
  await indexLinks();
  return ownPulls(login, owner);
}

/** One read of a pull request, shared by everyone asking for it right now: open screens and every chat watching it. */
function read(login: string, ref: Address) {
  return once(`detail:${login}:${ref.repo.toLowerCase()}#${ref.number}`, async () => {
    const data = await fetchPull(login, ref, cachedPull(login, ref));
    savePull(login, data.summary, data.details, data.etag);
    return cachedPull(login, ref);
  });
}

/** Where a pull request stands on GitHub right now, for a watch. */
export async function live(ref: Address): Promise<Pull> {
  const record = await read(await viewer(), ref);
  if (!record?.details) throw new Error('GitHub could not be read. Try again.');
  return { ...record.summary, ...record.details };
}

export async function pull(ref: Address, saved: boolean, expectedViewer?: string) {
  const login = await viewer();
  if (expectedViewer && login !== expectedViewer) throw new Error('GitHub account changed. Reopen Code review.');
  const previous = cachedPull(login, ref);
  if (saved && !previous?.details) return null;
  const [record, folders] = await Promise.all([
    saved ? previous : read(login, ref),
    matchingFolders(ref.repo),
    indexLinks(),
  ]);
  if (!record?.details) return null;
  const ids = folders.map(f => f.workspaceId);
  return {
    viewer: login, pull: { ...record.summary, ...record.details },
    chats: pullChats(ref, ids), workspaceId: ids[0] ?? null, fetchedAt: record.fetchedAt,
  };
}

type Revision = Address & Pick<ReviewInput, 'viewer' | 'headSha' | 'baseSha'>;
async function revision(ref: Revision) {
  if (await viewer() !== ref.viewer) throw new Error('GitHub account changed. Reopen Code review.');
  const row = cachedPull(ref.viewer, ref);
  if (!row?.details || row.summary.headSha !== ref.headSha || row.summary.baseSha !== ref.baseSha) {
    throw new Error('Refresh to see the current changes.');
  }
  return { ...row.summary, ...row.details };
}

export async function files(input: Revision) {
  return changedFiles(input.viewer, await revision(input));
}

export async function file(input: Revision & { path: string }) {
  return fileContents(input.viewer, await revision(input), input.path);
}

export async function comments(input: Revision) {
  await revision(input);
  return once(`comments:${input.viewer}:${input.repo}#${input.number}`, () => discussion(input));
}

export async function review(input: ReviewInput) {
  const current = await revision(input);
  if (input.action === 'LINE') {
    const diff = await changedFiles(input.viewer, current);
    if (!diff.files.some(file => file.path === input.anchor?.path && !file.binary)) throw new Error('Choose a changed file.');
  }
  await submitReview(input);
  state.writes++;
  return { ok: true };
}

async function sameAccount(expected: string) {
  if (await viewer() !== expected) throw new Error('GitHub account changed. Reopen Code review.');
}

export async function options(input: Address & { viewer: string }) {
  await sameAccount(input.viewer);
  return once(`options:${input.viewer}:${input.repo}#${input.number}`, () => pullOptions(input.viewer, input));
}

/** Reviewers and labels change with the PR, not its code, so this needs no pinned revision. */
export async function edit(input: Address & PullEdit & { viewer: string }) {
  await sameAccount(input.viewer);
  await editPull(input);
  state.writes++;
  return { ok: true };
}
