'use client';

import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { trpc } from '@/lib/trpc/client';
import type { RouterOutputs } from '@/lib/trpc/router';
import type { PrRef } from '@/lib/executions/pr-link';
import type { PullOwner } from '@/lib/github/review/types';

export type ReviewDetail = NonNullable<RouterOutputs['codeReview']['pull']>;
const api = trpc.codeReview;
const refresh = { retry: false, refetchOnWindowFocus: true, refetchOnMount: 'always' } as const;
const snapshot = { retry: false, refetchOnWindowFocus: false, refetchOnMount: 'always' } as const;

export function useAttachedChanges(sessionId: string | null | undefined) {
  return useQuery({
    ...api.attached.queryOptions({ sessionId: sessionId ?? '' }),
    enabled: !!sessionId,
    ...refresh,
    staleTime: 15000,
  });
}

/** What a chat is watching for the person. Asked as often as the PR status beside it. */
export function usePullWatches(sessionId: string) {
  return useQuery({ ...api.watches.queryOptions({ sessionId }), staleTime: 5_000, refetchInterval: 20_000, retry: false });
}

export function useStopWatching(sessionId: string) {
  const qc = useQueryClient();
  const { queryKey } = api.watches.queryOptions({ sessionId });
  return useMutation(api.stopWatching.mutationOptions({
    onMutate: async ({ repo, number }) => {
      await qc.cancelQueries({ queryKey });
      const before = qc.getQueryData(queryKey);
      qc.setQueryData(queryKey, watches => watches?.filter(watch => watch.repo !== repo || watch.number !== number));
      return { before };
    },
    onError: (_error, _input, context) => {
      qc.setQueryData(queryKey, context?.before);
      toast.error('Couldn’t stop watching. Try again.');
    },
    onSettled: () => qc.invalidateQueries({ queryKey }),
  }));
}

export function usePullInbox(enabled: boolean) {
  const saved = useQuery({ ...api.inbox.queryOptions({ saved: true }), enabled, ...snapshot });
  const live = useQuery({ ...api.inbox.queryOptions({ saved: false }), enabled, ...refresh, refetchInterval: 120000 });
  const latest = saved.dataUpdatedAt > live.dataUpdatedAt && saved.data?.viewer !== live.data?.viewer ? saved.data : live.data ?? saved.data;
  return { ...live, data: latest };
}

/** The pull requests this chat or agent made. */
export function useOwnPulls(owner: PullOwner | undefined, enabled: boolean) {
  return useQuery({ ...api.own.queryOptions(owner ?? { sessionId: '' }), enabled: enabled && !!owner, ...refresh, staleTime: 15_000 });
}

export function usePullDetail({ repo, number }: PrRef, enabled: boolean, viewer?: string) {
  const qc = useQueryClient();
  const saved = useQuery({ ...api.pull.queryOptions({ repo, number, viewer, saved: true }), enabled, ...snapshot });
  const live = useQuery({
    ...api.pull.queryOptions({ repo, number, viewer, saved: false }), enabled, ...refresh,
    refetchInterval: query => {
      const pr = query.state.data?.pull;
      if (!pr || pr.state !== 'OPEN') return false;
      return pr.checks === 'PENDING' || pr.checks === 'EXPECTED' || pr.runs.some(r => r.state === 'pending') ? 30000 : 120000;
    },
  });
  const data = live.data ?? saved.data;
  const changed = live.error?.message.includes('GitHub account changed') || saved.error?.message.includes('GitHub account changed');
  return { ...live, data: changed || data?.viewer !== viewer ? undefined : data, saved: !live.data || !!live.error,
    refresh: () => {
      void live.refetch();
      void qc.invalidateQueries(api.comments.pathFilter());
    },
  };
}

export function revision({ viewer, pull }: ReviewDetail) {
  const { repo, number, headSha, baseSha, base } = pull;
  return { viewer, repo, number, headSha, baseSha, base };
}

export function useDiscussion(detail: ReviewDetail, enabled: boolean) {
  return useQuery({ ...api.comments.queryOptions(revision(detail)), ...refresh, enabled, refetchInterval: 60000 });
}

export function usePullFiles(detail: ReviewDetail) {
  return useQuery({ ...api.files.queryOptions(revision(detail)), staleTime: Infinity, retry: false });
}

export function usePullFile(detail: ReviewDetail, path: string) {
  return useQuery({ ...api.file.queryOptions({ ...revision(detail), path }), staleTime: Infinity, gcTime: 60000, retry: false });
}

export function refreshCodeReview(qc: QueryClient) {
  void qc.invalidateQueries(api.attached.pathFilter());
  void qc.invalidateQueries(api.own.pathFilter());
  void qc.invalidateQueries(api.inbox.pathFilter());
  void qc.invalidateQueries(api.pull.pathFilter());
  void qc.invalidateQueries(api.comments.pathFilter());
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

/** Who can be asked to review and the repository's labels, read when a picker opens. */
export function usePullOptions(detail: ReviewDetail, enabled: boolean) {
  const { repo, number } = detail.pull;
  return useQuery({ ...api.options.queryOptions({ repo, number, viewer: detail.viewer }), enabled, staleTime: 5 * 60_000, retry: false });
}

export function useEditPull() {
  const qc = useQueryClient();
  return useMutation(api.edit.mutationOptions({ retry: false, onSettled: () => refreshCodeReview(qc) }));
}
