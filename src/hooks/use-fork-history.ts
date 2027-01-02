'use client';

import { useMemo } from 'react';
import { useInfiniteQuery } from '@tanstack/react-query';
import { CHAT_PAGE_SIZE } from '@/constants/chat';
import type { ChatEventDTO } from '@/lib/api/dto/chat-event';
import type { ForkedFrom } from '@/lib/forks/types';
import { trpc, trpcClient } from '@/lib/trpc/client';
import { usePendingEdit } from './use-execution';

/**
 * The messages a fork starts with (docs/forking-chats.md), above its own and
 * apart from them, so nothing that reads the chat's own events takes them for
 * its work. They come once the chat's own beginning is loaded: with it when
 * the chat is short, else as the person scrolls up to there.
 */
export function useForkHistory(chat: { id: string; forkedFrom: ForkedFrom | null }, own: { loaded: number | undefined; hasOlder: boolean }) {
  const has = !!chat.forkedFrom?.history;
  const input = { sessionId: chat.id, limit: CHAT_PAGE_SIZE };
  const query = useInfiniteQuery({
    queryKey: trpc.forks.history.queryKey(input),
    queryFn: ({ pageParam, signal }) => trpcClient.forks.history.query({ ...input, ...(pageParam ? { before: pageParam } : {}) }, { signal }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (page) => page.before ?? undefined,
    enabled: has && own.loaded !== undefined && own.loaded < CHAT_PAGE_SIZE,
    // What came before the fork never changes, unless the person changes one of these here (`dropReplaced`).
    staleTime: Infinity,
    refetchOnWindowFocus: false,
  });
  const { data, fetchNextPage } = query;
  const edit = usePendingEdit(chat.id);
  const events = useMemo<ChatEventDTO[]>(() => {
    const all = own.hasOlder ? [] : data?.pages.toReversed().flatMap((page) => page.events) ?? [];
    // One of these was just changed, and the chat goes on from there.
    const at = edit?.inherited ? all.findIndex((event) => event.id === edit.replaces) : -1;
    return at < 0 ? all : all.slice(0, at);
  }, [data, own.hasOlder, edit]);
  return {
    events,
    /** The first of them are on their way, with nothing else to wait for. */
    isLoading: has && query.isLoading,
    isLoadingOlder: query.isFetchingNextPage,
    hasOlder: has && own.loaded !== undefined && !query.isError && (data ? query.hasNextPage : !query.isLoading),
    problem: has && query.isError,
    retry: () => void query.refetch(),
    /** The page before, and how many it added. */
    loadOlder: async () => (await fetchNextPage({ throwOnError: true })).data?.pages.at(-1)?.events.length ?? 0,
  };
}
