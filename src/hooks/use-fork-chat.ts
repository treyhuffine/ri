'use client';

import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { uuidv7 } from 'uuidv7';
import type { EditorSnapshot } from '@/components/chat/editor/chat-input-editor';
import { saveChatDraft } from '@/components/chat/editor/draft-storage';
import { useHomeDocumentScope } from '@/components/home/home-context';
import type { Attachment } from '@/db/types';
import { useNewExecutionChat } from '@/hooks/use-execution';
import { useScratchpadCopy } from '@/hooks/use-scratchpad';
import { apiErrorText } from '@/lib/api/client';
import { sessionsApi } from '@/lib/api/sessions';
import { padCopyFields } from '@/lib/client/workstream-pad-savers';
import { withRunningStatus, type SessionRuntimeStatus } from '@/lib/executor/runtime-status';
import { clearStandInTitle, showStandInTitle } from '@/lib/query/stand-in-title';
import { trpc } from '@/lib/trpc/client';

export interface ResentMessage {
  text: string;
  attachments: Attachment[];
  /** The same message as the editor has it, for the new tab's box if it can't be sent. */
  draft: EditorSnapshot | null;
}

/**
 * Go on from one of a chat's messages in a new tab (docs/forking-chats.md).
 * `open` shows a chat where the caller shows them.
 */
export function useForkChat(sessionId: string, open: (chatId: string) => void) {
  const client = useQueryClient();
  const scope = useHomeDocumentScope();
  const copyPad = useScratchpadCopy(sessionId);
  const newChat = useNewExecutionChat(sessionId);

  /** From after one of the agent's replies, with nothing said yet. */
  const fork = (eventId: string) => {
    newChat.mutateAsync({ fork: { eventId, edit: false } }).then((r) => open(r.session.id)).catch(() => { });
  };

  /**
   * From just before one of the person's messages, sending it again with
   * other words. Resolves with how to show the new tab, or null when there is
   * none and the reason was said. Once there is one, the message is in it:
   * sent, or in its box to send from there.
   */
  const resend = async (eventId: string, message: ResentMessage): Promise<(() => void) | null> => {
    // What `@scratchpad` shares is the pad as Send is pressed.
    const copy = copyPad(message.text);
    const started = await newChat.mutateAsync({ fork: { eventId, edit: true } }).catch(() => null);
    if (!started) return null;
    const { id } = started.session;
    const sent = { content: message.text };
    showStandInTitle(client, id, sent, message.attachments);
    try {
      await sessionsApi.sendMessage(id, message.text, { attachments: message.attachments, eventId: uuidv7(), ...padCopyFields(copy) });
      client.setQueryData<SessionRuntimeStatus>(trpc.sessions.runtimeStatusGet.queryKey({ params: { id } }), (prev) => withRunningStatus(prev, true));
    } catch (error) {
      clearStandInTitle(client, id, sent, message.attachments);
      if (message.draft) saveChatDraft(id, message.draft.doc, scope);
      toast.error("Couldn't send your message. It's in the new tab's box.", { description: apiErrorText(error) });
    }
    return () => open(id);
  };

  return { fork, resend, isPending: newChat.isPending };
}
