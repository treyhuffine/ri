/**
 * Turn windows: the stretches of time a chat's harness is working, with a
 * picture of its folders on each side (docs/turn-changes-and-restore.md,
 * "The five identities" and "Capture").
 *
 * The runner calls in here on the device that runs the chat. Nothing here may
 * stop a chat from working: a picture that can't be taken is recorded as
 * such, with the reason. The one thing that does hold a message back is a
 * restore writing to the same folders.
 */

import fs from 'node:fs';
import path from 'node:path';
import { uuidv7 } from 'uuidv7';
import { processState } from '@/lib/process-state';
import { runnerState } from '@/lib/runner/live-state';
import { runnerSink } from '@/lib/runner/sink';
import { problemOf, SnapshotError } from './errors';
import { reservationOver, whenNotReserved } from './reservations';
import { deleteRefs, dropWindow } from './retention';
import { canonicalPath, overlaps, resolveUnits, type DeclaredRoot, type SnapshotUnit } from './roots';
import { captureUnit, keepAlso, snapshotsDir, storeDir, summarizeChange } from './store';
import { turnWindowSchema, type SnapshotProblem, type SnapshotState, type TurnWindowReport } from './types';

/** The folders a live session may change, and what runs in them. */
export interface SessionFolders {
  harness: string;
  roots: DeclaredRoot[];
}
export interface WindowTurn {
  turnId: string;
  sourceEventId: string | null;
  runId: string | null;
}

interface Window {
  chatSessionId: string;
  report: TurnWindowReport;
  units: SnapshotUnit[];
  /** Canonical, known from the first moment, so an overlap is seen before any picture is taken. */
  paths: string[];
  /** Messages handed over, or about to be, whose turn hasn't ended. */
  outstanding: Set<string>;
  /** The harness says it has a turn open. */
  streaming: boolean;
  /** A message reached the harness, or it started by itself. Until then there's nothing to report. */
  began: boolean;
  baseline: Promise<void>;
}

/** A turn that has ended, until what it changed is known. */
interface Closing {
  report: TurnWindowReport;
  /** Its last pictures are taken or given up on, so the next turn can start. Only comparing is left. */
  pictured: Promise<void>;
  isPictured: boolean;
  /** Stop waiting for them. One that comes later shows the wrong moment, and isn't kept. */
  giveUp: () => void;
  done: Promise<void>;
}

const state = processState('turn-snapshots.windows', () => ({
  open: new Map<string, Window>(),
  closing: new Map<string, Closing>(),
  /** Where each chat that has sent anything here works, canonical. */
  folders: new Map<string, string[]>(),
  budgets: { baselineMs: 10_000, endMs: 120_000 },
}));

/** How long a message waits for the pictures before it. Longer, and the turn goes without one. */
export const BASELINE_BUDGET_MS = 10_000;

export function turnSnapshotsEnabled(): boolean {
  return process.env.RI_TURN_SNAPSHOTS !== '0';
}

// ─── Reporting ────────────────────────────────────────────────

const openDir = () => path.join(/* turbopackIgnore: true */ snapshotsDir(), 'open');
const openFile = ({ chatSessionId, report: { id } }: Window) => path.join(/* turbopackIgnore: true */ openDir(), `${encodeURIComponent(chatSessionId)}.${id}.json`);

function report(window: Window): void {
  window.report.revision++;
  const copy = structuredClone(window.report);
  try {
    // First, so a crash right after the home hears of a window still has
    // something here to close it from.
    if (copy.state === 'closed') fs.rmSync(/* turbopackIgnore: true */ openFile(window), { force: true });
    else {
      fs.mkdirSync(/* turbopackIgnore: true */ openDir(), { recursive: true, mode: 0o700 });
      fs.writeFileSync(/* turbopackIgnore: true */ openFile(window), JSON.stringify({ chatSessionId: window.chatSessionId, window: copy }), { mode: 0o600 });
    }
  } catch (error) {
    console.warn(`[turn-snapshots] couldn't note the turn of ${window.chatSessionId}:`, error);
  }
  try {
    runnerSink().signal(window.chatSessionId, { type: 'turn_window', window: copy });
  } catch (error) {
    console.warn(`[turn-snapshots] couldn't report the turn of ${window.chatSessionId}:`, error);
  }
}

/** Close the windows a previous run of this process left open. Their end was never seen, and isn't made up. */
export function recoverWindows(): number {
  let names: string[];
  try {
    names = fs.readdirSync(/* turbopackIgnore: true */ openDir());
  } catch {
    return 0;
  }
  let closed = 0;
  for (const name of names) {
    const file = path.join(/* turbopackIgnore: true */ openDir(), name);
    try {
      const saved = JSON.parse(fs.readFileSync(/* turbopackIgnore: true */ file, 'utf8')) as { chatSessionId: string; window: unknown };
      if (state.open.has(saved.chatSessionId) || state.closing.has(saved.chatSessionId)) continue;
      const window = turnWindowSchema.parse(saved.window);
      runnerSink().signal(saved.chatSessionId, {
        type: 'turn_window',
        window: {
          ...window,
          revision: window.revision + 1,
          state: 'closed',
          end: window.end ?? 'interrupted',
          endedAt: window.endedAt ?? new Date().toISOString(),
          roots: window.roots.map((root) => ({ ...root, after: root.after ?? { status: 'unavailable', reason: 'interrupted' } })),
        },
      });
      closed++;
    } catch (error) {
      console.warn(`[turn-snapshots] couldn't close an interrupted turn from ${name}:`, error);
    }
    fs.rmSync(/* turbopackIgnore: true */ file, { force: true });
  }
  return closed;
}

// ─── Opening ──────────────────────────────────────────────────

/** What `work` answers, or null once `ms` have passed. It goes on either way. */
function within<T>(work: Promise<T>, ms: number): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), Math.max(0, ms)); });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}

function start(chatSessionId: string, folders: SessionFolders, openedBy: TurnWindowReport['openedBy'], deadline = Date.now() + state.budgets.baselineMs): Window {
  const window: Window = {
    chatSessionId,
    report: {
      v: 1, id: uuidv7(), revision: 0, state: 'open', openedBy, harness: folders.harness,
      nativeSessionId: runnerState.sessionInfo.get(chatSessionId)?.nativeSessionId ?? null,
      turns: [], nativeTurnIds: [], startedAt: new Date().toISOString(), endedAt: null, end: null,
      backgroundTasks: 0, sharedWith: [], roots: [],
    },
    units: [],
    paths: folders.roots.map((root) => canonicalPath(root.path)),
    outstanding: new Set(),
    streaming: false,
    began: false,
    baseline: Promise.resolve(),
  };
  for (const other of state.open.values()) {
    if (!other.paths.some((a) => window.paths.some((b) => overlaps(a, b)))) continue;
    share(window, other.chatSessionId);
    share(other, chatSessionId);
  }
  state.open.set(chatSessionId, window);
  window.baseline = takeBaseline(window, folders, openedBy === 'message' ? 'before_turn' : 'after_start', deadline).catch((error) => {
    console.warn(`[turn-snapshots] no picture before the turn of ${chatSessionId}:`, error);
  });
  return window;
}

function share(window: Window, chatSessionId: string): void {
  const shared = window.report.sharedWith;
  if (shared.length < 20 && !shared.includes(chatSessionId)) shared.push(chatSessionId);
}

/** A picture, or why there isn't one. Past the budget the work goes on by itself, so the next picture is quick. */
async function take(unit: SnapshotUnit, windowId: string, when: 'before_turn' | 'after_start' | 'after_turn', budgetMs: number, givenUp?: Promise<never>): Promise<SnapshotState> {
  const ref = `refs/ri/turns/${windowId}/${unit.unit}/${when === 'after_turn' ? 'after' : 'before'}`;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const picture = captureUnit(unit, { ref, when, signal: AbortSignal.timeout(Math.max(budgetMs, state.budgets.endMs)) });
  const late = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new SnapshotError('timed_out')), budgetMs); });
  try {
    return await Promise.race([picture, late, ...(givenUp ? [givenUp] : [])]);
  } catch (error) {
    // One that finishes after its moment has passed shows the wrong moment.
    void picture.then(() => deleteRefs(unit.store, [ref]), () => {}).catch(() => {});
    const reason = problemOf(error);
    if (reason === 'git_failed') console.warn(`[turn-snapshots] couldn't picture a folder: ${error instanceof Error ? error.message : String(error)}`);
    return { status: 'unavailable', reason };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * A turn the harness starts as the last one ends, like the next one of a Codex
 * goal, goes on from that one's closing picture. Then nothing it does first
 * falls between the two, where a restore would take it for somebody else's.
 */
async function goOn(last: Closing | undefined, unit: SnapshotUnit, windowId: string, budgetMs: number): Promise<SnapshotState | null> {
  if (!last) return null;
  await within(last.pictured, budgetMs);
  const after = last.report.roots.find((root) => root.unit === unit.unit)?.after;
  if (after?.status !== 'taken') return null;
  await keepAlso(unit.store, after.id, `refs/ri/turns/${windowId}/${unit.unit}/before`);
  return { ...after, when: 'after_start' };
}

async function takeBaseline(window: Window, folders: SessionFolders, when: 'before_turn' | 'after_start', deadline: number): Promise<void> {
  const last = when === 'after_start' ? state.closing.get(window.chatSessionId) : undefined;
  const left = () => Math.max(1, deadline - Date.now());
  // A drive that has stopped answering holds up even asking what a folder is.
  const none = (reason: SnapshotProblem) => ({ units: [], refused: folders.roots.map((root) => ({ ...root, reason })) });
  const found = await within(resolveUnits(folders.roots).catch((error) => none(problemOf(error))), deadline - Date.now());
  const { units, refused } = found ?? none('timed_out');
  window.units = units;
  const taken = await Promise.all(units.map(async (unit) => await goOn(last, unit, window.report.id, left()).catch(() => null) ?? take(unit, window.report.id, when, left())));
  const place = (label: string | null, folder: string) => ({ label: label?.slice(0, 200) ?? null, path: folder });
  window.report.roots = [
    ...units.map((unit, i) => ({ ...place(unit.label, unit.path), unit: unit.unit, store: unit.store, kind: unit.kind, before: taken[i]!, after: null, changes: null })),
    ...refused.map((root) => ({
      ...place(root.label, root.path), unit: '0'.repeat(16), store: '0'.repeat(16), kind: 'folder' as const,
      before: { status: 'unavailable' as const, reason: root.reason }, after: null, changes: null,
    })),
  ].slice(0, 32);
}

/**
 * Before a message is handed to the harness: wait for a restore in its
 * folders, then make sure there's a picture from before the harness could act
 * on it. Rejects only for a restore (`FolderReservedError`).
 */
export async function beforeTurn(chatSessionId: string, turn: WindowTurn, folders: SessionFolders | null | undefined): Promise<void> {
  if (!folders || folders.roots.length === 0) return;
  const paths = folders.roots.map((root) => canonicalPath(root.path));
  state.folders.set(chatSessionId, paths);
  const { baselineMs } = state.budgets;
  let waited = 0;
  for (;;) {
    const closing = state.closing.get(chatSessionId);
    if (closing && !closing.isPictured) {
      // The last turn's closing picture comes first, or this turn's work is
      // in it. If it takes too long, that turn goes without one.
      const from = Date.now();
      await within(closing.pictured, baselineMs - waited);
      waited += Date.now() - from;
      if (!closing.isPictured) closing.giveUp();
    } else if (state.open.has(chatSessionId) || !reservationOver(paths)) break; // Joining a turn under way: nobody can be restoring beneath it.
    else await whenNotReserved(paths);
  }
  // Nothing awaits between that check and the window opening.
  if (!turnSnapshotsEnabled()) return;
  const window = state.open.get(chatSessionId) ?? start(chatSessionId, folders, 'message', Date.now() + Math.max(baselineMs - waited, baselineMs / 5));
  window.outstanding.add(turn.turnId);
  if (window.report.turns.length < 200) window.report.turns.push({ ...turn, nativeMessageId: null, outcome: null });
  await window.baseline;
}

/** The harness has the message. */
export function turnAccepted(chatSessionId: string, turnId: string, nativeMessageId: string | null): void {
  const window = state.open.get(chatSessionId);
  const turn = window?.report.turns.find((each) => each.turnId === turnId);
  if (!window || !turn) return;
  turn.nativeMessageId = nativeMessageId?.slice(0, 200) ?? null;
  window.began = true;
  report(window);
  closeIfOver(window);
}

/** The message never reached the harness. */
export function turnNotSent(chatSessionId: string, turnId: string): void {
  const window = state.open.get(chatSessionId);
  if (!window?.outstanding.delete(turnId)) return;
  window.report.turns = window.report.turns.filter((turn) => turn.turnId !== turnId);
  if (window.began) closeIfOver(window);
  else if (window.outstanding.size === 0 && !window.streaming) {
    state.open.delete(chatSessionId);
    void window.baseline.then(async () => {
      for (const unit of window.units) await dropWindow(unit.store, unit.unit, window.report.id);
    }).catch(() => {});
  }
}

/** A message's turn ended. Called before the home hears of it, so the window's end is dated by the turn. */
export function turnEnded(chatSessionId: string, turnId: string, outcome: 'completed' | 'stopped' | 'failed'): void {
  const window = state.open.get(chatSessionId);
  if (!window?.outstanding.delete(turnId)) return;
  const turn = window.report.turns.find((each) => each.turnId === turnId);
  if (turn) turn.outcome = outcome;
  closeIfOver(window);
}

/** The harness says a turn began. One nobody sent opens a window of its own, with a picture from just after. */
export function streamTurnStarted(chatSessionId: string, nativeTurnId: string | null, byItself: boolean, folders: SessionFolders | null | undefined): void {
  let window = state.open.get(chatSessionId);
  if (!window) {
    if (!byItself || !folders || folders.roots.length === 0 || !turnSnapshotsEnabled()) return;
    window = start(chatSessionId, folders, 'harness');
    window.began = true;
    window.streaming = true;
    const opened = window;
    void window.baseline.then(() => { if (opened.report.state === 'open') report(opened); });
  }
  window.streaming = true;
  if (nativeTurnId && window.report.nativeTurnIds.length < 200) window.report.nativeTurnIds.push(nativeTurnId.slice(0, 200));
}

export function streamTurnEnded(chatSessionId: string): void {
  const window = state.open.get(chatSessionId);
  if (!window?.streaming) return;
  window.streaming = false;
  closeIfOver(window);
}

/** The harness process is confirmed gone. Whatever was running ended with it. */
export function harnessClosed(chatSessionId: string): void {
  const window = state.open.get(chatSessionId);
  if (window?.began) close(window, 'closed');
}

// ─── Closing ──────────────────────────────────────────────────

function closeIfOver(window: Window): void {
  if (!window.began || window.streaming || window.outstanding.size > 0) return;
  const outcomes = window.report.turns.map((turn) => turn.outcome);
  const last = outcomes.at(-1);
  close(window, last === 'failed' ? 'failed' : last === 'stopped' ? 'stopped' : 'finished');
}

function close(window: Window, end: NonNullable<TurnWindowReport['end']>): void {
  const { chatSessionId } = window;
  if (state.open.get(chatSessionId) !== window) return;
  state.open.delete(chatSessionId);
  window.report.state = 'closing';
  window.report.end = end;
  window.report.endedAt = new Date().toISOString();
  window.report.backgroundTasks = runnerState.backgroundTasks.get(chatSessionId)?.size ?? 0;
  report(window);
  // One before it may still be comparing. Its answer comes first.
  const earlier = state.closing.get(chatSessionId)?.done;
  let refuse!: (reason: SnapshotError) => void;
  const givenUp = new Promise<never>((_, reject) => { refuse = reject; });
  givenUp.catch(() => {});
  const failed = (error: unknown) => console.warn(`[turn-snapshots] couldn't finish the turn of ${chatSessionId}:`, error);
  const pictured = takeEnd(window, givenUp).catch(failed).then(() => { closing.isPictured = true; });
  const done = pictured.then(() => compare(window)).catch(failed).then(() => earlier).then(() => {
    window.report.state = 'closed';
    report(window);
    if (state.closing.get(chatSessionId) === closing) state.closing.delete(chatSessionId);
  });
  const closing: Closing = {
    report: window.report, pictured, done, isPictured: false,
    giveUp: () => {
      closing.isPictured = true;
      refuse(new SnapshotError('timed_out'));
    },
  };
  state.closing.set(chatSessionId, closing);
}

async function takeEnd(window: Window, givenUp: Promise<never>): Promise<void> {
  await window.baseline;
  await Promise.all(window.units.map(async (unit) => {
    const root = window.report.roots.find((each) => each.unit === unit.unit);
    if (root?.before.status === 'taken') root.after = await take(unit, window.report.id, 'after_turn', state.budgets.endMs, givenUp);
  }));
}

async function compare(window: Window): Promise<void> {
  await Promise.all(window.report.roots.map(async (root) => {
    root.after ??= { status: 'unavailable', reason: root.before.status === 'taken' ? 'git_failed' : 'no_start' };
    if (root.before.status !== 'taken' || root.after.status !== 'taken') return;
    try {
      root.changes = await summarizeChange(root.store, root.before.id, root.after.id);
    } catch (error) {
      console.warn('[turn-snapshots] couldn\'t compare a turn\'s pictures:', error);
    }
  }));
}

// ─── Asking ───────────────────────────────────────────────────

/** Chats that have worked in any of these folders since this process started. */
export function chatsOver(paths: readonly string[]): string[] {
  return [...state.folders].filter(([, theirs]) => theirs.some((a) => paths.some((b) => overlaps(a, b)))).map(([chat]) => chat);
}

/** Whether a turn is under way, its closing picture included. */
export function hasOpenWindow(chatSessionId: string): boolean {
  return state.open.has(chatSessionId) || state.closing.has(chatSessionId);
}

/** When this chat's last turn has its closing picture. */
export async function whenSettled(chatSessionId: string): Promise<void> {
  for (let closing; (closing = state.closing.get(chatSessionId)); ) await closing.done;
}

/**
 * Start a new store's first picture while the harness starts, since that is
 * the slow one. The turn's own picture is still taken after, and is then quick.
 */
export function warmUp(folders: SessionFolders | null | undefined): void {
  if (!folders || !turnSnapshotsEnabled()) return;
  void (async () => {
    for (const unit of (await resolveUnits(folders.roots)).units) {
      if (fs.existsSync(/* turbopackIgnore: true */ path.join(/* turbopackIgnore: true */ storeDir(unit.store), 'ri-index', unit.unit))) continue;
      const ref = `refs/ri/turns/warm/${unit.unit}/warm`;
      await captureUnit(unit, { ref, when: 'before_turn', signal: AbortSignal.timeout(state.budgets.endMs) });
      await deleteRefs(unit.store, [ref]);
    }
  })().catch(() => {});
}

/** For tests. */
export const _budgets = (budgets: Partial<typeof state.budgets>) => { Object.assign(state.budgets, budgets); };
/** For tests. */
export function _resetWindows(budgets: Partial<typeof state.budgets> = {}): void {
  state.open.clear();
  state.closing.clear();
  state.folders.clear();
  state.budgets = { baselineMs: BASELINE_BUDGET_MS, endMs: 120_000, ...budgets };
}
