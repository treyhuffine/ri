'use client';

import { Split, Undo2 } from 'lucide-react';
import { ChatMessageLink } from '@/components/chat-ui/messages/chat-message-link';
import { TurnChangesProvider, useTurnChangesContext } from '@/components/chat-ui/turn-changes/context';
import { restorePoint } from '@/components/chat-ui/turn-changes/picture-turn';
import { Button } from '@/components/system/button';
import { useTurnChanges } from '@/hooks/use-turn-changes';
import type { ForkedFrom } from '@/lib/forks/types';
import type { TurnChangesList, TurnChangesView } from '@/lib/turn-changes/view';

/** Turns looked through for the one to go back to. Further back, the files are left to the original chat. */
const TURNS = 200;

/**
 * Between the messages a fork starts with and its own: the chat it's from
 * and, until the fork's first message, what to do about the files. They're as
 * they are now, which the conversation above may not know about.
 */
export function ForkOrigin({ from, started, problem, onRetry }: { from: ForkedFrom; started: boolean; problem: boolean; onRetry: () => void }) {
  const offer = !started && from.beforeEventId !== null;
  const { data: list } = useTurnChanges(from.sessionId, offer, TURNS);
  return (
    <div data-slot="fork-origin" className="flex min-w-0 flex-col items-center gap-2 py-2">
      <div className="flex w-full min-w-0 items-center gap-3">
        <span className="h-px flex-1 bg-border" aria-hidden />
        <span className="flex min-w-0 max-w-[80%] items-center gap-1.5 text-[11px] text-muted-foreground">
          <Split size={11} className="shrink-0" aria-hidden />
          <ChatMessageLink sessionId={from.sessionId} eventId={from.beforeEventId ?? from.history?.throughEventId} label="Forked from" direction="outgoing" compact />
        </span>
        <span className="h-px flex-1 bg-border" aria-hidden />
      </div>
      {problem && <p className="flex items-center gap-2 text-[11.5px] text-muted-foreground">The earlier messages couldn&apos;t be loaded.<Button type="button" size="xs" variant="secondary" onClick={onRetry}>Try again</Button></p>}
      {offer && <TurnChangesProvider sessionId={from.sessionId} list={list}><FilesOffer beforeEventId={from.beforeEventId!} list={list} /></TurnChangesProvider>}
    </div>
  );
}

const changedFiles = (turn: TurnChangesView) => turn.folders.some((folder) => (folder.changes?.files ?? 0) > 0);

function FilesOffer({ beforeEventId, list }: { beforeEventId: string; list: TurnChangesList | undefined }) {
  const { openRestore } = useTurnChangesContext();
  const at = list?.turns.findIndex((turn) => turn.messages.includes(beforeEventId)) ?? -1;
  // Newest first, so everything up to that turn came after this point.
  if (at < 0 || !list!.turns.slice(0, at + 1).some(changedFiles)) return null;
  const point = list!.canRestore ? restorePoint(list, list!.turns[at]!) : null;
  const restored = point && list!.restores.find((each) => each.turnId === point.id && each.canUndo);
  const back = restored && !list!.turns.some((turn) => turn.startedAt > restored.at && changedFiles(turn));
  return (
    <div className="flex max-w-full flex-wrap items-center justify-center gap-x-2 gap-y-1.5 text-[11.5px] text-muted-foreground">
      <span>{back ? 'The files are back to how they were at this point.' : 'The files are as they are now, with changes made after this point.'}</span>
      {back && <Button type="button" size="xs" variant="ghost" onClick={() => openRestore({ undoes: restored.id })}>Undo</Button>}
      {point && !back && <Button type="button" size="xs" variant="secondary" onClick={() => openRestore({ turnId: point.id })}><Undo2 size={12} />Restore files to this point</Button>}
    </div>
  );
}
