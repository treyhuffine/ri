'use client';

import type { ClaudeAuthStatus } from '@/lib/auth/claude';
import { useHarnessConnection, publishHarnessRecovery, refreshHarnessAuthentication } from './use-harness-connection';
import { trpcClient } from '@/lib/trpc/client';
import { useMutation, useQueryClient } from '@tanstack/react-query';

interface ClaudeLoginResponse {
  ok: boolean;
  status: ClaudeAuthStatus;
}

export function useClaudeAuthStatus(recovery = false) {
  const query = useHarnessConnection('claude', true, recovery);
  return { ...query, data: query.data ? {
    ...query.data.identity,
    loggedIn: query.connection.status === 'unknown' ? undefined : query.connection.connected,
    authentication: query.data,
  } as ClaudeAuthStatus : undefined };
}

/**
 * Drives the "Log in to Claude" button rendered inside an `auth_required`
 * chat_event. POSTs the login route — the server handles spawning
 * `claude auth login` and polling for completion. Resolves when the user
 * finishes the OAuth flow in their browser (or fails on timeout).
 *
 * On success we eagerly write the new status into the cache so the
 * banner morphs to "Resend" instantly without waiting for the next poll
 * tick.
 */
export function useClaudeLogin() {
  const qc = useQueryClient();
  return useMutation<ClaudeLoginResponse, Error>({
    mutationFn: () => trpcClient.claudeAuth.loginPost.mutate({}),
    onSuccess: async (data) => {
      if (data.status.authentication) publishHarnessRecovery(qc, 'claude', data.status.authentication);
      else await refreshHarnessAuthentication(qc, 'claude');
    },
  });
}
