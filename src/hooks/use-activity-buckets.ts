'use client';

import { useMemo } from 'react';
import { useSessionBucketLists } from './use-session-buckets';
import { useAgentAttention } from './use-agent-attention';
import { combineActivityBuckets } from '@/lib/sessions/activity-buckets';

/** Shared recent and complete populations, independent of presentation preferences. */
export function useActivityBuckets() {
  const { recent, all, afterDays } = useSessionBucketLists();
  const agents = useAgentAttention();
  return useMemo(() => ({
    recent: combineActivityBuckets(recent, agents),
    all: combineActivityBuckets(all, agents),
    afterDays,
  }), [recent, all, agents, afterDays]);
}
