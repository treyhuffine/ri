import { useEffect, useRef } from 'react';
import { restKey } from '@/lib/deck/rest';
import { trpcClient } from '@/lib/trpc/client';
import type { DeckCard } from '@/types/dashboard';

/** What only a person does. A deck made overnight on a screen left on has nobody in front of it. */
const SIGNS_OF_SOMEONE = ['pointermove', 'pointerdown', 'keydown', 'wheel'] as const;

/**
 * Notes which cards the person has had in front of them, once each, so only
 * those can count as passed over (docs/deck-chats.md). The ref goes on the
 * list: a panel that's out of sight shows nothing.
 */
export function useShown(deckId: string | null | undefined, cards: DeckCard[]) {
  const list = useRef<HTMLDivElement>(null);
  const told = useRef(new Set<string>());
  const keys = cards.map(restKey).join('\n');
  useEffect(() => {
    const fresh = keys.split('\n').filter((key) => key && !told.current.has(`${deckId} ${key}`));
    if (!deckId || !fresh.length) return;
    const stop = () => SIGNS_OF_SOMEONE.forEach((sign) => window.removeEventListener(sign, tell, true));
    const tell = () => {
      if (!list.current?.getClientRects().length) return;
      stop();
      for (const key of fresh) told.current.add(`${deckId} ${key}`);
      // Lost, it's only noticed a day later than it could have been.
      trpcClient.deck.shownPost.mutate({ params: { id: deckId }, body: { keys: fresh } }).catch(() => {});
    };
    SIGNS_OF_SOMEONE.forEach((sign) => window.addEventListener(sign, tell, { capture: true, passive: true }));
    return stop;
  }, [deckId, keys]);
  return list;
}
