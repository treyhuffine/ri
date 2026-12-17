'use client';

import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { trpc } from '@/lib/trpc/client';
import type { RouterOutputs } from '@/lib/trpc/router';
import type { PrRef } from '@/lib/executions/pr-link';

export type ReviewDetail = NonNullable<RouterOutputs['codeReview']['pull']>;
const api = trpc.codeReview;
const refresh = { retry: false, refetchOnWindowFocus: true, refetchOnMount: 'always' } as const;
const snapshot = { retry: false, refetchOnWindowFocus: false, refetchOnMount: 'always' } as const;

export function usePullInbox() {
  const saved = useQuery({ ...api.inbox.queryOptions({ saved: true }), ...snapshot });
  const live = useQuery({ ...api.inbox.queryOptions({ saved: false }), ...refresh, refetchInterval: 120000 });
  return { ...live, data: live.data ?? saved.data };
}

export function usePullDetail({ repo, number }: PrRef) {
  const saved = useQuery({ ...api.pull.queryOptions({ repo, number, saved: true }), ...snapshot });
  const live = useQuery({
    ...api.pull.queryOptions({ repo, number, saved: false }), ...refresh,
    refetchInterval: query => {
      const pr = query.state.data?.pull;
      if (!pr || pr.state !== 'OPEN') return false;
      return pr.checks === 'PENDING' || pr.checks === 'EXPECTED' || pr.runs.some(r => r.state === 'pending') ? 30000 : 120000;
    },
  });
  return { ...live, data: live.data ?? saved.data, saved: !live.data || !!live.error };
}

export function revision({ viewer, pull }: ReviewDetail) {
  const { repo, number, headSha, baseSha } = pull;
  return { viewer, repo, number, headSha, baseSha };
}

export function usePullFiles(detail: ReviewDetail) {
  return useQuery({ ...api.files.queryOptions(revision(detail)), staleTime: Infinity, retry: false });
}

export function usePullFile(detail: ReviewDetail, index: number) {
  return useQuery({ ...api.file.queryOptions({ ...revision(detail), index }), staleTime: Infinity, gcTime: 60000, retry: false });
}

export function refreshCodeReview(qc: QueryClient) {
  void qc.invalidateQueries(api.inbox.pathFilter());
  void qc.invalidateQueries(api.pull.pathFilter());
}

export function useSubmitReview() {
  const qc = useQueryClient();
  return useMutation(api.submit.mutationOptions({
    retry: false, meta: { carriesInput: true },
    onSettled: () => refreshCodeReview(qc),
    onSuccess: () => {
      void qc.invalidateQueries({ predicate: q => q.queryKey.at(-1) === 'pr' });
    },
  }));
}
