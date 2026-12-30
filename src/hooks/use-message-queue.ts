'use client';

import { useCallback } from 'react';
/**
 * A chat's message queue on the client (docs/message-queue.md), with the
 * messages waiting for a time and any usage limit the chat waits out
 * (docs/send-later.md). The home owns the queue and sends from it, so these
 * hooks only show it and ask for changes. The session stream's `queue` frames
 * keep it current on every screen. Adding, removing and sending now are
 * optimistic: the strip changes on the click, and goes back with a toast if
 * the home refuses.
 */
import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { uuidv7 } from 'uuidv7';
import type { Attachment } from '@/db/types';
import { apiErrorText } from '@/lib/api/client';
import { flushConnectedContext } from '@/lib/client/mcp-app-context';
import { useScratchpadCopy } from '@/hooks/use-scratchpad';
import { isScratchpadChangedRefusal, padCopyFields } from '@/lib/client/workstream-pad-savers';
import { withRunningStatus, type SessionRuntimeStatus } from '@/lib/executor/runtime-status';
import { trpc, trpcClient } from '@/lib/trpc/client';
import type { RouterOutputs } from '@/lib/trpc/router';

export type QueueSnapshot = RouterOutputs['messageQueue']['list'];
export type QueuedMessage = QueueSnapshot['messages'][number];
/** The usage limit a chat waits out, as its limit line and message box show it. */
export type ChatLimit = NonNullable<QueueSnapshot['limit']>;

const EMPTY_QUEUE: QueueSnapshot = { messages: [], limit: null };

export function messageQueueKey(sessionId: string) {
  return trpc.messageQueue.list.queryKey({ sessionId });
}

/** The chat's queue in the order it goes, and the usage limit it waits out. */
export function useMessageQueue(sessionId: string | null, enabled = true) {
  return useQuery({
    queryKey: messageQueueKey(sessionId ?? ''),
    queryFn: ({ signal }) => trpcClient.messageQueue.list.query({ sessionId: sessionId! }, { signal }),
    enabled: !!sessionId && enabled,
    // The stream's `queue` frames keep it current.
    staleTime: 60_000,
  });
}

/**
 * What already arrived in the chat by time, for Send later's History. Read
 * when History opens, and again each time, since it changes only as timed
 * messages go.
 */
export function useTimedHistory(sessionId: string | null) {
  return useQuery({
    queryKey: trpc.messageQueue.history.queryKey({ sessionId: sessionId ?? '' }),
    queryFn: ({ signal }) => trpcClient.messageQueue.history.query({ sessionId: sessionId! }, { signal }),
    enabled: !!sessionId,
    staleTime: 0,
  });
}

/**
 * The order the home sends in: what waits out a usage limit first, then
 * messages queued behind the turn, oldest first, then the rest by time.
 */
export function queueOrder(a: QueuedMessage, b: QueuedMessage): number {
  if (a.waitsForLimit !== b.waitsForLimit) return a.waitsForLimit ? -1 : 1;
  if (!a.sendAt !== !b.sendAt) return a.sendAt ? 1 : -1;
  if (a.sendAt && b.sendAt && a.sendAt !== b.sendAt) return a.sendAt.localeCompare(b.sendAt);
  return a.id.localeCompare(b.id);
}

function patchQueue(qc: QueryClient, sessionId: string, patch: (queue: QueuedMessage[]) => QueuedMessage[]) {
  qc.setQueryData<QueueSnapshot>(messageQueueKey(sessionId), (prev) => {
    const current = prev ?? EMPTY_QUEUE;
    return { ...current, messages: patch(current.messages) };
  });
}

/** When the usage limit a chat waits out is over, as its queue has it: the wait's own time, or the reset. */
export function limitWaitUntil(queue: QueueSnapshot | undefined): string | null {
  if (!queue?.limit) return null;
  return queue.messages.find((message) => message.waitsForLimit && message.sendAt)?.sendAt ?? queue.limit.resumeAt;
}

/** Put the message back where it was, unless the stream has moved past it. */
function restore(qc: QueryClient, sessionId: string, message: QueuedMessage) {
  patchQueue(qc, sessionId, (queue) => queue.some((item) => item.id === message.id)
    ? queue
    : [...queue, message].sort(queueOrder));
}

export interface QueueInput {
  content: string;
  attachments?: Attachment[];
  /** The composer's document, so Edit can put the message back with its chips. */
  draft: Record<string, unknown> | null;
  /** Send it at once: ⌘Enter on a harness that can't take a message mid-turn. */
  sendNow?: boolean;
  /** Send later: when the home sends it. */
  sendAt?: string;
}

/** Add a message to the end of the queue. */
export function useQueueMessage(sessionId: string) {
  const qc = useQueryClient();
  const copyPad = useScratchpadCopy(sessionId);
  const mutation = useMutation({
    // The composer clears on queue and restores only on failure, so until the
    // home acknowledges it this request holds the only copy of the message.
    meta: { carriesInput: true },
    mutationFn: async ({ id, ...input }: QueueInput & { id: string; scratchpad?: string; scratchpadVersion?: string }) => trpcClient.messageQueue.add.mutate({
      sessionId,
      id,
      content: input.content,
      attachments: input.attachments ?? [],
      draft: input.draft,
      connectedAppContext: await flushConnectedContext(sessionId),
      sendNow: input.sendNow,
      sendAt: input.sendAt,
      scratchpad: input.scratchpad,
      scratchpadVersion: input.scratchpadVersion,
    }),
    onMutate: async (input) => {
      await qc.cancelQueries({ queryKey: messageQueueKey(sessionId) });
      const optimistic: QueuedMessage = {
        id: input.id, content: input.content, attachments: input.attachments ?? [], draft: input.draft, createdAt: new Date().toISOString(),
        sendAt: input.sendAt ?? null, automatic: false, waitsForLimit: false,
      };
      if (!input.sendNow) patchQueue(qc, sessionId, (queue) => queue.some((item) => item.id === input.id) ? queue : [...queue, optimistic].sort(queueOrder));
      else qc.setQueryData<SessionRuntimeStatus>(trpc.sessions.runtimeStatusGet.queryKey({ params: { id: sessionId } }), (prev) => withRunningStatus(prev, true));
    },
    onError: (error, input) => {
      patchQueue(qc, sessionId, (queue) => queue.filter((item) => item.id !== input.id));
      // Refused as out of date: reload the pad so the next press takes it as it is.
      if (isScratchpadChangedRefusal(error)) void qc.invalidateQueries({ queryKey: trpc.executions.scratchpadGet.pathKey() });
      toast.error(input.sendNow ? "Couldn't send that message" : input.sendAt ? "Couldn't schedule that message" : "Couldn't queue that message", { description: apiErrorText(error) });
    },
    onSettled: () => { void qc.invalidateQueries({ queryKey: messageQueueKey(sessionId) }); },
  });
  // What `@scratchpad` shares is taken here, as Queue (or Send later) is
  // pressed, before anything waits. The Home keeps it with the queued
  // message, so writing in the pad while it waits isn't shared.
  const { mutate: rawMutate, mutateAsync: rawMutateAsync } = mutation;
  const mutate = useCallback((input: QueueInput & { id: string }, options?: Parameters<typeof rawMutate>[1]) => {
    rawMutate({ ...input, ...padCopyFields(copyPad(input.content)) }, options);
  }, [copyPad, rawMutate]);
  const mutateAsync = useCallback((input: QueueInput & { id: string }, options?: Parameters<typeof rawMutateAsync>[1]) => {
    return rawMutateAsync({ ...input, ...padCopyFields(copyPad(input.content)) }, options);
  }, [copyPad, rawMutateAsync]);
  return { ...mutation, mutate, mutateAsync };
}

/** Mint the message's id once, so a retried add finds the first. */
export function queueInput(input: QueueInput): QueueInput & { id: string } {
  return { ...input, id: uuidv7() };
}

/** Take a message out of the queue: deleted, or back in the composer to edit. */
export function useRemoveQueuedMessage(sessionId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (message: QueuedMessage) => trpcClient.messageQueue.remove.mutate({ sessionId, id: message.id }),
    onMutate: async (message) => {
      await qc.cancelQueries({ queryKey: messageQueueKey(sessionId) });
      patchQueue(qc, sessionId, (queue) => queue.filter((item) => item.id !== message.id));
    },
    onError: (error, message) => {
      restore(qc, sessionId, message);
      toast.error("Couldn't change the queue", { description: apiErrorText(error) });
    },
  });
}

/** Send a queued message now, ahead of the rest. */
export function useSendQueuedNow(sessionId: string) {
  const qc = useQueryClient();
  const runtimeKey = trpc.sessions.runtimeStatusGet.queryKey({ params: { id: sessionId } });
  return useMutation({
    mutationFn: (message: QueuedMessage) => trpcClient.messageQueue.sendNow.mutate({ sessionId, id: message.id }),
    onMutate: async (message) => {
      await qc.cancelQueries({ queryKey: messageQueueKey(sessionId) });
      patchQueue(qc, sessionId, (queue) => queue.filter((item) => item.id !== message.id));
      qc.setQueryData<SessionRuntimeStatus>(runtimeKey, (prev) => withRunningStatus(prev, true));
    },
    onError: (error, message) => {
      restore(qc, sessionId, message);
      void qc.invalidateQueries({ queryKey: runtimeKey });
      toast.error("Couldn't send that message", { description: apiErrorText(error) });
    },
  });
}

/** Move a queued message to another time. */
export function useRescheduleQueued(sessionId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ message, sendAt }: { message: QueuedMessage; sendAt: string }) =>
      trpcClient.messageQueue.reschedule.mutate({ sessionId, id: message.id, sendAt }),
    onMutate: async ({ message, sendAt }) => {
      await qc.cancelQueries({ queryKey: messageQueueKey(sessionId) });
      patchQueue(qc, sessionId, (queue) => queue.map((item) => item.id === message.id ? { ...item, sendAt } : item).sort(queueOrder));
    },
    onError: (error, { message }) => {
      patchQueue(qc, sessionId, (queue) => queue.map((item) => item.id === message.id ? message : item).sort(queueOrder));
      toast.error("Couldn't change when it sends", { description: apiErrorText(error) });
    },
  });
}

/**
 * The usage-limit line's checkbox, "Continue when it resets". `at` is the
 * time the person picked when the provider didn't say when it resets.
 */
export function useSetLimitAutoContinue(sessionId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ on, at }: { on: boolean; at?: string }) => trpcClient.messageQueue.setLimitAutoContinue.mutate({ sessionId, on, at }),
    onMutate: async ({ on }) => {
      await qc.cancelQueries({ queryKey: messageQueueKey(sessionId) });
      const previous = qc.getQueryData<QueueSnapshot>(messageQueueKey(sessionId));
      if (!on) patchQueue(qc, sessionId, (queue) => queue.filter((item) => !(item.waitsForLimit && item.automatic)));
      return { previous };
    },
    onSuccess: (snapshot) => { qc.setQueryData(messageQueueKey(sessionId), snapshot); },
    onError: (error, _input, context) => {
      if (context?.previous) qc.setQueryData(messageQueueKey(sessionId), context.previous);
      toast.error("Couldn't change that", { description: apiErrorText(error) });
    },
  });
}

/** The usage-limit line's Continue, once the reset has passed. */
export function useContinueAfterLimit(sessionId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => trpcClient.messageQueue.continueAfterLimit.mutate({ sessionId }),
    onSuccess: (snapshot) => { qc.setQueryData(messageQueueKey(sessionId), snapshot); },
    onError: (error) => toast.error("Couldn't continue the chat", { description: apiErrorText(error) }),
  });
}
