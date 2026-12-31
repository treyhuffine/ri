'use client';

import { useEffect, useState } from 'react';
import { hashKey, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { uuidv7 } from 'uuidv7';
import { RAIL_KEY, useMarkSessionRead } from '@/hooks/use-workspaces';
import { apiErrorText } from '@/lib/api/client';
import { sessionsApi } from '@/lib/api/sessions';
import { invalidateWorkspaceViews } from '@/lib/query/work-view-invalidation';
import { trpc } from '@/lib/trpc/client';
import type { SentFrom } from '@/lib/sessions/sent-from';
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
  const chatKey = trpc.sessions.boardCardGet.queryKey({ params: { id: chatId } });
  return useQuery({
    queryKey: [...chatKey, moved],
    queryFn: ({ signal }) => sessionsApi.boardCard(chatId, { signal }),
    enabled,
    // What it had stays up while it's read again, but never another chat's: its buttons send to this one.
    placeholderData: (previous, query) => (query && hashKey(query.queryKey.slice(0, -1)) === hashKey(chatKey) ? previous : undefined),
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
 * behind in a transcript nobody has open. Retrying the same words to the same
 * ask keeps the same message ID, through a reload too, so a send that did land
 * is never sent twice. Once it has landed, its draft is gone, whether or not
 * its box is still on screen.
 */
export function useCardReply(sentFrom: SentFrom = 'board_card') {
  const qc = useQueryClient();
  const markRead = useMarkSessionRead();
  return useMutation({
    // Typed words the Home doesn't have yet.
    meta: { carriesInput: true },
    // Everything it needs is in what it's called with: a send that waits for the connection outlives what its card was about.
    mutationFn: ({ chatId, text, to }: CardReply) => {
      const id = attemptAt(chatId, { text, to }) ?? uuidv7();
      keep(ATTEMPT_KEY + chatId, JSON.stringify({ text, to, id }));
      return sessionsApi.sendMessage(chatId, text, { eventId: id, sentFrom });
    },
    onSuccess: (_sent, { chatId, text, to }) => {
      if (attemptAt(chatId, { text, to })) keep(ATTEMPT_KEY + chatId, null);
      if (kept(DRAFT_KEY + chatId)?.trim() === text) keep(DRAFT_KEY + chatId, null);
      markRead.mutate(chatId);
      void qc.invalidateQueries({ queryKey: ['session', chatId] });
      void qc.invalidateQueries({ queryKey: RAIL_KEY });
      invalidateWorkspaceViews(qc);
    },
    onError: (error) => { toast.error("Couldn't send your reply", { description: apiErrorText(error) }); },
  });
}

interface CardReply {
  chatId: string;
  text: string;
  /** What it answers (`askedAt`): "Yes" to the next question is a new message. */
  to: string;
}

const DRAFT_KEY = 'ri.board.reply.';
/** The last send that hasn't been heard back about, and the ID it went with. */
const ATTEMPT_KEY = 'ri.board.attempt.';

function kept(key: string): string | null {
  try { return window.sessionStorage.getItem(key); } catch { return null; }
}
function keep(key: string, value: string | null) {
  try {
    if (value) window.sessionStorage.setItem(key, value);
    else window.sessionStorage.removeItem(key);
  } catch { /* Storage is unavailable: the words hold while the card is on screen. */ }
}
function attemptAt(chatId: string, { text, to }: Omit<CardReply, 'chatId'>): string | null {
  try {
    const attempt = JSON.parse(kept(ATTEMPT_KEY + chatId) ?? 'null') as { text: string; to: string; id: string } | null;
    return attempt?.text === text && attempt.to === to ? attempt.id : null;
  } catch { return null; }
}

/** A reply being typed on a card, for one chat (key its box by it). A card off the screen or behind a reload keeps its words. */
export function useCardDraft(chatId: string): [string, (text: string) => void] {
  const [text, setText] = useState(() => kept(DRAFT_KEY + chatId) ?? '');
  useEffect(() => { keep(DRAFT_KEY + chatId, text); }, [chatId, text]);
  return [text, setText];
}
