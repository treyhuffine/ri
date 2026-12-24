'use client';

import { Undo2 } from 'lucide-react';
import { InlineAction } from '@/components/system/inline-action';
import { useTurnChangesContext } from './context';
import { RestoreTrouble } from './restore-trouble';
import { conversationLine, restoreLine } from './words';

/** Where files went back, in the chat's own order. The event has the restore's id, and the restore says how it went. */
export function RestoreEvent({ restoreId }: { restoreId: string }) {
  const { sessionId, list, openRestore } = useTurnChangesContext();
  const restore = list?.restores.find((each) => each.id === restoreId);
  if (restore?.state === 'needs_attention') return <div className="my-1"><RestoreTrouble sessionId={sessionId} restore={restore} /></div>;
  const undone = list?.restores.some((each) => each.undoes === restoreId && each.state === 'done');
  const conversation = restore && conversationLine(restore);
  return (
    <div data-restore={restoreId} className="my-1 text-[11px] text-muted-foreground">
      <div className="flex items-center gap-2">
        <div className="h-px flex-1 bg-border/60" />
        <span className="inline-flex min-w-0 flex-wrap items-center justify-center gap-x-1.5 text-center">
          <Undo2 size={11} className="flex-shrink-0" />
          <span>{restore ? restoreLine(restore, list?.turns.find((turn) => turn.id === restore.turnId)?.startedAt ?? null) : 'Files were restored'}</span>
          {undone && <span className="text-muted-foreground/70">Undone</span>}
          {restore?.canUndo && list?.canRestore && <InlineAction type="button" appearance="link" onClick={() => openRestore({ undoes: restoreId })}>Undo</InlineAction>}
        </span>
        <div className="h-px flex-1 bg-border/60" />
      </div>
      {conversation && <p className="mt-0.5 text-center text-muted-foreground/80">{conversation}</p>}
    </div>
  );
}
