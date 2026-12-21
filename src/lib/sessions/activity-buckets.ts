import type { RailSession } from '@/lib/api/sessions';
import type { AgentAttentionItem } from '@/hooks/use-agent-attention';
import { bucketSessions, type BucketId } from './classification';
import { isUnreadTab } from './rail-unread';
import { latestActivityAt, sessionHotnessKey } from '@/lib/utils/session-sort';
import { timestampEpoch } from '@/lib/utils/timestamps';

export type ActivitySession = Pick<RailSession, 'id' | 'startedAt' | 'lastActivityAt' | 'unreadMarkerAt'
  | 'workspaceName' | 'workspaceAttachments' | 'workspaceEmoji' | 'workspaceAreaId'
  | 'execution' | 'label' | 'startedBy' | 'waitingOn'> & { tabLabel?: string | null };

/** The tree has one row per execution. Unread has one destination per reply,
 * sharing the row's agent and execution but never another tab's parent. */
export function railActivityBuckets(
  rows: RailSession[], pending: ReadonlySet<string>, streaming: ReadonlySet<string>,
): Record<BucketId, ActivitySession[]> {
  const primary = bucketSessions(rows, pending, streaming, () => false);
  const unread: ActivitySession[] = primary.unread.map(row =>
    row.otherTabs?.length ? { ...row, tabLabel: row.label } : row);
  for (const row of rows) {
    if (row.status !== 'active' || !row.otherTabs) continue;
    for (const tab of row.otherTabs) {
      if (!isUnreadTab(tab, pending, streaming)) continue;
      unread.push({
        ...tab, execution: row.execution, workspaceName: row.workspaceName,
        workspaceAttachments: row.workspaceAttachments, workspaceEmoji: row.workspaceEmoji,
        workspaceAreaId: row.workspaceAreaId, tabLabel: tab.label,
      });
    }
  }
  return { ...primary, unread };
}

export type ActivityItem = { kind: 'execution'; id: string; session: ActivitySession } | { kind: 'agent'; id: string; item: AgentAttentionItem };
export type ActivityBuckets = Record<BucketId, ActivityItem[]>;

/** The HUD and Board read exactly the same rows, once each, newest first. */
export function combineActivityBuckets(sessions: Record<BucketId, ActivitySession[]>, agents: readonly AgentAttentionItem[]): ActivityBuckets {
  const result: ActivityBuckets = { needsApproval: [], unread: [], working: [], waiting: [] };
  const seen = new Set<string>();
  // Main chats retain their agent destination even if a stale rail row overlaps.
  for (const item of agents) {
    if (seen.has(item.chat.id)) continue;
    seen.add(item.chat.id);
    result[item.bucket].push({ kind: 'agent', id: item.chat.id, item });
  }
  for (const bucket of Object.keys(result) as BucketId[]) {
    for (const session of sessions[bucket]) {
      if (seen.has(session.id)) continue;
      seen.add(session.id);
      result[bucket].push({ kind: 'execution', id: session.id, session });
    }
    const at = (row: ActivityItem) => row.kind === 'execution' ? sessionHotnessKey(row.session) : timestampEpoch(latestActivityAt(row.item.chat));
    result[bucket].sort((a, b) => at(b) - at(a));
  }
  return result;
}

export function activityDestination(row: ActivityItem): { kind: 'agent' | 'execution'; id: string } {
  return row.kind === 'agent' ? { kind: 'agent', id: row.item.workspace.id } : { kind: 'execution', id: row.session.id };
}

/** Who started an item, when it's a chat another chat started. Main chats never are. */
export function startedByOfActivity(row: ActivityItem) {
  return row.kind === 'execution' ? row.session.startedBy ?? null : null;
}
