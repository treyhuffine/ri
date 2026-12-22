'use client';

import { useQuery } from '@tanstack/react-query';
import { trpc, trpcClient } from '@/lib/trpc/client';

/**
 * Models used lately, on every provider. The model button reads this too, so
 * the list is ready before the menu opens.
 */
export function useRecentModels() {
  return useQuery({
    queryKey: trpc.harness.recentModelsGet.queryKey({}),
    queryFn: () => trpcClient.harness.recentModelsGet.query({}),
    staleTime: 30_000,
    gcTime: 30 * 60_000,
    refetchInterval: 5 * 60_000,
    refetchIntervalInBackground: false,
  });
}
