/**
 * A home's first deck, before there's enough to plan.
 *
 * Someone who just set Ri up has no tasks, then one. Asking a model to plan
 * that takes a minute and says nothing they don't know, so the first few tasks
 * simply start the deck. From the next day, or as soon as they ask for a new
 * one, it's planned like any other.
 */

import type { DeckRecord } from '@/db/types';
import { readyDeckCandidates } from '@/lib/deck/candidates';
import { getLatestDeck, supersedeAndInsertDeck } from '@/lib/db/queries';
import { todayLocalDate } from '@/lib/deck/date';

/** How many tasks go straight onto a first deck. With more, there's something to plan. */
const FIRST_DECK_TASKS = 3;

/**
 * The deck to show without planning one: today's, just started from the first
 * tasks, or null while there's nothing to put on it. Undefined when this home
 * has had a deck, or has enough tasks to plan.
 */
export function firstDeck(now: Date = new Date()): DeckRecord | null | undefined {
  if (getLatestDeck()) return undefined;
  const ready = readyDeckCandidates(now);
  if (ready.length > FIRST_DECK_TASKS) return undefined;
  if (ready.length === 0) return null;
  return supersedeAndInsertDeck({
    forDate: todayLocalDate(now),
    context: null,
    contextTags: [],
    framing: null,
    items: ready.map((task) => ({ taskId: task.id, rationale: '', continuityContext: null, source: 'user' as const })),
    alternatives: [],
    searchContext: null,
    model: null,
    origin: 'first_open',
    changes: [],
    calendarSnapshot: [],
  });
}
