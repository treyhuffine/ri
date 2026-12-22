import type { ProviderId } from '@/lib/harness/options';
import type { HarnessAuthResponse } from '@/lib/server/operations/harness/auth';
import { trpc, trpcClient } from '@/lib/trpc/client';
import { useMutation, useQueries, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useSyncExternalStore } from 'react';

export type HarnessConnectionStatus = 'not_installed' | 'subscription' | 'bedrock' | 'api_key' | 'configured' | 'none' | 'unknown';
export interface HarnessConnection {
  installed: boolean;
  status: HarnessConnectionStatus;
  connected: boolean;
  metered: boolean;
  needsSignIn: boolean;
  email: string | null;
  subscriptionType: string | null;
  apiKeyVar: string | null;
  binaryError: string | null;
}

/** Missing or unreadable evidence cannot establish a logout. */
export function deriveConnection(r: Partial<HarnessAuthResponse> | undefined, unavailable = false): HarnessConnection {
  const installed = r?.binary?.installed ?? false;
  const auth = unavailable ? 'unknown' : r?.authState ?? (r?.hasSubscription || r?.hasApiKey || r?.hasBedrock || r?.hasConfiguredUpstream ? 'connected' : 'unknown');
  let status: HarnessConnectionStatus = 'unknown';
  if (r?.binary?.installed === false) status = 'not_installed';
  else if (auth === 'disconnected') status = 'none';
  else if (auth === 'connected') {
    status = r?.hasSubscription ? 'subscription' : r?.hasBedrock ? 'bedrock' : r?.hasApiKey ? 'api_key' : 'configured';
  }
  return {
    installed, status, connected: installed && auth === 'connected', metered: status === 'api_key',
    needsSignIn: installed && auth === 'disconnected' && r?.needsSignIn === true,
    email: r?.identity?.email ?? null, subscriptionType: r?.identity?.subscriptionType ?? null,
    apiKeyVar: r?.apiKeyVar ?? null, binaryError: r?.binary?.error ?? null,
  };
}
export const harnessAuthKey = (harness: ProviderId) => trpc.harness.authGet.queryKey({ body: { harness } });

function newer(current: HarnessAuthResponse | undefined, incoming: HarnessAuthResponse): HarnessAuthResponse {
  return current && current.revision > incoming.revision ? current : incoming;
}
export function setHarnessAuthentication(qc: QueryClient, harness: ProviderId, data: HarnessAuthResponse) {
  const queryKey = harnessAuthKey(harness);
  const current = qc.getQueryData<HarnessAuthResponse>(queryKey);
  if (current && current.revision > data.revision) return current;
  // TanStack cancels the retryer synchronously. A late rejection from an
  // earlier poll must not turn this successful recovery into a query error.
  void qc.cancelQueries({ queryKey, exact: true });
  qc.setQueryData(queryKey, data);
  return data;
}

function subscribeVisibility(listener: () => void) {
  document.addEventListener('visibilitychange', listener);
  return () => document.removeEventListener('visibilitychange', listener);
}
function usePageVisible() {
  return useSyncExternalStore(subscribeVisibility, () => document.visibilityState !== 'hidden', () => false);
}

function authOptions(qc: QueryClient, harness: ProviderId, enabled: boolean, refetchInterval?: number, recovery = false) {
  return {
    queryKey: harnessAuthKey(harness),
    queryFn: async ({ signal }: { signal: AbortSignal }) => {
      const cached = qc.getQueryData<HarnessAuthResponse>(harnessAuthKey(harness));
      const data = await trpcClient.harness.authGet.query({ body: { harness,
        recheckDisconnected: cached?.authState === 'disconnected' && (cached.needsSignIn || recovery),
      } }, { signal });
      return newer(qc.getQueryData<HarnessAuthResponse>(harnessAuthKey(harness)), data);
    },
    enabled, staleTime: 60_000, refetchInterval, refetchIntervalInBackground: false,
    refetchOnWindowFocus: true,
  };
}

// A visible warning or an open recovery panel deserves an immediate check
// after an external login. All other observers use normal query freshness.
function useAuthReturn(qc: QueryClient, harnesses: readonly ProviderId[], enabled: boolean, recovery = false) {
  const ids = harnesses.join(',');
  useEffect(() => {
    if (!enabled || !ids) return;
    const refresh = () => {
      if (document.visibilityState === 'hidden') return;
      for (const harness of ids.split(',') as ProviderId[]) {
        const queryKey = harnessAuthKey(harness);
        const report = qc.getQueryData<HarnessAuthResponse>(queryKey);
        if (report?.authState !== 'disconnected' || !(report.needsSignIn || recovery)) continue;
        // All listeners cancel first, then join the same new request.
        void qc.cancelQueries({ queryKey, exact: true }).then(() =>
          qc.fetchQuery({ ...authOptions(qc, harness, true, undefined, true), staleTime: 0 })
        ).catch(() => { /* The query already records an unavailable check. */ });
      }
    };
    document.addEventListener('visibilitychange', refresh);
    window.addEventListener('focus', refresh);
    return () => {
      document.removeEventListener('visibilitychange', refresh);
      window.removeEventListener('focus', refresh);
    };
  }, [qc, ids, enabled, recovery]);
}

export function useHarnessConnection(harness: ProviderId, enabled = true, recovery = false) {
  const qc = useQueryClient();
  const visible = usePageVisible();
  const query = useQuery(authOptions(qc, harness, enabled && visible));
  useAuthReturn(qc, [harness], enabled, recovery);
  const connection = useMemo(() => deriveConnection(query.data, query.isError), [query.data, query.isError]);
  return { ...query, connection };
}
export function useHarnessConnections(harnesses: readonly ProviderId[], enabled = true, refetchInterval?: number) {
  const qc = useQueryClient();
  const visible = usePageVisible();
  const results = useQueries({ queries: harnesses.map(harness => authOptions(qc, harness, enabled && visible, refetchInterval)) });
  useAuthReturn(qc, harnesses, enabled);
  return harnesses.map((harness, index) => ({ harness, connection: deriveConnection(results[index]?.data, results[index]?.isError),
    /** No answer yet, so not connected isn't known either. */
    checking: Boolean(results[index]?.isPending) }));
}

/** Cancel older reads before recovery. Server revisions also order responses across tabs. */
export async function refreshHarnessAuthentication(qc: QueryClient, harness: ProviderId) {
  await qc.cancelQueries({ queryKey: harnessAuthKey(harness), exact: true });
  const data = await trpcClient.harness.authPost.mutate({ body: { harness, fresh: true } });
  return publishHarnessRecovery(qc, harness, data);
}

export function publishHarnessRecovery(qc: QueryClient, harness: ProviderId, data: HarnessAuthResponse) {
  const report = setHarnessAuthentication(qc, harness, data);
  void qc.invalidateQueries({ queryKey: trpc.homeExecutionChoices.queryKey() });
  return report;
}
export function useRecheckHarnessConnection() {
  const qc = useQueryClient();
  return useMutation({ mutationFn: (harness: ProviderId) => refreshHarnessAuthentication(qc, harness) });
}
