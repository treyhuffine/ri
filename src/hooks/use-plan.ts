'use client';

import { useQuery } from '@tanstack/react-query';

import { sessionsApi } from '@/lib/api/sessions';
import type { PlanSnapshot } from '@/lib/executions/plan';

/**
 * What Progress shows for one chat, or null. The server decides
 * (`sessions.planGet`), and the session stream asks again when a checklist
 * version arrives, when work closes one, and after a reconnect.
 */
export function usePlan(sessionId: string): PlanSnapshot | null {
  const { data } = useQuery({
    queryKey: ['session', sessionId, 'plan'],
    queryFn: () => sessionsApi.plan(sessionId),
    staleTime: 60_000,
  });
  return data && 'plan' in data ? data.plan : null;
}
