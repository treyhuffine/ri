'use client';

import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { apiErrorText } from '@/lib/api/client';
import { workResultsApi, type WorkResultReviewInput, type WorkResultListInput } from '@/lib/api/results';

export const resultKey = (id: string | null) => ['results', id] as const;

export function useResults(input: WorkResultListInput, enabled = true) {
  return useQuery({ queryKey: ['results', 'list', input], queryFn: () => workResultsApi.list(input), enabled });
}

export function useInfiniteResults(input: Omit<WorkResultListInput, 'limit' | 'offset'>) {
  const limit = 30;
  return useInfiniteQuery({
    queryKey: ['results', 'list', 'pages', input],
    queryFn: ({ pageParam }) => workResultsApi.list({ ...input, limit, offset: pageParam }),
    initialPageParam: 0,
    getNextPageParam: (lastPage, _pages, offset) => lastPage.length === limit ? offset + limit : undefined,
  });
}

export function useResultCapabilities() {
  return useQuery({
    queryKey: ['results', 'capabilities'],
    queryFn: workResultsApi.capabilities,
    staleTime: 5_000,
    refetchInterval: 15_000,
  });
}

/**
 * Whether a chat has a Results tool: handoffs are on, or it made some while
 * they were. Its whole execution's, so every tab of a chat shows the same.
 */
export function useHasResults(executionId: string | null): boolean {
  const capabilities = useResultCapabilities();
  const saved = useResults({ executionId: executionId ?? undefined, includeSuperseded: true, limit: 1 }, !!executionId);
  return !!executionId && (!!capabilities.data?.handoffsEnabled || !!saved.data?.length);
}

export function useResult(id: string | null) {
  return useQuery({
    queryKey: resultKey(id),
    queryFn: () => workResultsApi.get(id!),
    enabled: !!id,
    refetchInterval: (query) => query.state.data?.aiReviews.some((review) => review.status === 'queued' || review.status === 'running') || Object.values(query.state.data?.feedbackDelivery ?? {}).some((delivery) => delivery?.status === 'queued' || delivery?.status === 'running') ? 2_000 : false,
  });
}

function showError(error: unknown) {
  toast.error(apiErrorText(error));
}

export function useRetryResultFeedback(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (reviewId: string) => workResultsApi.retryFeedback(id, reviewId),
    onError: showError,
    onSettled: () => { void qc.invalidateQueries({ queryKey: resultKey(id) }); },
  });
}

export function useRequestResultReview(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: WorkResultReviewInput) => workResultsApi.requestReview(id, input),
    onError: showError,
    onSettled: () => { void qc.invalidateQueries({ queryKey: resultKey(id) }); },
  });
}

export function useCancelResultReview(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: workResultsApi.cancelReview,
    onError: showError,
    onSettled: () => { void qc.invalidateQueries({ queryKey: resultKey(id) }); },
  });
}
