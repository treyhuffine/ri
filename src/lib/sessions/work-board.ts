import type { RailSession } from '@/lib/api/sessions';
import { classifySession, type BucketId } from './classification';
import { activityDestination, type ActivityBuckets, type ActivityItem } from './activity-buckets';
import type { ChatTurnStatus, TurnStatusEffort } from './turn-status';

/**
 * Home's Board (docs/home-tabs.md): the same chats as the top bar's lists, in
 * columns by what they want from you rather than by whether you've read them.
 *
 *   Needs you   a question it's stopped on, or an ask it ended its turn with
 *   Finished    a new reply that asks nothing
 *   Working     a turn running
 *   Quiet       nothing new and nothing asked. Never drawn
 *
 * An ask stays in Needs you whether or not you've looked at it, and leaves
 * when it's answered or settled. Read and unread stay what they are everywhere
 * else: only this board's columns read the ask.
 */
export const WORK_COLUMNS = ['needsYou', 'finished', 'working', 'quiet'] as const;
export type WorkColumnId = (typeof WORK_COLUMNS)[number];
/** The columns drawn. A quiet chat wants nothing, and is in the rail. */
export const BOARD_COLUMNS = ['needsYou', 'finished', 'working'] as const satisfies readonly WorkColumnId[];
export type BoardColumnId = (typeof BOARD_COLUMNS)[number];

const COLUMN_OF_BUCKET: Record<BucketId, WorkColumnId> = {
  needsApproval: 'needsYou', unread: 'finished', working: 'working', waiting: 'quiet',
};

export interface WorkItem {
  /** The chat, whichever of its tabs is newest: a queue holds its place through a new turn. */
  key: string;
  row: ActivityItem;
  /** The tab a reply goes to and a click opens: the one that asks, else the one behind its list. */
  chatId: string;
  turnStatus: ChatTurnStatus | null;
  /** Stopped on a question or a permission, right now. */
  pending: boolean;
}

export type WorkColumns = Record<WorkColumnId, WorkItem[]>;

/**
 * The tab of a chat that ended its turn asking for something, its list's own
 * tab first. A tab still in its turn writes its line just before its answer,
 * so it doesn't ask yet.
 */
function askingTab(session: RailSession, openTabId: string, bucket: BucketId) {
  const tabs = [session, ...(session.otherTabs ?? [])];
  const lead = bucket === 'working' ? [] : tabs.filter((tab) => tab.id === openTabId);
  return [...lead, ...tabs.filter((tab) => tab.id !== openTabId)]
    // A tab no list would show (its answer went back, a finished scheduled run) asks nothing of you here either.
    .find((tab) => tab.turnStatus?.needsYou && classifySession(tab, new Set(), new Set()) !== null);
}

function workItem(row: ActivityItem, bucket: BucketId): { column: WorkColumnId; item: WorkItem } {
  const pending = bucket === 'needsApproval';
  if (row.kind === 'agent') {
    return { column: COLUMN_OF_BUCKET[bucket], item: { key: row.id, row, chatId: row.id, turnStatus: null, pending } };
  }
  const key = row.session.executionId ?? row.session.id;
  const chatId = activityDestination(row).id;
  const asking = pending ? undefined : askingTab(row.session, chatId, bucket);
  if (asking) return { column: 'needsYou', item: { key, row, chatId: asking.id, turnStatus: asking.turnStatus, pending } };
  return { column: COLUMN_OF_BUCKET[bucket], item: { key, row, chatId, turnStatus: row.turnStatus, pending } };
}

export type AskSize = 'blocked' | TurnStatusEffort | 'unsized';

/**
 * Needs you's order, by how much of you each one takes. What an agent is
 * stopped on comes first, then the quick ones: a few of those set the most
 * agents going again for the least of your time. Newest first within each.
 */
const ASK_ORDER: readonly AskSize[] = ['blocked', 'quick', 'minutes', 'block', 'unsized'];

export function askSize(item: Pick<WorkItem, 'pending' | 'turnStatus'>): AskSize {
  return item.pending ? 'blocked' : item.turnStatus?.effort ?? 'unsized';
}

function byAskSize(items: readonly WorkItem[]): WorkItem[] {
  const at = (item: WorkItem) => item.turnStatus?.at ?? '';
  return ASK_ORDER.flatMap((size) => {
    const asks = items.filter((item) => askSize(item) === size);
    return size === 'blocked' ? asks : asks.sort((a, b) => at(b).localeCompare(at(a)));
  });
}

/** Buckets come newest first, and each column keeps that, apart from Needs you's sizes. */
export function workColumns(buckets: ActivityBuckets): WorkColumns {
  const columns: WorkColumns = { needsYou: [], finished: [], working: [], quiet: [] };
  for (const bucket of Object.keys(buckets) as BucketId[]) {
    for (const row of buckets[bucket]) {
      const { column, item } = workItem(row, bucket);
      columns[column].push(item);
    }
  }
  // Asks come from several lists, so they're put in one order here.
  columns.needsYou = byAskSize(columns.needsYou);
  return columns;
}

// ─── Going through a column ───────────────────────────────────

/**
 * The run through a column that opening a card starts. Its order is kept from
 * the moment it opens: reading a finished chat takes it out of Finished, and a
 * list that reshuffled under you would skip some and repeat others.
 */
export interface BoardRun {
  column: WorkColumnId;
  /** Chats in order, as they were when the first one opened. */
  keys: readonly string[];
  current: string | null;
  /** Opened since the run started. */
  seen: readonly string[];
  /** Answered, settled or archived since the run started. */
  done: readonly string[];
}

export function startRun(columns: WorkColumns, column: WorkColumnId, key: string): BoardRun {
  return { column, keys: columns[column].map((item) => item.key), current: key, seen: [key], done: [] };
}

export function visitRun(run: BoardRun, key: string): BoardRun {
  return { ...run, current: key, seen: run.seen.includes(key) ? run.seen : [...run.seen, key], done: run.done.filter((id) => id !== key) };
}

export function finishInRun(run: BoardRun, key: string): BoardRun {
  return run.done.includes(key) ? run : { ...run, done: [...run.done, key] };
}

/**
 * The columns as drawn while a chat is open. Opening a finished chat reads it,
 * which takes it out of Finished, but the card you clicked stays where it was
 * until you go on or put the chat away.
 */
export function holdOpenCard(columns: WorkColumns, run: BoardRun | null, everything: WorkColumns = columns): WorkColumns {
  if (run?.column !== 'finished' || !run.current) return columns;
  const { current, keys } = run;
  const item = everything.quiet.find(({ key }) => key === current);
  if (!item) return columns;
  const before = keys.slice(0, Math.max(keys.indexOf(current), 0));
  const at = columns.finished.findLastIndex(({ key }) => before.includes(key)) + 1;
  return {
    ...columns,
    finished: [...columns.finished.slice(0, at), item, ...columns.finished.slice(at)],
    quiet: columns.quiet.filter(({ key }) => key !== current),
  };
}

export interface RunPlace {
  /** 1-based, and 0 when the chat on screen isn't one of the run's. */
  position: number;
  total: number;
  previous: string | null;
  next: string | null;
  /** Where to go once the current one is done: the next still to do, else one passed over earlier. Null at the end. */
  afterDone: string | null;
}

/** `everything` is every open chat, when `columns` leaves some out for age: one that ages out of view keeps its place. */
export function runPlace(run: BoardRun, columns: WorkColumns, everything: WorkColumns = columns): RunPlace {
  const open = new Set(WORK_COLUMNS.flatMap((column) => everything[column].map((item) => item.key)));
  // Anything that arrived in the column since goes at the end, so the run never ends with work waiting.
  const arrived = columns[run.column].map((item) => item.key).filter((key) => !run.keys.includes(key));
  const order = [...run.keys, ...arrived];
  const at = run.current ? order.indexOf(run.current) : -1;
  const here = (key: string) => open.has(key);
  const before = order.slice(0, Math.max(at, 0)).filter(here);
  const after = order.slice(at + 1).filter(here);
  const isCurrentHere = at >= 0;
  // One answered on its card, in another window or on a phone has left the column, and isn't brought up again.
  const waiting = new Set(everything[run.column].map((item) => item.key));
  const toDo = (key: string) => waiting.has(key) && !run.done.includes(key);
  return {
    position: isCurrentHere ? before.length + 1 : 0,
    total: before.length + after.length + (isCurrentHere ? 1 : 0),
    previous: before.at(-1) ?? null,
    next: after[0] ?? null,
    afterDone: after.find(toDo) ?? before.find((key) => toDo(key) && !run.seen.includes(key)) ?? null,
  };
}
