'use client';

import { useMemo } from 'react';
import { useDashboard } from '@/contexts/dashboard-context';
import { useRailSessions } from '@/hooks/use-workspaces';
import { useInactivity } from '@/hooks/use-inactivity';
import { bucketSessions, type BucketId } from '@/lib/sessions/classification';
import type { RailSession } from '@/lib/api/sessions';

/**
 * The rail's active work by status (Needs approval, Unread, Working, Waiting),
 * hottest first in each, with inactive work left out. One reading shared by
 * the header's pills and the collapsed rail's Agents badge.
 */
export function useSessionBuckets(): Record<BucketId, RailSession[]> {
  return useSessionBucketLists().recent;
}

/** Both activity views can reveal older chats without changing the global threshold. */
export function useSessionBucketLists() {
  const { data } = useRailSessions();
  const { streamingSessionIds, pendingInputSessionIds } = useDashboard();
  const { isInactive, afterDays } = useInactivity();
  return useMemo(
    () => {
      const all = bucketSessions(data?.sessions ?? [], pendingInputSessionIds, streamingSessionIds, () => false);
      const recent = { ...all };
      for (const bucket of Object.keys(all) as BucketId[]) {
        recent[bucket] = all[bucket].filter(session => !isInactive(session));
      }
      return { recent, all, afterDays };
    },
    [data?.sessions, pendingInputSessionIds, streamingSessionIds, isInactive, afterDays],
  );
}
