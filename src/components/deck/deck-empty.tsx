'use client';

import { DeckAddBar } from './deck-add-bar';

const NONE = new Set<string>();

/** The Deck before there's a task to put on it. The first one starts it (`src/lib/deck/first-deck.ts`). */
export function DeckEmpty() {
  return (
    <div className="mx-auto flex max-w-sm flex-col gap-4 px-4 pt-16 pb-6">
      <div className="text-center">
        <p className="text-sm font-medium text-foreground">Your day goes here</p>
        <p className="mt-1 text-[13px] text-muted-foreground">Add a task and I’ll start today’s deck with it.</p>
      </div>
      {/* The deck loads once the task is in the list, so there's nothing to do with it here. */}
      <DeckAddBar candidates={[]} excludeIds={NONE} onTaskCreated={() => {}} onAddExisting={() => {}} />
    </div>
  );
}
