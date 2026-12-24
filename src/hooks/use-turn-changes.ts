'use client';

/**
 * What each of a chat's turns changed, and putting files back
 * (docs/turn-changes-and-restore.md). The home owns the records and the
 * device with the files does the work, so these hooks only show and ask. The
 * session stream's `turn_changes` frames say when to look again.
 */

import { keepPreviousData, useMutation, useQuery, type QueryClient, type UseMutationOptions } from '@tanstack/react-query';
import { trpc, trpcClient } from '@/lib/trpc/client';
import type { RouterInputs, RouterOutputs } from '@/lib/trpc/router';

export type RestoreAim = RouterInputs['turnChanges']['preview']['aim'];
export type RestoreRequestInput = RouterInputs['turnChanges']['restore'];
export type RestoreAnswer = RouterOutputs['turnChanges']['restore'];

/** Every page of the list for one chat, whatever its length. */
export function invalidateTurnChanges(queryClient: QueryClient, sessionId: string): void {
  void queryClient.invalidateQueries({
    ...trpc.turnChanges.list.pathFilter(),
    predicate: ({ queryKey }) => (queryKey[1] as { input?: { sessionId?: string } } | undefined)?.input?.sessionId === sessionId,
  });
}

const PAGE = 50;

/** Asked for in steps, so a chat that grows by a message doesn't ask again each time. */
export function turnChangesLimit(loadedMessages: number): number {
  return Math.min(1000, Math.ceil((loadedMessages + 10) / PAGE) * PAGE);
}

/** The latest turns of a chat that works in folders of its own. `loadedMessages` is how much of it is on screen. */
export function useTurnChanges(sessionId: string, enabled: boolean, loadedMessages: number) {
  const input = { sessionId, limit: turnChangesLimit(loadedMessages) };
  return useQuery({
    queryKey: trpc.turnChanges.list.queryKey(input),
    queryFn: ({ signal }) => trpcClient.turnChanges.list.query(input, { signal }),
    enabled,
    placeholderData: keepPreviousData,
    staleTime: 60_000,
    // How a restore ended is asked for again when nobody could say yet.
    refetchInterval: (query) => (query.state.data?.restores.some(({ state }) => state === null || state === 'applying') ? 5_000 : false),
  });
}

// A finished turn's pictures never change, so what they say doesn't either.
const FIXED = { staleTime: Infinity, retry: false, refetchOnWindowFocus: false } as const;

export function useTurnFiles(sessionId: string, turnId: string, unit: string, enabled: boolean) {
  const input = { sessionId, turnId, unit };
  return useQuery({ ...FIXED, queryKey: trpc.turnChanges.files.queryKey(input), queryFn: ({ signal }) => trpcClient.turnChanges.files.query(input, { signal }), enabled });
}

export function useTurnFile(input: RouterInputs['turnChanges']['file']) {
  return useQuery({ ...FIXED, queryKey: trpc.turnChanges.file.queryKey(input), queryFn: ({ signal }) => trpcClient.turnChanges.file.query(input, { signal }) });
}

export function useRestoreFile(input: RouterInputs['turnChanges']['previewFile']) {
  return useQuery({ ...FIXED, queryKey: trpc.turnChanges.previewFile.queryKey(input), queryFn: ({ signal }) => trpcClient.turnChanges.previewFile.query(input, { signal }) });
}

/**
 * What a restore would do to the files as they are right now. Read each time
 * the dialog opens, and never kept: `visit` is different every time, so an
 * earlier answer can't be shown or agreed to again.
 */
export function useRestorePreview(sessionId: string, aim: RestoreAim, visit: number) {
  return useQuery({
    queryKey: ['restore-preview', sessionId, aim, visit],
    queryFn: () => trpcClient.turnChanges.preview.mutate({ sessionId, aim }),
    staleTime: Infinity, gcTime: 0, retry: false, refetchOnWindowFocus: false, refetchOnReconnect: false,
  });
}

/** The home does the work and finishes it whether or not this screen is still open, and `after` hears of it either way. */
export function useRestore(after: Pick<UseMutationOptions<RestoreAnswer, Error, RestoreRequestInput>, 'onSuccess' | 'onError' | 'onSettled'>) {
  return useMutation({ ...after, mutationFn: (input: RestoreRequestInput) => trpcClient.turnChanges.restore.mutate(input) });
}

export function useSettleRestore() {
  return useMutation({ mutationFn: (input: RouterInputs['turnChanges']['settle']) => trpcClient.turnChanges.settle.mutate(input) });
}
