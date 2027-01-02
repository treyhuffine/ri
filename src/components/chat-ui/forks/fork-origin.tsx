'use client';

import { Pencil, Split } from 'lucide-react';
import { ChatMessageLink } from '@/components/chat-ui/messages/chat-message-link';
import { TurnChangesProvider } from '@/components/chat-ui/turn-changes/context';
import { Button } from '@/components/system/button';
import { useTurnChanges } from '@/hooks/use-turn-changes';
import type { ForkedFrom } from '@/lib/forks/types';
import { FilesOffer, FORK_TURNS } from './files-offer';

const WORDS = {
  changed: 'The files are as they are now, with changes made after this point.',
  restore: 'Restore files to this point',
  restored: 'The files are back to how they were at this point.',
};

/**
 * Between the messages a fork starts with and its own: the chat it's from
 * and, until the fork's first message, what to do about the files. They're as
 * they are now, which the conversation above may not know about. A chat's
 * earlier version stands on the same messages, and says whose it is.
 */
export function ForkOrigin({ from, started, problem, onRetry }: { from: ForkedFrom; started: boolean; problem: boolean; onRetry: () => void }) {
  const offer = !started && from.beforeEventId !== null;
  const { data: list } = useTurnChanges(from.sessionId, offer, FORK_TURNS);
  return (
    <div data-slot="fork-origin" className="flex min-w-0 flex-col items-center gap-2 py-2">
      <div className="flex w-full min-w-0 items-center gap-3">
        <span className="h-px flex-1 bg-border" aria-hidden />
        <span className="flex min-w-0 max-w-[80%] items-center gap-1.5 text-[11px] text-muted-foreground">
          {from.replaced ? <Pencil size={11} className="shrink-0" aria-hidden /> : <Split size={11} className="shrink-0" aria-hidden />}
          <ChatMessageLink sessionId={from.sessionId} eventId={from.beforeEventId ?? from.history?.throughEventId} label={from.replaced ? 'Earlier version of' : 'Forked from'} direction="outgoing" compact />
        </span>
        <span className="h-px flex-1 bg-border" aria-hidden />
      </div>
      {problem && <p className="flex items-center gap-2 text-[11.5px] text-muted-foreground">The earlier messages couldn&apos;t be loaded.<Button type="button" size="xs" variant="secondary" onClick={onRetry}>Try again</Button></p>}
      {offer && <TurnChangesProvider sessionId={from.sessionId} list={list}><FilesOffer beforeEventId={from.beforeEventId!} list={list} words={WORDS} className="justify-center" /></TurnChangesProvider>}
    </div>
  );
}
