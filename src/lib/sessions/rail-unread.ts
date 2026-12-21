import type { RailSession } from '@/lib/api/sessions';
import { isSessionUnread } from '@/lib/utils/session-sort';

type Tab = NonNullable<RailSession['otherTabs']>[number];
type Row = Pick<RailSession, 'id' | 'lastOutcomeEventAt' | 'lastViewedAt' | 'unreadMarkerAt' | 'otherTabs'> & {
  answerReturnedAt?: string | null;
};

/** A reply in one tab stays visible while another works. A prompt has
 * its own action, and a live turn waits for its outcome, just as in Unread. */
export function isUnreadTab(
  tab: Row | Tab, pending: ReadonlySet<string>, streaming: ReadonlySet<string>,
): boolean {
  return !pending.has(tab.id) && !streaming.has(tab.id) && isSessionUnread(tab);
}

/** The sidebar opens the newest unread tab. Reading it leaves the others alone. */
export function unreadTabId(
  row: Row, pending: ReadonlySet<string>, streaming: ReadonlySet<string>,
): string | undefined {
  if (isUnreadTab(row, pending, streaming)) return row.id;
  return row.otherTabs?.find(tab => isUnreadTab(tab, pending, streaming))?.id;
}

/** Count a row once for attention, even if it has several replies. A
 * different tab can still be working. Shared by agent and group headers. */
export function railCounts(
  rows: readonly RailSession[], pending: ReadonlySet<string>, streaming: ReadonlySet<string>,
  isInactive?: (row: RailSession) => boolean,
) {
  let needs = 0;
  let unread = 0;
  let working = 0;
  for (const row of rows) {
    if (row.status !== 'active' || isInactive?.(row)) continue;
    if (pending.has(row.id)) {
      needs++;
      continue;
    }
    if (streaming.has(row.id)) working++;
    if (unreadTabId(row, pending, streaming)) unread++;
  }
  return { needs, unread, working };
}
