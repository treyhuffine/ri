import { classifySession, type BucketId, type ClassifiableSession } from './classification';
import { sortSessionsHotnessDesc, type SortableSession } from '@/lib/utils/session-sort';
import type { ChatTurnStatus } from './turn-status';

/**
 * Outside a chat, Ri counts chats. Inside one, each tab speaks for itself
 * (execution-chat-tabs.tsx). This is the one place a chat's tabs are summed
 * up for everything outside it: the rail's rows and counts, the top bar's
 * lists, Board, an agent's page, the phone's Agents tab and the desktop
 * app's activity.
 *
 * A chat sits in one list, by what it most needs from you:
 *
 *   1. a question waiting on your answer, in any tab   (needsApproval)
 *   2. a reply you haven't read, in any tab            (unread)
 *   3. a turn running, in any tab                      (working)
 *   4. nothing new, waiting for your next message      (waiting)
 *
 * Opening it lands on the tab behind that list: the question, the newest
 * reply (one that says it needs you first) or the running turn. The status
 * line a row shows is that tab's, so a row never says "nothing needed" over a
 * tab that asks for you. Change the order here and every count, dot and list
 * follows.
 */

type Tab = ClassifiableSession & SortableSession & { turnStatus: ChatTurnStatus | null };

/**
 * A chat as a list carries it: one of its tabs standing for the chat, and its
 * other open tabs. The rail sends the most recently active tab with
 * `otherTabs` (`listRailSiblingTabs`). A row without `otherTabs` is a chat
 * with one tab.
 */
export type RollupChat = Tab & { status: string; otherTabs?: readonly Tab[] | null };

export interface ChatRollup {
  /** The one list the chat belongs in, or none (an imported transcript, an answer already returned). */
  bucket: BucketId | null;
  /** Where opening the chat lands: the tab behind its list, or the row's own tab. */
  openTabId: string;
  /** What that tab's agent said at the end of its turn (docs/chat-status-lines.md). */
  turnStatus: ChatTurnStatus | null;
  /** Tabs with a reply you haven't read, newest first. Mark as read on the chat clears them all. */
  unreadTabIds: string[];
  /** What the chat's dot draws. These can hold at once, in different tabs. */
  dot: { isPending: boolean; isStreaming: boolean; isUnread: boolean; isBackground: boolean };
}

export function rollUpChat(
  chat: RollupChat,
  pending: ReadonlySet<string>,
  streaming: ReadonlySet<string>,
  background?: ReadonlySet<string>,
): ChatRollup {
  if (chat.status !== 'active') {
    return { bucket: null, openTabId: chat.id, turnStatus: chat.turnStatus, unreadTabIds: [], dot: { isPending: false, isStreaming: false, isUnread: false, isBackground: false } };
  }
  const byBucket: Record<BucketId, Tab[]> = { needsApproval: [], unread: [], working: [], waiting: [] };
  let isBackground = false;
  for (const tab of [chat, ...(chat.otherTabs ?? [])]) {
    const bucket = classifySession(tab, pending, streaming);
    if (bucket) byBucket[bucket].push(tab);
    // The turn is over but something it started still runs. Not working.
    if (!streaming.has(tab.id) && background?.has(tab.id)) isBackground = true;
  }
  const bucket = BUCKET_PRIORITY.find((id) => byBucket[id].length > 0) ?? null;
  const unreadTabIds = sortSessionsHotnessDesc(byBucket.unread).map((tab) => tab.id);
  const hottest = bucket && bucket !== 'waiting' ? sortSessionsHotnessDesc(byBucket[bucket]) : [];
  const lead = (bucket === 'unread' ? hottest.find((tab) => tab.turnStatus?.needsYou) : undefined) ?? hottest[0] ?? chat;
  return {
    bucket,
    openTabId: lead.id,
    turnStatus: lead.turnStatus,
    unreadTabIds,
    dot: {
      isPending: byBucket.needsApproval.length > 0,
      isStreaming: byBucket.working.length > 0,
      isUnread: unreadTabIds.length > 0,
      isBackground,
    },
  };
}

/** What a chat needs from you first. Visual order is separate (`BUCKET_ORDER`). */
const BUCKET_PRIORITY: readonly BucketId[] = ['needsApproval', 'unread', 'working', 'waiting'];

/** A chat in a list, with the tab opening it lands on and that tab's status line. */
export interface BucketedChat<T> {
  session: T;
  openTabId: string;
  turnStatus: ChatTurnStatus | null;
}

/**
 * Active chats sorted into the one list each belongs in, hottest first. Inactive
 * work is left out (src/lib/sessions/inactive.ts), so every reader counts the
 * same chats: the top bar's lists, Board and the collapsed rail's badge.
 */
export function bucketChats<T extends RollupChat>(
  chats: readonly T[],
  pending: ReadonlySet<string>,
  streaming: ReadonlySet<string>,
  isInactive: (chat: T) => boolean = () => false,
): Record<BucketId, BucketedChat<T>[]> {
  const out: Record<BucketId, BucketedChat<T>[]> = { needsApproval: [], unread: [], working: [], waiting: [] };
  for (const chat of sortSessionsHotnessDesc(chats)) {
    if (chat.status !== 'active' || isInactive(chat)) continue;
    const { bucket, openTabId, turnStatus } = rollUpChat(chat, pending, streaming);
    if (bucket) out[bucket].push({ session: chat, openTabId, turnStatus });
  }
  return out;
}

/** How many chats wait on your answer, have a new reply, or are working. Each chat counts once. */
export function chatCounts<T extends RollupChat>(
  chats: readonly T[],
  pending: ReadonlySet<string>,
  streaming: ReadonlySet<string>,
  isInactive?: (chat: T) => boolean,
): { needs: number; unread: number; working: number } {
  const { needsApproval, unread, working } = bucketChats(chats, pending, streaming, isInactive);
  return { needs: needsApproval.length, unread: unread.length, working: working.length };
}

/**
 * A list of tabs (the Unread list's candidates) as chats: the first tab of each
 * chat stands for it, with the chat's other listed tabs as `otherTabs`, so a
 * chat with two new replies is one entry that opens the newest. Tabs outside a
 * chat (a scheduled run's) stay as they are. Keeps the list's order.
 */
export function foldTabsIntoChats<T extends Tab & { executionId: string | null }>(tabs: readonly T[]): (T & { otherTabs?: T[] })[] {
  const chats: (T & { otherTabs?: T[] })[] = [];
  const byExecution = new Map<string, T & { otherTabs?: T[] }>();
  for (const tab of tabs) {
    const head = tab.executionId ? byExecution.get(tab.executionId) : undefined;
    if (head) {
      (head.otherTabs ??= []).push(tab);
      continue;
    }
    const chat = { ...tab };
    if (tab.executionId) byExecution.set(tab.executionId, chat);
    chats.push(chat);
  }
  return chats;
}
