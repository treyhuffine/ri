/**
 * What a chat's turns changed, and putting its files back to before one
 * (docs/turn-changes-and-restore.md). The home knows which turns there were
 * and in what order, and which device has the pictures. That device compares
 * them, decides what can go back, and does it. This asks it, and keeps what
 * it says.
 *
 * Files and the conversation are two operations on two systems, and stay two
 * here: each has its own outcome, kept and shown even when the other failed.
 */

import { uuidv7 } from 'uuidv7';
import type { RestoreOperationRecord, TurnChangesRecord } from '@/db/types';
import { ActionError } from '@/lib/actions/types';
import * as q from '@/lib/db/queries';
import { executionRequestKey } from '@/lib/home/execution-request';
import type { ConversationOutcome, NativeBoundary, RewindSupport } from '@/lib/harness/conversation-rewind';
import { processState } from '@/lib/process-state';
import { publishTurnChanges } from '@/lib/realtime/bus';
import { editableFoldersOn } from '@/lib/reference-folders/resolve';
import { admitChange, busyWith, movingTo, refusedChange } from '@/lib/transfer/moving';
import { answerSnapshotOp, type SnapshotAnswer, type SnapshotAnswers, type SnapshotOp } from '@/lib/turn-snapshots/device';
import type { RestoreBlocker, RestorePlan, RestoreRequest, RestoreResult, RestoreStep } from '@/lib/turn-snapshots/restore-types';
import { canonicalPath, overlaps } from '@/lib/turn-snapshots/roots';
import { RESERVATION_WAIT_MS } from '@/lib/turn-snapshots/reservations';
import { TURN_SNAPSHOTS_CAPABILITY, type SnapshotState, type TurnRoot, type UncoveredReason, type UncoveredSummary } from '@/lib/turn-snapshots/types';
import { requestWorker, WorkerRequestError, WorkerUnavailableError } from '@/lib/workers/hub';
import { executionResourcePolicy } from '@/lib/workspaces/access';
import * as store from './queries';
import { FILES_RESTORED_EVENT, type BlockerView, type RestorePreview, type RestoreView, type TurnChangesList, type TurnChangesView } from './view';

/** File names sent with each turn. The rest come when someone looks. */
const NAMED_FILES = 8;
/** Turns one restore can go back over. Past this, work happened elsewhere or it isn't one mistake any more. */
const MAX_STEPS = 500;
/** Comparing and restoring read real files, which on a large project takes a while. */
const LOOK_MS = 120_000;
const APPLY_MS = 10 * 60_000;

// ─── The device that has the folders ──────────────────────────

interface Place {
  sessionId: string;
  deviceId: string;
  isHome: boolean;
  executionId: string | null;
  generation: number | null;
}

function allow(sessionId: string, operation: 'inspectFiles' | 'editFiles'): void {
  const { refusal } = executionResourcePolicy({ chatId: sessionId, operation });
  if (refusal) throw new ActionError(refusal.status === 404 ? 'not_found' : 'unsupported', refusal.body.message);
}

function placeOf(sessionId: string): Place {
  const placement = q.chatPlacement(sessionId);
  if (!placement) throw new ActionError('not_found', 'This chat no longer exists.');
  return { sessionId, deviceId: placement.deviceId, isHome: placement.isHome, executionId: placement.executionId, generation: placement.generation };
}

/** Where something was recorded. Pictures never leave the device that took them, so that's who to ask, wherever the chat is now. */
const recordedAt = (sessionId: string, row: Pick<TurnChangesRecord, 'deviceId' | 'executionId' | 'generation'>): Place =>
  ({ sessionId, deviceId: row.deviceId, isHome: row.deviceId === q.getHome()?.hostDeviceId, executionId: row.executionId, generation: row.generation });

/** It may or may not have happened: the device was asked and didn't say. */
class UnconfirmedError extends ActionError {
  constructor(message: string) {
    super('conflict', message);
  }
}

async function ask<K extends keyof SnapshotAnswers>(place: Place, op: Extract<SnapshotOp, { op: K }>, timeoutMs = LOOK_MS): Promise<SnapshotAnswers[K]> {
  let answer: SnapshotAnswer<K>;
  if (place.isHome) answer = await answerSnapshotOp(op) as SnapshotAnswer<K>;
  else {
    const name = q.getDevice(place.deviceId)?.name ?? 'Its device';
    try {
      const response = await requestWorker(place.deviceId, 'turn_snapshots', { executionId: place.executionId ?? '', generation: place.generation ?? 0, op }, timeoutMs, TURN_SNAPSHOTS_CAPABILITY) as { status: number; body: unknown };
      if (response.status !== 200) throw new ActionError('conflict', (response.body as { message?: string } | null)?.message ?? `${name} refused.`);
      answer = response.body as SnapshotAnswer<K>;
    } catch (error) {
      if (error instanceof WorkerUnavailableError) throw new ActionError('conflict', `${name} is not connected right now. The files are there.`);
      if (error instanceof WorkerRequestError) {
        throw error.unsupported ? new ActionError('unsupported', `${name} runs an older Ri that can't do this. Update Ri there.`)
          : new UnconfirmedError(`${name} didn't answer. (${error.message})`);
      }
      throw error;
    }
  }
  if (answer.ok) return answer.value;
  throw new ActionError(answer.error === 'gone' ? 'not_found' : answer.error === 'invalid' ? 'unsupported' : 'conflict',
    answer.error === 'gone' ? "These changes aren't kept any more." : answer.message);
}

// ─── Showing ──────────────────────────────────────────────────

const taken = (state: SnapshotState | null) => (state?.status === 'taken' ? state : null);
const missing = (root: TurnRoot) => (root.before.status === 'unavailable' ? root.before.reason : root.after?.status === 'unavailable' ? root.after.reason : null);

/** By reason, on whichever side had more: a secret the turn deleted is left out of the list too. */
function leftOut(root: TurnRoot): UncoveredSummary['counts'] {
  const [before, after] = [root.before, root.after].map((state) => Object.entries(taken(state)?.uncovered.counts ?? {}) as [UncoveredReason, number][]);
  const most: UncoveredSummary['counts'] = Object.fromEntries(before!);
  for (const [reason, n] of after!) most[reason] = Math.max(n, most[reason] ?? 0);
  return most;
}

function turnView({ report, ...row }: TurnChangesRecord): TurnChangesView {
  return {
    id: row.id, anchorEventId: row.anchorEventId, state: report.state, end: report.end, startedAt: report.startedAt, endedAt: report.endedAt,
    messages: report.turns.flatMap((turn) => (turn.sourceEventId ? [turn.sourceEventId] : [])),
    byItself: report.openedBy === 'harness', backgroundTasks: report.backgroundTasks, shared: report.sharedWith.length > 0,
    folders: report.roots.map((root) => ({
      unit: root.unit, label: root.label, missing: missing(root), startedLate: taken(root.before)?.when === 'after_start',
      uncovered: leftOut(root),
      changes: root.changes && { ...root.changes, first: root.changes.first.slice(0, NAMED_FILES) },
    })),
  };
}

function restoreView(row: RestoreOperationRecord, undone: ReadonlySet<string | null>): RestoreView {
  const state = row.result?.state ?? null;
  return {
    id: row.id, at: row.heardAt, turnId: row.turnId, undoes: row.undoes, state, problem: row.result?.problem ?? null,
    fileCount: row.result?.fileCount ?? 0, files: row.result?.files ?? [], conversation: row.conversation,
    canUndo: (state === 'done' || state === 'kept') && !undone.has(row.id) && !!row.result?.step?.roots.some((root) => root.after),
  };
}

export function listTurnChanges(sessionId: string, limit: number): TurnChangesList {
  allow(sessionId, 'inspectFiles');
  const rows = store.latestTurnChanges(sessionId, limit + 1);
  const restores = store.latestRestores(sessionId, limit);
  for (const row of restores) if (!row.result || row.result.state === 'applying') reconcile(sessionId, row);
  const undone = new Set(restores.filter((row) => row.result?.state === 'done').map((row) => row.undoes));
  return {
    turns: rows.slice(0, limit).map(turnView), restores: restores.map((row) => restoreView(row, undone)), more: rows.length > limit,
    canRestore: !executionResourcePolicy({ chatId: sessionId, operation: 'editFiles' }).refusal,
  };
}

function folderOf(sessionId: string, turnId: string, unit: string, orLater = false) {
  allow(sessionId, 'inspectFiles');
  const row = store.getTurnChanges(sessionId, turnId);
  for (const each of row ? [row, ...(orLater ? store.turnChangesSince(sessionId, row.heardAt, MAX_STEPS) : [])] : []) {
    const root = each.report.roots.find((one) => one.unit === unit);
    if (root) return { place: recordedAt(sessionId, each), root, before: taken(root.before), after: taken(root.after) };
  }
  throw new ActionError('not_found', "These changes aren't kept any more.");
}

export async function turnFiles(sessionId: string, turnId: string, unit: string) {
  const { place, root, before, after } = folderOf(sessionId, turnId, unit);
  if (!before || !after) throw new ActionError('not_found', "This turn's changes weren't recorded.");
  return ask(place, { op: 'files', store: root.store, before: before.id, after: after.id });
}

export async function turnFile(sessionId: string, turnId: string, unit: string, file: { path: string; oldPath?: string }) {
  const { place, root, before, after } = folderOf(sessionId, turnId, unit);
  if (!before || !after) throw new ActionError('not_found', "This turn's changes weren't recorded.");
  return ask(place, { op: 'file', store: root.store, before: before.id, after: after.id, ...file });
}

/**
 * A file as it is now beside what restoring would put there. Only contents a
 * preview named, from the same folder's store. A folder linked after the turn
 * is in a later one.
 */
export async function restoreFile(sessionId: string, unit: string, turnId: string, contents: { now: string | null; to: string | null }) {
  const { place, root } = folderOf(sessionId, turnId, unit, true);
  return ask(place, { op: 'contents', store: root.store, before: contents.now, after: contents.to });
}

// ─── What to put back ─────────────────────────────────────────

type Aim = { turnId: string } | { undoes: string };

/** Stands where a folder has no picture and so no store. */
const NO_UNIT = '0'.repeat(16);

/** Turns looked at in each other chat. One further back leaves the overlap unknown, which is never read as nothing. */
const MAX_THEIRS = 200;

/** What the other chats at work in these folders during a turn saw change meanwhile. A file in both could be theirs. */
function othersDuring({ report, deviceId }: TurnChangesRecord): RestoreStep['others'] {
  const until = report.endedAt ?? new Date().toISOString();
  // It could have been anywhere in these.
  const unknown = report.roots.map((root) => ({ store: NO_UNIT, path: root.path, before: null, after: null, beganFirst: true, endedLast: true }));
  const others = report.sharedWith.flatMap((chat) => {
    const theirs = store.latestTurnChanges(chat, MAX_THEIRS)
      .filter((row) => row.deviceId === deviceId && row.report.startedAt <= until && (row.report.endedAt ?? until) >= report.startedAt)
      .flatMap((row) => row.report.roots.flatMap((root) => {
        const mine = report.roots.filter((each) => overlaps(each.path, root.path));
        if (mine.length === 0) return [];
        const theirs = taken(root.before);
        return [{
          store: root.store, path: root.path, before: theirs?.id ?? null, after: taken(root.after)?.id ?? null,
          // A chat works from when its first picture is done. One its harness
          // started by itself was at work before that, too.
          beganFirst: !theirs || theirs.when === 'after_start' || mine.some((each) => theirs.at <= (taken(each.before)?.at ?? until)),
          endedLast: (row.report.endedAt ?? until) >= until,
        }];
      }));
    return theirs.length > 0 ? theirs : unknown;
  });
  return others.length > MAX_THEIRS ? unknown : others;
}

const turnStep = (row: TurnChangesRecord): RestoreStep => ({
  id: row.id, kind: 'turn', others: othersDuring(row),
  roots: row.report.roots.filter((root) => root.unit !== NO_UNIT).map((root) => ({
    unit: root.unit, store: root.store, path: root.path, label: root.label, kind: root.kind,
    before: taken(root.before)?.id ?? null, after: taken(root.after)?.id ?? null,
    gitBefore: taken(root.before)?.git ?? null, gitAfter: taken(root.after)?.git ?? null,
  })),
});

/** The chosen turn and all the chat did after it, or the one restore being undone. */
function stepsFor(place: Place, aim: Aim): { steps: RestoreStep[]; boundary: NativeBoundary } {
  const elsewhere = (row: Pick<TurnChangesRecord, 'deviceId' | 'generation'>) => row.deviceId !== place.deviceId || row.generation !== place.generation;
  const nowhere: NativeBoundary = { nativeSessionId: null, nativeTurnId: null, nativeMessageId: null };
  if ('undoes' in aim) {
    const row = store.getRestore(place.sessionId, aim.undoes);
    if (!row?.result?.step) throw new ActionError('not_found', "That restore can't be undone.");
    if (elsewhere(row)) throw new ActionError('unsupported', 'This chat has moved to another device since that restore.');
    return { steps: [row.result.step], boundary: nowhere };
  }
  const from = store.getTurnChanges(place.sessionId, aim.turnId);
  if (!from) throw new ActionError('not_found', "This turn's changes aren't kept any more.");
  // Its first picture is from after it began, so nothing says how the files were before.
  if (from.report.roots.some((root) => taken(root.before)?.when === 'after_start')) {
    throw new ActionError('unsupported', 'The agent started this turn by itself, before Ri could look at the files. Restore to before an earlier turn instead.');
  }
  const turns = store.turnChangesSince(place.sessionId, from.heardAt, MAX_STEPS + 1);
  const restores = store.restoresSince(place.sessionId, from.heardAt, MAX_STEPS + 1);
  if (turns.length + restores.length > MAX_STEPS) throw new ActionError('unsupported', 'Too much has happened in this chat since that turn.');
  if ([...turns, ...restores].some(elsewhere)) throw new ActionError('unsupported', 'This chat has moved to another device since that turn.');
  const steps = [
    ...turns.map((row) => ({ at: row.heardAt, step: turnStep(row) })),
    ...restores.flatMap((row) => (row.result?.step ? [{ at: row.heardAt, step: row.result.step }] : [])),
  ].sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0)).map(({ step }) => step);
  const { report } = from;
  return {
    steps,
    boundary: { nativeSessionId: report.nativeSessionId, nativeTurnId: report.nativeTurnIds[0] ?? null, nativeMessageId: report.turns[0]?.nativeMessageId ?? null },
  };
}

/** What only the home knows is at work in these folders: other chats' Git operations and setup scripts, and moves. */
function homeBlockers(place: Place, paths: readonly string[]): RestoreBlocker[] {
  const blockers: RestoreBlocker[] = [];
  for (const folder of store.foldersOn(place.deviceId, place.isHome)) {
    const what = busyWith(folder.executionId) ?? (folder.settingUp ? 'running its setup script' : movingTo(folder.executionId) ? 'moving to another device' : null);
    if (!what) continue;
    // Real paths are what the pictures have, and only the device itself can work one out.
    const real = place.isHome ? canonicalPath(folder.path) : folder.path;
    if (folder.executionId !== place.executionId && !paths.some((path) => overlaps(path, real))) continue;
    blockers.push({ kind: 'operation', what: folder.label ? `${folder.label}: ${what}` : what });
  }
  return blockers;
}

const everywhere = (steps: readonly RestoreStep[]) => steps.flatMap((step) => step.roots.map((root) => root.path));
/** Only the folders it writes in have to be quiet. */
const writtenIn = (plan: RestorePlan) => plan.roots.filter((root) => root.fileCount > 0).map((root) => root.path);

const requestFor = (place: Place, id: string, steps: RestoreStep[]): RestoreRequest =>
  ({ id, chatSessionId: place.sessionId, steps, linked: editableFoldersOn(q.getChatSession(place.sessionId)?.workspaceId ?? null, place.deviceId) });

const named = (blocker: RestoreBlocker): BlockerView => {
  if (blocker.kind !== 'chat') return blocker;
  const chat = q.getChatSessionWithExecution(blocker.chatSessionId);
  return { ...blocker, chatName: chat?.execution?.label ?? chat?.label ?? null };
};

function previewOf(place: Place, requestId: string, plan: RestorePlan, extra: RestoreBlocker[], conversation: RewindSupport): RestorePreview {
  const { blockers, ...rest } = plan;
  const all = [...extra, ...blockers];
  return {
    requestId, plan: { ...rest, status: extra.length > 0 && plan.status !== 'nothing' ? 'blocked' : plan.status },
    blockers: all.map(named), conversation,
    harness: q.getChatSession(place.sessionId)!.harness as RestorePreview['harness'],
    queued: q.listQueuedMessages(place.sessionId).length,
  };
}

const CANT_REWIND: RewindSupport = { supported: false, reason: 'harness' };

export async function previewRestore(sessionId: string, aim: Aim): Promise<RestorePreview> {
  allow(sessionId, 'editFiles');
  const place = placeOf(sessionId);
  const { steps, boundary } = stepsFor(place, aim);
  const request = requestFor(place, uuidv7(), steps);
  const [plan, conversation] = await Promise.all([
    ask(place, { op: 'plan', request }),
    'undoes' in aim ? CANT_REWIND : ask(place, { op: 'can_rewind', chatSessionId: sessionId, boundary }).catch(() => CANT_REWIND),
  ]);
  return previewOf(place, request.id, plan, homeBlockers(place, writtenIn(plan)), conversation);
}

// ─── Doing it ─────────────────────────────────────────────────

export interface RestoreInput {
  sessionId: string;
  requestId: string;
  aim: Aim;
  /** What the preview showed. Anything else is refused and previewed again. */
  planHash: string;
  acceptPartial: boolean;
  files: boolean;
  conversation: boolean;
}
export type RestoreOutcome =
  /** Each part's own outcome. `files` is null when only the conversation was asked for. */
  | { ok: true; files: RestoreView | null; conversation: ConversationOutcome | null }
  /** Nothing was changed. */
  | { ok: false; refused: 'stale' | 'blocked' | 'nothing' | 'needs_choice'; preview: RestorePreview };

const running = processState('turn-changes.restores', () => new Map<string, Promise<unknown>>());
/** The restore each chat has going, for a message sent meanwhile. */
const restoring = processState('turn-changes.restoring', () => new Map<string, Promise<unknown>>());

/** When a restore this chat has going is over, so its next message can say what happened. Not for ever: the message has its own answer for one that hangs. */
export async function whenRestored(sessionId: string): Promise<void> {
  const current = restoring.get(sessionId);
  if (!current) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([current.catch(() => {}), new Promise((resolve) => { timer = setTimeout(resolve, RESERVATION_WAIT_MS); })]);
  clearTimeout(timer);
}

/** Asked again while the first is still going, after a lost connection above all, is the same restore. */
export function restore(input: RestoreInput): Promise<RestoreOutcome> {
  allow(input.sessionId, 'editFiles');
  const key = `${input.sessionId}/${input.requestId}`;
  const current = running.get(key) as Promise<RestoreOutcome> | undefined;
  if (current) return current;
  const next = restoreOnce(input).finally(() => {
    running.delete(key);
    if (restoring.get(input.sessionId) === next) restoring.delete(input.sessionId);
  });
  running.set(key, next);
  restoring.set(input.sessionId, next);
  return next;
}

async function restoreOnce(input: RestoreInput): Promise<RestoreOutcome> {
  const { sessionId, requestId, aim } = input;
  const place = placeOf(sessionId);
  const earlier = store.getRestore(sessionId, requestId);
  if (input.files && earlier?.result && earlier.result.state !== 'applying') return { ok: true, files: view(sessionId, requestId), conversation: earlier.conversation };
  const { steps, boundary } = stepsFor(place, aim);
  const wantsConversation = input.conversation && 'turnId' in aim;
  if (!input.files) return { ok: true, files: null, conversation: wantsConversation ? await rewindAlone(place, aim.turnId, boundary) : null };

  const request = requestFor(place, requestId, steps);
  let extra = homeBlockers(place, everywhere(steps));
  const refuse = (refused: Extract<RestoreOutcome, { ok: false }>['refused'], plan: RestorePlan): RestoreOutcome =>
    ({ ok: false, refused, preview: previewOf(place, requestId, plan, extra, CANT_REWIND) });
  if (extra.length > 0) {
    const plan = await ask(place, { op: 'plan', request });
    extra = homeBlockers(place, writtenIn(plan));
    if (extra.length > 0) return refuse('blocked', plan);
  }
  // From here no move, Git operation or edit from the app starts on this chat.
  let release: () => void;
  try {
    release = admitChange(place.executionId, 'restoring files');
  } catch (error) {
    if (refusedChange(error)) throw new ActionError('conflict', (error as Error).message);
    throw error;
  }
  try {
    // Written first: whatever happens next, the home knows to ask how it went.
    store.createRestore({
      id: requestId, sessionId, deviceId: place.deviceId, executionId: place.executionId, generation: place.generation, heardAt: new Date().toISOString(),
      turnId: 'turnId' in aim ? aim.turnId : null, undoes: 'undoes' in aim ? aim.undoes : null, memberId: executionRequestKey()?.memberId ?? null,
    });
    publishTurnChanges(sessionId);
    let answer: SnapshotAnswers['apply'];
    try {
      answer = await apply(place, { op: 'apply', request, planHash: input.planHash, acceptPartial: input.acceptPartial });
    } catch (error) {
      // Refused, or failed before the first write, leaves nothing to keep. No
      // answer leaves the row, and the device is asked again later.
      if (!(error instanceof UnconfirmedError)) await settleUnknown(sessionId, requestId, place);
      throw error;
    }
    if (!answer.ok) {
      store.forgetRestore(requestId);
      publishTurnChanges(sessionId);
      return refuse(answer.refused, answer.plan);
    }
    finish(sessionId, requestId, answer.result);
    const restored = answer.result.state === 'done';
    // Only on files that did go back. Otherwise the conversation would be
    // about files that aren't there.
    const conversation = wantsConversation && restored ? await rewind(place, boundary) : null;
    if (conversation) {
      store.updateRestore(requestId, { conversation });
      publishTurnChanges(sessionId);
    }
    return { ok: true, files: view(sessionId, requestId), conversation };
  } finally {
    release();
  }
}

/** How often a restore on another device is asked how it's going. Shorter in tests. */
export const _watch = processState('turn-changes.watch', () => ({ everyMs: 10_000 }));

/**
 * Do it, where the folder is. A connected device's answer can be lost on the
 * way, when its Ri restarts above all, and waiting for one that never comes
 * would hold the chat. So it's also asked how it's going.
 */
async function apply(place: Place, op: Extract<SnapshotOp, { op: 'apply' }>): Promise<SnapshotAnswers['apply']> {
  const answer = ask(place, op, APPLY_MS);
  if (place.isHome) return answer;
  let over = false;
  const lost = (async () => {
    for (;;) {
      await new Promise((resolve) => setTimeout(resolve, _watch.everyMs).unref?.());
      if (over) return answer;
      // Null is a device that isn't doing it and never began.
      const result = await ask(place, { op: 'status', id: op.request.id }).catch(() => undefined);
      if (result === null) throw new ActionError('conflict', 'Nothing was restored. Look again and try once more.');
      if (result && result.state !== 'applying') return { ok: true as const, result };
    }
  })();
  lost.catch(() => {});
  answer.catch(() => {});
  return Promise.race([answer, lost]).finally(() => { over = true; });
}

function view(sessionId: string, id: string): RestoreView | null {
  const row = store.getRestore(sessionId, id);
  return row ? restoreView(row, new Set()) : null;
}

/** Keep how it went, and put it in the chat. */
function finish(sessionId: string, id: string, result: RestoreResult): void {
  store.updateRestore(id, { result });
  if (result.state !== 'applying') q.insertChatEvent({ id, sessionId, role: 'system', source: 'system', content: FILES_RESTORED_EVENT, raw: { restoreId: id } });
  publishTurnChanges(sessionId);
}

/** After an error, whether anything happened after all. */
async function settleUnknown(sessionId: string, id: string, place: Place): Promise<void> {
  try {
    const result = await ask(place, { op: 'status', id });
    if (result) finish(sessionId, id, result);
    else {
      store.forgetRestore(id);
      publishTurnChanges(sessionId);
    }
  } catch {
    // Still unknown. The row stays, and the next look asks again.
  }
}

/** A restore whose end the home missed: its own restart, or a device that went away. */
function reconcile(sessionId: string, row: RestoreOperationRecord): void {
  const key = `${sessionId}/${row.id}`;
  if (running.has(key)) return;
  running.set(key, lookAgain(sessionId, row).finally(() => running.delete(key)));
}

async function lookAgain(sessionId: string, row: RestoreOperationRecord): Promise<void> {
  try {
    const before = JSON.stringify(row.result);
    const result = await ask(recordedAt(sessionId, row), { op: 'status', id: row.id });
    if (!result) {
      store.forgetRestore(row.id);
      publishTurnChanges(sessionId);
    } else if (JSON.stringify(result) !== before) finish(sessionId, row.id, result);
  } catch {
    // Its device isn't here. The next look asks again.
  }
}

/** A person's answer when a restore couldn't finish or undo itself. */
export async function settleRestore(sessionId: string, id: string, choice: 'put_back' | 'keep'): Promise<RestoreView> {
  allow(sessionId, 'editFiles');
  const row = store.getRestore(sessionId, id);
  if (!row) throw new ActionError('not_found', 'That restore is gone.');
  const result = await ask(recordedAt(sessionId, row), { op: 'settle', id, choice }, APPLY_MS);
  if (!result) throw new ActionError('not_found', 'Its device no longer has a record of that restore.');
  finish(sessionId, id, result);
  if (choice === 'put_back' && result.state === 'needs_attention') throw new ActionError('conflict', "Some files still can't go back. Close whatever is using them and try again.");
  return view(sessionId, id)!;
}

// ─── The conversation ─────────────────────────────────────────

async function rewind(place: Place, boundary: NativeBoundary): Promise<ConversationOutcome> {
  try {
    const outcome = await ask(place, { op: 'rewind', chatSessionId: place.sessionId, boundary });
    if (outcome.status === 'rewound' && q.getChatSession(place.sessionId)?.externalSessionId !== outcome.nativeSessionId) {
      q.updateChatSession(place.sessionId, { externalSessionId: outcome.nativeSessionId });
    }
    return outcome;
  } catch (error) {
    return { status: 'failed', uncertain: error instanceof UnconfirmedError, message: error instanceof Error ? error.message : 'It failed.' };
  }
}

/** Only the conversation. Kept like a restore that had no files, so the chat shows where the harness's memory ends. */
async function rewindAlone(place: Place, turnId: string, boundary: NativeBoundary): Promise<ConversationOutcome> {
  const conversation = await rewind(place, boundary);
  if (conversation.status !== 'rewound') return conversation;
  const { sessionId, deviceId, executionId, generation } = place;
  const id = uuidv7();
  store.createRestore({ id, sessionId, deviceId, executionId, generation, heardAt: new Date().toISOString(), turnId, undoes: null, memberId: executionRequestKey()?.memberId ?? null });
  store.updateRestore(id, { conversation });
  finish(sessionId, id, { state: 'done', problem: null, fileCount: 0, files: [], step: null });
  return conversation;
}

const MAX_NAMED = 20;

/**
 * What the harness is told with the next message, since its conversation
 * still describes files as they were. `told` records that it was.
 */
export function restoreNote(sessionId: string): { text: string; told: () => void } | null {
  const rows = store.untoldRestores(sessionId);
  if (rows.length === 0) return null;
  const count = rows.reduce((n, row) => n + (row.result?.fileCount ?? 0), 0);
  const labels = [...new Set(rows.flatMap((row) => row.result?.step?.roots.map((root) => root.path) ?? []))].slice(0, MAX_NAMED);
  return {
    text: `<ri_note>Before this message, the person used Ri to put ${count === 1 ? '1 file' : `${count} files`} back to how ${count === 1 ? 'it was' : 'they were'} at an earlier point in this chat, in: ${labels.join(', ')}. Changes described earlier in this conversation may not be in the files any more. Commits, branches and staged content were left alone. Read files again before relying on what you remember of them.</ri_note>`,
    told: () => {
      const toldAt = new Date().toISOString();
      for (const row of rows) store.updateRestore(row.id, { toldAt });
    },
  };
}

