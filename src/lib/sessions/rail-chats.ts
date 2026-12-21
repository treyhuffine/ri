import { conversationViews } from '@/lib/sessions/view-state';
import { listRailSessions, listRailSiblingTabs } from '@/lib/db/queries';
import { toRailSessionDTOs } from '@/lib/api/dto/rail-session';
import { withStartedChats } from '@/lib/sessions/started-chats';
import { sortSessionsHotnessDesc } from '@/lib/utils/session-sort';
import type { RequestKey } from '@/lib/auth/request-key';
import { sharedSiblingFilter } from '@/lib/workspaces/access';

/**
 * The rail's chats: one row per active execution, standing for the chat. The
 * row is its most recently active tab, kept stable for selection, archive,
 * pin and ordering, and `otherTabs` holds the chat's other open tabs, hottest
 * first, so everything outside the chat can sum them up (chat-rollup.ts).
 * Read receipts and returned delegations apply to every tab before they're
 * grouped. `ids` is every tab, for the live pending and running sets.
 */
export function listRailChats(key: RequestKey | null, visible: (chatId: string) => boolean, sharedOnly: boolean) {
  const primary = toRailSessionDTOs(listRailSessions({ sharedOnly }).filter(row => visible(row.id)));
  const tabs = listRailSiblingTabs(primary);
  const siblings = sharedOnly ? tabs.filter(sharedSiblingFilter(primary)) : tabs;
  type Row = typeof primary[number] | typeof siblings[number];
  const all = withStartedChats<Row>(conversationViews<Row>(key, [...primary, ...siblings]));
  type Tab = Exclude<typeof all[number], { execution: unknown }>;
  const byExecution = new Map<string, Tab[]>();
  for (const tab of all) {
    if ('execution' in tab || !tab.executionId) continue;
    const list = byExecution.get(tab.executionId) ?? [];
    list.push(tab);
    byExecution.set(tab.executionId, list);
  }
  const chats = all.flatMap(row => {
    if (!('execution' in row)) return [];
    const otherTabs = row.executionId ? byExecution.get(row.executionId) : undefined;
    return [{ ...row, ...(otherTabs && { otherTabs: sortSessionsHotnessDesc(otherTabs) }) }];
  });
  return { chats, ids: all.map(tab => tab.id) };
}
