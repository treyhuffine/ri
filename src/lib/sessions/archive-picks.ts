import type { ChatRollup } from './chat-rollup';
import type { ChatTurnStatus } from './turn-status';
import { sessionHotnessKey, type SortableSession } from '@/lib/utils/session-sort';

/**
 * What the Archive chats window lists and what one click in it may select
 * (docs/rail.md, "Archiving many chats"). Pure, so the rules are tested apart
 * from the window that draws them.
 */

/** One chat the window can archive, with everything it shows or sorts by. */
export interface ArchiveCandidate {
  id: string;
  title: string;
  agentId: string | null;
  agentName: string;
  /** What its agent said at the end of its turn, from the tab that matters most. */
  turnStatus: ChatTurnStatus | null;
  dot: ChatRollup['dot'];
  /** The tab opening the chat lands on, and the one a preview reads. */
  openTabId: string;
  /** When it was last active, as epoch milliseconds. */
  lastActive: number;
  /** No activity past the person's threshold. */
  inactive: boolean;
  /** Its agents said they need nothing, in every tab that said anything. */
  settled: boolean;
  pinned: boolean;
  /** On screen behind the window. */
  open: boolean;
}

type Tab = SortableSession & { turnStatus?: ChatTurnStatus | null };

/** The newest activity in any of a chat's open tabs. */
export function chatLastActive(chat: Tab & { otherTabs?: readonly Tab[] | null }): number {
  return Math.max(...[chat, ...(chat.otherTabs ?? [])].map(sessionHotnessKey));
}

/** Whether a chat's agent said it needs nothing, and no other tab of it asks for something. */
export function isSettled(chat: Tab & { otherTabs?: readonly Tab[] | null }): boolean {
  const said = [chat, ...(chat.otherTabs ?? [])].flatMap((tab) => (tab.turnStatus ? [tab.turnStatus] : []));
  return said.length > 0 && said.every((status) => !status.needsYou);
}

/** A turn or background task is running, or one is waiting on an answer. Archiving would stop it. */
export function isLive({ dot }: Pick<ArchiveCandidate, 'dot'>): boolean {
  return dot.isStreaming || dot.isBackground || dot.isPending;
}

/**
 * Whether a click that selects many may take this chat. One rule for the quick
 * picks, a group's check, Select all and Shift ranges, both ends included:
 * never work that's still going, a chat they pinned, or the one on screen.
 * Those are selected one at a time.
 */
export function isEasyPick(chat: Pick<ArchiveCandidate, 'dot' | 'pinned' | 'open'>): boolean {
  return !isLive(chat) && !chat.pinned && !chat.open;
}

/** `ids` without the chats a click that selects many leaves alone. */
export function easyIds(chats: readonly ArchiveCandidate[], ids: readonly string[]): string[] {
  const easy = new Set(chats.filter(isEasyPick).map((chat) => chat.id));
  return ids.filter((id) => easy.has(id));
}

export type QuickPick = 'inactive' | 'settled' | 'all';

/** The chats a quick pick selects, out of the ones listed. */
export function quickPick(pick: QuickPick, chats: readonly ArchiveCandidate[]): ArchiveCandidate[] {
  return chats.filter((chat) => isEasyPick(chat) && (pick === 'all' || chat[pick]));
}

/** The chats with every word of `query` in their title, agent or status line. */
export function filterCandidates(chats: readonly ArchiveCandidate[], query: string, agentId: string | null): ArchiveCandidate[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return chats.filter((chat) => {
    if (agentId && chat.agentId !== agentId) return false;
    const text = `${chat.title}\n${chat.agentName}\n${chat.turnStatus?.line ?? ''}`.toLowerCase();
    return words.every((word) => text.includes(word));
  });
}

export type ArchiveOrder = 'agent' | 'oldest';

export interface ArchiveGroup {
  key: string;
  label: string;
  /** Set when the group is one agent's chats. */
  agentId?: string;
  chats: ArchiveCandidate[];
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** Longest idle first. Whole days back from now, like the inactive threshold. */
const AGES: readonly { days: number; label: string }[] = [
  { days: 30, label: 'More than a month ago' },
  { days: 14, label: 'More than 2 weeks ago' },
  { days: 7, label: 'More than a week ago' },
  { days: 1, label: 'In the last week' },
  { days: -Infinity, label: 'In the last day' },
];

const byOldest = (a: ArchiveCandidate, b: ArchiveCandidate) => a.lastActive - b.lastActive || a.id.localeCompare(b.id);

/**
 * The window's list. By agent keeps the rail's agent order (`agentIds`), with
 * agents it doesn't have last. Either way the longest idle comes first, since
 * that's what a person clears.
 */
export function groupCandidates(
  chats: readonly ArchiveCandidate[],
  order: ArchiveOrder,
  { agentIds, now }: { agentIds: readonly string[]; now: number },
): ArchiveGroup[] {
  const sorted = [...chats].sort(byOldest);
  if (order === 'oldest') {
    const groups = AGES.map((age): ArchiveGroup => ({ key: age.label, label: age.label, chats: [] }));
    for (const chat of sorted) groups[AGES.findIndex((age) => now - chat.lastActive >= age.days * DAY_MS)]!.chats.push(chat);
    return groups.filter((group) => group.chats.length > 0);
  }
  const groups = new Map<string, ArchiveGroup>();
  for (const chat of sorted) {
    const key = chat.agentId ?? '';
    const group = groups.get(key) ?? { key, label: chat.agentName, ...(chat.agentId && { agentId: chat.agentId }), chats: [] };
    group.chats.push(chat);
    groups.set(key, group);
  }
  const rank = new Map(agentIds.map((id, index) => [id, index]));
  return [...groups.values()].sort((a, b) =>
    (rank.get(a.key) ?? Infinity) - (rank.get(b.key) ?? Infinity) || a.label.localeCompare(b.label));
}

/** `ids` from one to the other, both ends included, whichever comes first. Just `to` when `from` isn't listed. */
export function rangeBetween(ids: readonly string[], from: string | null, to: string): string[] {
  const start = from ? ids.indexOf(from) : -1;
  const end = ids.indexOf(to);
  if (start < 0 || end < 0) return [to];
  return ids.slice(Math.min(start, end), Math.max(start, end) + 1);
}
