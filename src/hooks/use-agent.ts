import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { agentsApi } from '@/lib/api/agents';
import { useWorkActivity } from '@/contexts/work-context';
import { useRailSessions } from '@/hooks/use-workspaces';
import { useInactivity } from '@/hooks/use-inactivity';
import { classifySession, type BucketId } from '@/components/workspaces/bucket-config';
import { unreadTabId } from '@/lib/sessions/rail-unread';
import { selectPinnedSessions, sortSessionsHotnessDesc } from '@/lib/utils/session-sort';
import type { RailSession } from '@/lib/api/sessions';

/**
 * Data for the agent view (docs/agents-view-spec.md Phase 7).
 */

/** The agent's executions, grouped the way the rail's status view groups them. */
export interface AgentExecutions {
  /** Waiting on you: a permission prompt or question, or finished output you haven't read. */
  needsYou: Array<{ session: RailSession; bucket: BucketId }>;
  /** Waiting on you but idle past the inactive threshold (src/lib/sessions/inactive.ts). */
  needsYouInactive: Array<{ session: RailSession; bucket: BucketId }>;
  working: RailSession[];
  pinned: RailSession[];
  /** Pinned executions idle past the inactive threshold: they fold like everything else. */
  pinnedInactive: RailSession[];
  /** Every active execution of the agent, newest first. */
  all: RailSession[];
  /**
   * Every active execution but the pinned ones, newest first, whatever it's
   * doing: the Chats tab's All list under its pins (docs/chat-lenses.md).
   */
  unpinned: RailSession[];
  /** The same, idle past the inactive threshold. */
  unpinnedInactive: RailSession[];
}

/**
 * Classified from the same rail feed and live signals the rail uses, so the
 * agent view and the rail can never disagree about what needs you. Inactive
 * work is split out of Needs you and the All list (the rail folds it the same way),
 * so it no longer counts toward what needs you. Pins fold the same way.
 */
export function useAgentExecutions(workspaceId: string): AgentExecutions & { isLoading: boolean } {
  const { data, isLoading } = useRailSessions();
  const { pendingInputSessionIds, streamingSessionIds } = useWorkActivity();
  const { isInactive } = useInactivity();
  const grouped = useMemo(() => {
    const all = sortSessionsHotnessDesc(
      (data?.sessions ?? []).filter((s) => s.workspaceId === workspaceId && s.status === 'active'),
    );
    const out: AgentExecutions = {
      needsYou: [],
      needsYouInactive: [],
      working: [],
      pinned: [],
      pinnedInactive: [],
      all,
      unpinned: [],
      unpinnedInactive: [],
    };
    for (const session of selectPinnedSessions(all)) {
      (isInactive(session) ? out.pinnedInactive : out.pinned).push(session);
    }
    for (const session of all) {
      if (!session.execution?.pinnedAt) (isInactive(session) ? out.unpinnedInactive : out.unpinned).push(session);
    }
    for (const session of all) {
      const bucket = classifySession(session, pendingInputSessionIds, streamingSessionIds);
      const inactive = isInactive(session);
      if (bucket === 'working') out.working.push(session);
      if (bucket === 'needsApproval' || unreadTabId(session, pendingInputSessionIds, streamingSessionIds)) {
        (inactive ? out.needsYouInactive : out.needsYou).push({
          session, bucket: bucket === 'needsApproval' ? bucket : 'unread',
        });
      }
    }
    return out;
  }, [data?.sessions, workspaceId, pendingInputSessionIds, streamingSessionIds, isInactive]);
  return { ...grouped, isLoading };
}


export function useAgentPreviews(workspaceId: string, enabled = true) {
  return useQuery({
    queryKey: ['agent', workspaceId, 'previews'],
    queryFn: () => agentsApi.previews(workspaceId),
    enabled,
    // A preview going up or down is worth seeing without a reload. Reading
    // never keeps a preview warm, so polling is safe.
    refetchInterval: 10_000,
  });
}

export function useAgentTasks(workspaceId: string) {
  return useQuery({
    queryKey: ['agent', workspaceId, 'tasks'],
    queryFn: () => agentsApi.tasks(workspaceId),
    staleTime: 10_000,
    refetchInterval: 30_000,
  });
}
