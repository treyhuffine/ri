import type { CalendarRangeResult } from '@/lib/calendar/types';
import { trpcClient } from '@/lib/trpc/client';
import { rpcQuery } from '@/lib/trpc/request-options';
import { useMutation, useMutationState, useQueries, useQuery, useQueryClient, type QueryClient, type QueryFunctionContext } from '@tanstack/react-query';
import { useCallback, useMemo, useSyncExternalStore } from 'react';
import {
  cachedCalendarRange, calendarEvidenceStore, calendarRangeKey, retainCalendarRead, isCalendarRangeQuery,
  CALENDAR_RETAIN_MS, CALENDAR_STALE_MS,
} from '@/lib/calendar/cached-range';

async function fetchRange(context: QueryFunctionContext<ReturnType<typeof calendarRangeKey>>, fresh = false) {
  const [, start, days] = context.queryKey;
  const result = await trpcClient.calendar.list.query({ query: rpcQuery({ start, days, ...(fresh ? { fresh: 1 } : {}) }) });
  // Check only after the read. Navigating away can still warm the cache, but
  // an explicit reset (such as hiding an account) must discard a late result.
  if (!context.signal.aborted) retainCalendarRead(context.client, start, days, result);
  return result;
}

/** Subscribe to original calendar responses, including overlapping reads arriving in another view. */
function useCalendarEvidence(client: QueryClient, start: string, days: number) {
  const store = useMemo(() => calendarEvidenceStore(client, start, days), [client, start, days]);
  return useSyncExternalStore(store.subscribe, store.snapshot, store.snapshot);
}

/** Original range queries own fetching. All views derive their dates from the same cached evidence. */
export function useDayShape(start: string, days = 1) {
  const client = useQueryClient();
  const evidence = useCalendarEvidence(client, start, days);
  // Disabled observers retain only the original evidence this visible projection needs.
  // They make no requests and release it to normal garbage collection when the view leaves.
  useQueries({ queries: evidence.keepKeys.map((queryKey) => ({ queryKey, enabled: false, gcTime: CALENDAR_RETAIN_MS })) });
  const source = evidence.source;
  const query = useQuery({
    queryKey: calendarRangeKey(source.start, source.days),
    queryFn: fetchRange,
    staleTime: evidence.result?.days.some((day) => !day.eventsComplete) ? 0 : CALENDAR_STALE_MS,
    gcTime: CALENDAR_RETAIN_MS,
    refetchInterval: 300_000,
    refetchOnWindowFocus: true,
  });
  const refreshes = useMutationState({
    filters: {
      mutationKey: ['calendar', 'refresh'],
      predicate: (mutation) => {
        const range = mutation.state.variables as { start: string; days: number } | undefined;
        return range?.start === start && range.days === days;
      },
    },
    select: (mutation) => ({ status: mutation.state.status, at: mutation.state.submittedAt }),
  });
  const refresh = refreshes.at(-1);
  const requested = client.getQueryState<CalendarRangeResult>(calendarRangeKey(start, days));
  const recovered = [requested, query].some((read) => read?.status === 'success' && read.data?.status !== 'error'
    && read.dataUpdatedAt > (refresh?.at ?? Infinity));
  return {
    ...query,
    isFetching: query.isFetching || refresh?.status === 'pending',
    data: evidence.result,
    isPending: !evidence.result && query.isPending,
    isPlaceholderData: !!evidence.result && !evidence.coversRange,
    // Request status belongs to the subscribed request, never to speculative overlapping prefetches.
    isError: query.isError || query.data?.status === 'error' || (refresh?.status === 'error' && !recovered),
  };
}

/** Warm original ranges on intent or once per neighboring window, never copied projections. */
export function usePrefetchDayShape() {
  const client = useQueryClient();
  return useCallback((start: string, days = 1) => {
    const { source } = cachedCalendarRange(client, start, days);
    void client.prefetchQuery({
      queryKey: calendarRangeKey(source.start, source.days),
      queryFn: fetchRange,
      staleTime: CALENDAR_STALE_MS,
      gcTime: CALENDAR_RETAIN_MS,
    });
  }, [client]);
}

/** Refresh the visible window now. Keep original history for partial and failed reads. */
export function useRefreshDayShape() {
  const client = useQueryClient();
  const { mutateAsync } = useMutation({
    mutationKey: ['calendar', 'refresh'],
    mutationFn: async ({ start, days }: { start: string; days: number }) => {
      const key = calendarRangeKey(start, days);
      await client.cancelQueries({ queryKey: key, exact: true });
      await client.fetchQuery({
        queryKey: key, queryFn: (context) => fetchRange(context, true), staleTime: 0, gcTime: CALENDAR_RETAIN_MS,
      });
      await client.invalidateQueries({
        predicate: (query) => isCalendarRangeQuery(query) && !(query.queryKey[1] === start && query.queryKey[2] === days),
        refetchType: 'none',
      });
    },
  });
  return useCallback((start: string, days = 1) => mutateAsync({ start, days }), [mutateAsync]);
}
