'use client';

import { useLayoutEffect } from 'react';
import { useDashboard } from '@/contexts/dashboard-context';
import { useRailSessions } from '@/hooks/use-workspaces';
import { hot } from '@/lib/_debug/hot-path';

/**
 * Bridge from the rail GET response into the dashboard context's
 * pending-input, working, and background-work sets. The rail endpoint
 * snapshots all lists server-side on every fetch — much cheaper than a long-lived
 * cross-session SSE, and the per-session stream's result/runtime
 * frames invalidate the rail so we re-fetch as soon as anything
 * meaningful changes.
 *
 * Execution-view's per-session `setSessionStreaming` still fires for
 * the open session as a fast-path; on the next rail refresh the
 * context set is replaced with the server's snapshot, which by then
 * agrees with what the local view already wrote.
 *
 * A layout effect, so the chats and which of them are running reach the screen
 * together. A frame between them drew a chat that had just been answered as
 * neither asking nor working, and Home's Board moved its card twice.
 */
export function useRailContextHydrate(): void {
  const { data } = useRailSessions();
  const {
    setBackgroundSessions,
    setPendingInputSessions,
    setStreamingSessions,
  } = useDashboard();

  useLayoutEffect(() => {
    hot('effect useRailContextHydrate');
    if (!data) return;
    setPendingInputSessions(data.pendingSessionIds);
    // A chat still working on its own (a subagent running, nothing asked of
    // you) reads as working everywhere a chat's state is drawn.
    setStreamingSessions(data.continuingSessionIds?.length ? [...data.runningSessionIds, ...data.continuingSessionIds] : data.runningSessionIds);
    setBackgroundSessions(data.backgroundSessionIds ?? []);
  }, [data, setBackgroundSessions, setPendingInputSessions, setStreamingSessions]);
}
