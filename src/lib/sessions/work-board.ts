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

/** What one of an item's tabs said when it stopped. The card shows the tab that asks, and another can be the one that's open. */
export function lineOf({ row }: WorkItem, chatId: string): string | null {
  if (row.kind === 'agent') return null;
  return [row.session, ...(row.session.otherTabs ?? [])].find((tab) => tab.id === chatId)?.turnStatus?.line ?? null;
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

/**
 * The columns the board starts with: chats gone quiet for longer than the
 * Inactive chats setting fold away, apart from the ones that asked for
 * something. An ask you haven't dealt with is still yours, however old, so it
 * stays on the board and in its count.
 */
export function boardColumns(recent: ActivityBuckets, all: ActivityBuckets): WorkColumns {
  return { ...workColumns(recent), needsYou: workColumns(all).needsYou };
}

// ─── One agent ────────────────────────────────────────────────

/** The agent an item is one of the chats of. */
export function agentOf({ row }: WorkItem): string | null {
  return row.kind === 'agent' ? row.item.workspace.id : row.session.workspaceId;
}

/** The columns with one agent's chats in them, or everyone's. */
export function ofAgent(columns: WorkColumns, agentId: string | null): WorkColumns {
  if (!agentId) return columns;
  return Object.fromEntries(WORK_COLUMNS.map((id) => [id, columns[id].filter((item) => agentOf(item) === agentId)])) as WorkColumns;
}

/** The agents with something on the board and how many of their chats wait on you, the most first. */
export function agentsOnBoard(columns: WorkColumns): { id: string; needsYou: number }[] {
  const found = new Map<string, number>();
  for (const column of BOARD_COLUMNS) {
    for (const item of columns[column]) {
      const id = agentOf(item);
      if (id) found.set(id, (found.get(id) ?? 0) + (column === 'needsYou' ? 1 : 0));
    }
  }
  return [...found].map(([id, needsYou]) => ({ id, needsYou })).sort((a, b) => b.needsYou - a.needsYou);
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

/** An item back in a column it has left, and in no other, after the nearest of the ones that were before it. */
function putBack(columns: WorkColumns, column: WorkColumnId, item: WorkItem, order: readonly string[]): WorkColumns {
  const before = order.slice(0, Math.max(order.indexOf(item.key), 0));
  const others = Object.fromEntries(WORK_COLUMNS.map((id) => [id, columns[id].filter(({ key }) => key !== item.key)])) as WorkColumns;
  const at = others[column].findLastIndex(({ key }) => before.includes(key)) + 1;
  return { ...others, [column]: others[column].toSpliced(at, 0, item) };
}

/**
 * The columns as drawn while a chat is open. Opening a finished chat reads it,
 * which takes it out of Finished (and an agent's main chat out of every list),
 * but the card you clicked stays where it was until you go on or put the chat
 * away. `opened` is that card, as it last was.
 */
export function holdOpenCard(columns: WorkColumns, run: BoardRun | null, opened: WorkItem | null): WorkColumns {
  if (run?.column !== 'finished' || !opened || opened.key !== run.current) return columns;
  const drawn = BOARD_COLUMNS.some((id) => columns[id].some(({ key }) => key === opened.key));
  return drawn ? columns : putBack(columns, 'finished', opened, run.keys);
}

/** A card as it was when its chat was answered. */
export interface AnsweredCard {
  column: WorkColumnId;
  item: WorkItem;
  /** Its column's order then, for its place in it. */
  order: readonly string[];
}

/** The card a chat has in a drawn column, kept for `holdAnswered`. */
export function answeredCard(columns: WorkColumns, key: string): AnsweredCard | null {
  for (const column of BOARD_COLUMNS) {
    const item = columns[column].find((other) => other.key === key);
    if (item) return { column, item, order: columns[column].map((other) => other.key) };
  }
  return null;
}

/** When an item's agent last finished saying something. */
function lastSaid({ row, chatId }: WorkItem): string {
  const chats = row.kind === 'agent' ? [row.item.chat] : [row.session, ...(row.session.otherTabs ?? [])];
  return chats.find((chat) => chat.id === chatId)?.lastOutcomeEventAt ?? '';
}

/** Which of its agent's messages an answer to this card is an answer to. */
export function askedAt(item: WorkItem): string {
  return `${item.turnStatus?.at ?? ''}|${lastSaid(item)}`;
}

/**
 * Whether an answered chat has gone somewhere since: to work, or back to you
 * with something new. Until its agent has said more, a list that still has its
 * last reply as new is only behind.
 */
export function hasMovedOn(columns: WorkColumns, key: string, { item }: AnsweredCard): boolean {
  const now = BOARD_COLUMNS.flatMap((column) => columns[column].map((other) => ({ column, other }))).find(({ other }) => other.key === key);
  if (!now) return false;
  const { column, other } = now;
  const asksAnew = !!other.turnStatus && other.turnStatus.at !== item.turnStatus?.at;
  return column === 'working' || (other.pending && !item.pending) || asksAnew || lastSaid(other) !== lastSaid(item);
}

/**
 * Between your answer and its agent starting, a chat is briefly neither asking
 * nor working, so its card would leave the board and come back a moment later
 * in another column. It stays where you answered it until it's somewhere else,
 * so it goes there from there.
 */
export function holdAnswered(columns: WorkColumns, answered: ReadonlyMap<string, AnsweredCard>): WorkColumns {
  let held = columns;
  for (const [key, card] of answered) {
    if (!hasMovedOn(columns, key, card)) held = putBack(held, card.column, card.item, card.order);
  }
  return held;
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
