'use client';

/**
 * Send to chat, for a note or a task: the window a chat message uses
 * (`send-to-chat.tsx`), with the record going along as its link. It's an
 * ordinary message from the person, the one they'd get by writing it in that
 * chat's box and picking the record with @: the agent gets the record's text,
 * the transcript shows its chip, and the record lists the chat among those
 * that mention it.
 */
import { useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { uuidv7 } from 'uuidv7';
import { Dialog } from '@/components/system/dialog';
import { messageDraft } from '@/components/chat-ui/forks/edited-draft';
import { renderEntityLinkMarkdown, type EntityLinkKind } from '@/components/editor/entity-link-marker';
import { composerSendRoute } from '@/components/executions/composer-send-route';
import { whenAt } from '@/components/chat-ui/queue/send-later-time';
import { useOptionalWorkActivity, useOptionalWorkNavigation } from '@/contexts/work-context';
import { limitWaitUntil, messageQueueKey } from '@/hooks/use-message-queue';
import { useTouchFirst } from '@/hooks/use-touch-first';
import { sessionsApi } from '@/lib/api/sessions';
import { startExecution } from '@/lib/executions/start-execution';
import { worksForHours } from '@/lib/goals/goal';
import { DEFAULT_HARNESS, harnessDefinition } from '@/lib/harness/registry';
import { trpc, trpcClient } from '@/lib/trpc/client';
import { SendToChatWindow, targetTitle, type ChatDestination, type ChatTarget } from './send-to-chat';

export interface ShareableRecord {
  kind: EntityLinkKind;
  id: string;
  title: string | null;
}

/** The person's words, then the record. Words lead, so a command they start with is still one. */
export function recordMessage(record: Pick<ShareableRecord, 'kind' | 'id'>, words: string): string {
  return [words.trim(), renderEntityLinkMarkdown(record.kind, record.id)].filter(Boolean).join('\n\n');
}

/**
 * Send it as that chat's own message box would: into an idle chat now, behind
 * the turn in one that's working or waiting out a usage limit, and into the
 * turn of one that works for hours. Says what it waits for, if it waits.
 */
async function sendToOpenChat(chat: ChatTarget, record: ShareableRecord, content: string, messageId: string): Promise<{ waits: false } | { waits: true; limitUntil: string | null }> {
  const [runtime, queue] = await Promise.all([
    sessionsApi.runtimeStatus(chat.id),
    trpcClient.messageQueue.list.query({ sessionId: chat.id }),
  ]);
  const waitUntil = limitWaitUntil(queue);
  const limited = !!waitUntil && Date.parse(waitUntil) > Date.now();
  const route = composerSendRoute({
    working: runtime.running,
    limited,
    queueAvailable: true,
    takesMessagesMidTurn: harnessDefinition(chat.harness ?? DEFAULT_HARNESS).maximumCapabilities.concurrentSend,
    persistent: runtime.running && worksForHours(await sessionsApi.get(chat.id)),
  }, 'auto');
  if (route === 'send') {
    await sessionsApi.sendMessage(chat.id, content, { eventId: messageId });
    return { waits: false };
  }
  await trpcClient.messageQueue.add.mutate({
    sessionId: chat.id,
    id: messageId,
    content,
    // Edit in that chat's queue puts the record back as its chip.
    draft: messageDraft(content, [], new Map([[`${record.kind}:${record.id}`, { title: record.title }]])),
  });
  return { waits: true, limitUntil: limited ? waitUntil : null };
}

export function SendRecordToChat({ record, onClose }: { record: ShareableRecord; onClose: () => void }) {
  const qc = useQueryClient();
  const navigation = useOptionalWorkNavigation();
  const onScreenId = useOptionalWorkActivity()?.activeSessionId;
  const touch = useTouchFirst();
  const sending = useRef(false);
  // A menu item opened this, so there's no trigger to give focus back to: the menu's button has it now.
  const [opener] = useState(() => document.activeElement instanceof HTMLElement ? document.activeElement : null);
  // One id per new chat and per message to a chat, so pressing Send again after
  // a failure or a lost answer reaches the same chat and sends the message once.
  const ids = useRef(new Map<string, string>());
  const idFor = (key: string) => {
    const id = ids.current.get(key) ?? uuidv7();
    ids.current.set(key, id);
    return id;
  };

  const open = (chat: { id: string; type?: string; workspaceId?: string | null }) => {
    if (!navigation) window.location.assign(`/?session=${encodeURIComponent(chat.id)}`);
    else if (chat.type === 'coordinator' && navigation.openCurrentChat) navigation.openCurrentChat(chat.workspaceId ?? null);
    else navigation.openExecution(chat.id);
  };

  const send = async (to: ChatDestination, words: string) => {
    const content = recordMessage(record, words);
    if ('launch' in to) {
      const { workspaceId, provider, model, modelVariant, effort, serviceTier, ultracode } = to.launch;
      const sessionId = idFor(JSON.stringify(to.launch));
      const { done } = startExecution(qc, {
        sessionId, workspaceId, harness: provider, model, modelVariant, effort, serviceTier, ultracode,
        // With no words of its own, the chat goes by what it was given.
        label: words.trim() ? null : record.title?.trim() || null,
        message: { content, eventId: idFor(`${sessionId}\n${content}`) },
      });
      // It said why. The window stays, with the words still in it.
      if (!await done) return false;
      toast.success('New chat started', { action: { label: 'Open chat', onClick: () => open({ id: sessionId }) } });
    } else {
      const chat = to.target;
      const outcome = await sendToOpenChat(chat, record, content, idFor(`${chat.id}\n${content}`));
      const action = { label: 'Open chat', onClick: () => open(chat) };
      const name = targetTitle(chat).text;
      if (!outcome.waits) toast.success(`Sent to ${name}`, { action });
      else toast.success(`Waiting in ${name}`, { description: outcome.limitUntil ? `It goes when the usage limit resets, ${whenAt(outcome.limitUntil)}.` : 'It goes when that chat is free.', action });
      void qc.invalidateQueries({ queryKey: outcome.waits ? messageQueueKey(chat.id) : ['session', chat.id] });
    }
    void qc.invalidateQueries({ queryKey: trpc.entities.sessionsGet.queryKey({ query: { type: record.kind, id: record.id } }) });
    return true;
  };

  return <Dialog open onOpenChange={(next) => { if (!next && !sending.current) onClose(); }}>
    <SendToChatWindow
      description={`The agent gets this ${record.kind} with your message. You stay where you are.`}
      wordsLabel="Your message, optional"
      placeholder={record.kind === 'note' ? 'For example, turn this into a plan.' : 'For example, what would it take to finish this?'}
      onScreenId={onScreenId}
      size={touch ? 'touch' : undefined}
      returnFocus={opener}
      onClose={onClose}
      onSendingChange={(next) => { sending.current = next; }}
      send={send}
    />
  </Dialog>;
}
