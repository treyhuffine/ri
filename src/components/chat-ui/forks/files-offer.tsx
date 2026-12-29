'use client';

import { Undo2 } from 'lucide-react';
import { useTurnChangesContext } from '@/components/chat-ui/turn-changes/context';
import { restorePoint } from '@/components/chat-ui/turn-changes/picture-turn';
import { Button } from '@/components/system/button';
import type { TurnChangesList, TurnChangesView } from '@/lib/turn-changes/view';
import { cn } from '@/lib/utils';

/** Turns looked through for the one to go back to. Further back, the files are left to the original chat. */
export const FORK_TURNS = 200;

const changedFiles = (turn: TurnChangesView) => turn.folders.some((folder) => (folder.changes?.files ?? 0) > 0);

/**
 * Going back to before a message when files changed since: says so, and offers
 * to put them back too. Only ever an offer, with its own preview and Undo.
 */
export function FilesOffer({ beforeEventId, list, words, className }: {
  beforeEventId: string;
  list: TurnChangesList | undefined;
  words: { changed: string; restore: string; restored: string };
  className?: string;
}) {
  const { openRestore } = useTurnChangesContext();
  const at = list?.turns.findIndex((turn) => turn.messages.includes(beforeEventId)) ?? -1;
  // Newest first, so everything up to that turn came after this point.
  if (at < 0 || !list!.turns.slice(0, at + 1).some(changedFiles)) return null;
  const point = list!.canRestore ? restorePoint(list, list!.turns[at]!) : null;
  const restored = point && list!.restores.find((each) => each.turnId === point.id && each.canUndo);
  const back = restored && !list!.turns.some((turn) => turn.startedAt > restored.at && changedFiles(turn));
  return (
    <div data-slot="files-offer" className={cn('flex max-w-full flex-wrap items-center gap-x-2 gap-y-1.5 text-[11.5px] text-muted-foreground', className)}>
      <span>{back ? words.restored : words.changed}</span>
      {back && <Button type="button" size="xs" variant="ghost" onClick={() => openRestore({ undoes: restored.id })}>Undo</Button>}
      {point && !back && <Button type="button" size="xs" variant="secondary" onClick={() => openRestore({ turnId: point.id })}><Undo2 size={12} />{words.restore}</Button>}
    </div>
  );
}
