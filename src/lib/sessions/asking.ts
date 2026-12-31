import { classifySession, type BucketId, type ClassifiableSession } from './classification';
import type { ChatTurnStatus } from './turn-status';

type Tab = ClassifiableSession & { turnStatus?: ChatTurnStatus | null };

/**
 * The tab of a chat that ended its turn asking for something, its list's own
 * tab first: what Board's Needs you shows, and what the deck and the main chat
 * are told. A tab still in its turn writes its line just before its answer, so
 * it doesn't ask yet.
 */
export function askingTab<T extends Tab, O extends Tab>(session: T & { otherTabs?: readonly O[] | null }, openTabId: string, bucket: BucketId): T | O | undefined {
  const tabs: (T | O)[] = [session, ...(session.otherTabs ?? [])];
  const lead = bucket === 'working' ? [] : tabs.filter((tab) => tab.id === openTabId);
  return [...lead, ...tabs.filter((tab) => tab.id !== openTabId)]
    // A tab no list would show (its answer went back, a finished scheduled run) asks nothing of you here either.
    .find((tab) => tab.turnStatus?.needsYou && classifySession(tab, new Set(), new Set()) !== null);
}
