'use client';

import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { uuidv7 } from 'uuidv7';
import { removeDraft } from '@/components/chat/editor/draft-storage';
import { editKey } from '@/components/chat-ui/forks/edited-draft';
import { useHomeDocumentScope } from '@/components/home/home-context';
import type { Attachment } from '@/db/types';
import { sentMessage, useNewExecutionChat } from '@/hooks/use-execution';
import { useScratchpadCopy } from '@/hooks/use-scratchpad';
import { apiErrorText } from '@/lib/api/client';
import { compareTranscriptEvents, type ChatEventDTO } from '@/lib/api/dto/chat-event';
import { sessionsApi } from '@/lib/api/sessions';
import { padCopyFields } from '@/lib/client/workstream-pad-savers';
import { withRunningStatus, type SessionRuntimeStatus } from '@/lib/executor/runtime-status';
import { chatEventsKey, dropReplaced, pendingEditKey, type PendingEdit } from '@/lib/query/chat-edits';
import { trpc } from '@/lib/trpc/client';

export interface ChangedMessage {
  text: string;
  attachments: Attachment[];
}

/**
 * Going back to one of a chat's messages (docs/forking-chats.md). `open`
 * shows a chat where the caller shows them.
 */
export function useForkChat(sessionId: string, open: (chatId: string) => void) {
  const client = useQueryClient();
  const scope = useHomeDocumentScope();
  const copyPad = useScratchpadCopy(sessionId);
  const newChat = useNewExecutionChat(sessionId);
  const eventsKey = chatEventsKey(sessionId);
  const runtimeKey = trpc.sessions.runtimeStatusGet.queryKey({ params: { id: sessionId } });

  /** Show the chat as it's saved. A message that wasn't changed is back where it was, still open with the new words. */
  const settle = () => {
    client.setQueryData(pendingEditKey(sessionId), null);
    void client.invalidateQueries({ queryKey: runtimeKey });
  };
  const change = useMutation<ChatEventDTO, Error, PendingEdit & { copy: ReturnType<typeof copyPad> }>({
    meta: { carriesInput: true },
    mutationFn: ({ replaces, row, copy }) => sessionsApi.sendMessage(sessionId, row.content ?? '', {
      attachments: row.attachments ?? [], eventId: row.id, replaces, ...padCopyFields(copy),
    }),
    onSuccess: async (sent, { replaces, inherited }) => {
      const events = client.getQueryData<ChatEventDTO[]>(eventsKey) ?? [];
      dropReplaced(client, sessionId, { messageId: sent.id, fromId: inherited ? events[0]?.id ?? null : replaces });
      client.setQueryData<ChatEventDTO[]>(eventsKey, (all) => [...(all ?? []).filter((event) => event.id !== sent.id), sent].sort(compareTranscriptEvents));
      client.setQueryData<SessionRuntimeStatus>(runtimeKey, (prev) => withRunningStatus(prev, true));
      removeDraft(editKey(replaces), scope);
      // The messages a fork starts with are read again before the change stops being drawn over them.
      if (inherited) await client.invalidateQueries({ queryKey: trpc.forks.history.pathKey() });
      settle();
    },
    onError: (error, { replaces, row }) => {
      settle();
      // Only the answer was lost: the change is made, and its own frames said so.
      if (client.getQueryData<ChatEventDTO[]>(eventsKey)?.some((event) => event.id === row.id)) return removeDraft(editKey(replaces), scope);
      void client.invalidateQueries({ queryKey: eventsKey });
      toast.error("Couldn't change your message", { description: apiErrorText(error) });
    },
  });

  /** Go on from after one of the agent's replies, in a new tab with nothing said yet. */
  const fork = (eventId: string) => {
    newChat.mutateAsync({ fork: { eventId, edit: false } }).then((r) => open(r.session.id)).catch(() => { });
  };

  /**
   * Put one of the person's messages in other words, here. The chat goes on
   * from it, as if it had been sent that way.
   */
  const edit = ({ id, sessionId: from }: Pick<ChatEventDTO, 'id' | 'sessionId'>, message: ChangedMessage) => {
    if (client.getQueryData(pendingEditKey(sessionId))) return;
    const pending: PendingEdit = { replaces: id, inherited: from !== sessionId, row: sentMessage(sessionId, uuidv7(), message.text, message.attachments) };
    client.setQueryData<PendingEdit>(pendingEditKey(sessionId), pending);
    // What `@scratchpad` shares is the pad as Send is pressed.
    change.mutate({ ...pending, copy: copyPad(message.text) });
  };

  return { fork, edit, isPending: newChat.isPending || change.isPending };
}
