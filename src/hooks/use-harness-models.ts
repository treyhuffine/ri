'use client';

import {
	modelsForProvider,
	MODEL_CATALOG_REFRESH_MS,
	type ProviderId
} from '@/lib/harness/options';
import { trpc, trpcClient } from '@/lib/trpc/client';
import { rpcQuery } from '@/lib/trpc/request-options';
import { queryOptions, useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { useCallback } from 'react';
import { useExecutionRuntimeScope } from '@/components/home/execution-runtime-context';
import { toast } from 'sonner';

export const MODEL_CATALOG_POLL_MS = MODEL_CATALOG_REFRESH_MS;

export function harnessModelsQueryOptions(
  providerId: ProviderId | null | undefined,
  options: { catalog?: boolean; enabled?: boolean } = {},
) {
  return queryOptions({
    queryKey: trpc.harness.modelsGet.queryKey({ query: { provider: providerId ?? undefined, ...(options.catalog ? { scope: 'catalog' } : {}) } }),
    queryFn: () => trpcClient.harness.modelsGet.query({query: rpcQuery({ provider: providerId, ...(options.catalog ? { scope: 'catalog' } : {}) })}),
    enabled: providerId != null && options.enabled !== false,
    // Catalog discovery is cached on the server. Usage needs a shorter window
    // so reopening the compact menu follows work done in other chats too.
    staleTime: query => options.catalog && query.state.data?.source === 'provider'
      ? MODEL_CATALOG_POLL_MS
      : 30_000,
    // Keep an idle menu's data longer than the catalog's freshness window.
    gcTime: 30 * 60 * 1000,
    refetchInterval: MODEL_CATALOG_POLL_MS,
    refetchIntervalInBackground: false,
  });
}

async function refreshHarnessModels(queryClient: QueryClient, provider: ProviderId, catalog = true) {
  const key = trpc.harness.modelsGet.queryKey({ query: { provider, ...(catalog ? { scope: 'catalog' } : {}) } });
  await queryClient.cancelQueries({ queryKey: key, exact: true });
  const data = await trpcClient.harness.modelsGet.query({ query: rpcQuery({ provider, refresh: true, ...(catalog ? { scope: 'catalog' } : {}) }) });
  queryClient.setQueryData(key, data);
  void queryClient.invalidateQueries({
    queryKey: trpc.harness.modelsGet.queryKey({ query: { provider, ...(catalog ? {} : { scope: 'catalog' }) } }), exact: true,
  });
  return data;
}

export function useRefreshHarnessModels() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (providers: readonly ProviderId[]) => Promise.all(providers.map(provider => refreshHarnessModels(client, provider))),
    onError: error => toast.error('Could not refresh models', { description: error.message }),
  });
}

export function useHarnessModels(
  providerId: ProviderId | null | undefined,
  options: { catalog?: boolean; enabled?: boolean } = {},
) {
  const { personalControls } = useExecutionRuntimeScope();
  const queryClient = useQueryClient();
  const queryOptions = harnessModelsQueryOptions(providerId, options);
  const query = useQuery(queryOptions);
  const refresh = useCallback(async () => {
    if (!providerId) return null;
    return refreshHarnessModels(queryClient, providerId, options.catalog === true);
  }, [options.catalog, providerId, queryClient]);

  return {
    ...query,
    refresh,
    models: query.data?.models ?? (personalControls && !options.catalog && providerId ? modelsForProvider(providerId) : []),
    source: query.data?.source ?? 'config',
  };
}
