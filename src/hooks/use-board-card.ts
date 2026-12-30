'use client';

import { useEffect, useRef, useState } from 'react';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { uuidv7 } from 'uuidv7';
import { RAIL_KEY, useMarkSessionRead } from '@/hooks/use-workspaces';
import { apiErrorText } from '@/lib/api/client';
import { sessionsApi } from '@/lib/api/sessions';
import { invalidateWorkspaceViews } from '@/lib/query/work-view-invalidation';
import { trpc } from '@/lib/trpc/client';
import { asksOnlyToMerge } from '@/lib/sessions/turn-status';
import type { WorkItem } from '@/lib/sessions/work-board';
import { latestActivityAt } from '@/lib/utils/session-sort';

/**
 * What a card shows beyond its list row (`sessions.boardCardGet`). Asked for
 * again whenever the chat has moved, which the rail already says, so nothing
 * polls.
 */
export function useBoardCard(item: WorkItem, enabled: boolean) {
  const { row, chatId, turnStatus } = item;
  const moved = row.kind === 'agent'
    ? latestActivityAt(row.item.chat)
    : `${row.session.lastActivityAt ?? row.session.startedAt}|${turnStatus?.at ?? ''}`;
  return useQuery({
    queryKey: [...trpc.sessions.boardCardGet.queryKey({ params: { id: chatId } }), moved],
    queryFn: ({ signal }) => sessionsApi.boardCard(chatId, { signal }),
    enabled,
    placeholderData: keepPreviousData,
    staleTime: Infinity,
    gcTime: 5 * 60_000,
  });
}

/**
 * The pull requests a card's ask is about, where each stands on GitHub. Asked
 * again when you come back to Ri, and every two minutes while one is open:
 * merging it somewhere else is how most of these asks end.
 */
export function useAskPulls({ chatId, turnStatus }: WorkItem, enabled: boolean) {
  const line = turnStatus?.line ?? '';
  return useQuery({
    queryKey: [...trpc.sessions.askPullsGet.queryKey({ params: { id: chatId } }), turnStatus?.at ?? ''],
    queryFn: ({ signal }) => sessionsApi.askPulls(chatId, { signal }),
    enabled: enabled && (/#\d/.test(line) || asksOnlyToMerge(line)),
    staleTime: 30_000,
    refetchInterval: ({ state }) => (state.data?.pulls.some((pull) => pull.state === 'OPEN') ? 120_000 : false),
  });
}

/**
 * Send a reply from a chat's card. The chat isn't loaded here, so the message
 * goes straight to it rather than through its transcript, and nothing is left
 * behind in a transcript nobody has open. A retry of the same words keeps the
 * same message ID, so a send that did land is never sent twice.
 */
export function useCardReply(chatId: string) {
  const qc = useQueryClient();
  const markRead = useMarkSessionRead();
  const attempt = useRef<{ text: string; id: string } | null>(null);
  return useMutation({
    // Typed words the Home doesn't have yet.
    meta: { carriesInput: true },
    mutationFn: (text: string) => {
      if (attempt.current?.text !== text) attempt.current = { text, id: uuidv7() };
      return sessionsApi.sendMessage(chatId, text, { eventId: attempt.current.id, sentFrom: 'board_card' });
    },
    onSuccess: () => {
      attempt.current = null;
      markRead.mutate(chatId);
      void qc.invalidateQueries({ queryKey: ['session', chatId] });
      void qc.invalidateQueries({ queryKey: RAIL_KEY });
      invalidateWorkspaceViews(qc);
    },
    onError: (error) => { toast.error("Couldn't send your reply", { description: apiErrorText(error) }); },
  });
}

const DRAFT_KEY = 'ri.board.reply.';

function savedDraft(chatId: string): string {
  try { return window.sessionStorage.getItem(DRAFT_KEY + chatId) ?? ''; } catch { return ''; }
}

/** A reply being typed on a card. A card off the screen or behind a reload keeps its words. */
export function useCardDraft(chatId: string): [string, (text: string) => void] {
  const [text, setText] = useState(() => savedDraft(chatId));
  useEffect(() => {
    try {
      if (text) window.sessionStorage.setItem(DRAFT_KEY + chatId, text);
      else window.sessionStorage.removeItem(DRAFT_KEY + chatId);
    } catch { /* Storage is unavailable: the words hold while the card is on screen. */ }
  }, [chatId, text]);
  return [text, setText];
}
