/**
 * What the deck lets go of for a while (docs/deck-chats.md).
 *
 * The planner puts anything overdue first, so what you never got to led the
 * deck every morning, and a list that opens on the same three things stops
 * being read. Something you've passed over three decks in a row rests for a
 * week and makes room. It isn't gone: a task keeps its place in your lists and
 * in Deadlines, and a chat stays on Board.
 */
import type { DeckRecord } from '@/db/types';
import { toDateOnly } from '@/lib/dates';
import { timestampEpoch } from '@/lib/utils/timestamps';

/** Decks in a row something is on, with nothing done, before it rests. */
export const REST_AFTER_DECKS = 3;
export const REST_DAYS = 7;

export interface Rest {
  /** How many decks in a row it was on. */
  decks: number;
  /** When the first of them was made. Anything done to it since means it wasn't passed over. */
  since: string;
  /** The last day it was on the deck. */
  last: string;
  /** The day it can come back (YYYY-MM-DD). */
  until: string;
}

/** A chat asking something new is something new. */
export function restKey(entry: { taskId: string } | { chatId: string; askedAt: string }): string {
  return 'chatId' in entry ? `chat:${entry.chatId}@${entry.askedAt}` : `task:${entry.taskId}`;
}

/** `date` moved by whole calendar days. */
export function addDays(date: string, days: number): string {
  const [year, month, day] = date.split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, day + days)).toISOString().slice(0, 10);
}

/**
 * Everything resting today. `decks` holds one deck a day, the newest first,
 * from before today. Days without a deck don't count either way. Something the
 * person put there themselves never rests.
 */
export function restingToday(decks: readonly Pick<DeckRecord, 'forDate' | 'createdAt' | 'items'>[], today: string): Map<string, Rest> {
  const days = decks.filter((deck) => deck.forDate && deck.forDate < today)
    .map((deck) => ({ date: deck.forDate!, createdAt: deck.createdAt, items: new Map(deck.items.map((entry) => [restKey(entry), entry])) }));
  const resting = new Map<string, Rest>();
  days.forEach(({ date, items }, at) => {
    const until = addDays(date, REST_DAYS);
    if (until <= today) return;
    for (const key of items.keys()) {
      // Only its latest run of decks says anything about now.
      if (days.slice(0, at).some((later) => later.items.has(key))) continue;
      const run = days.slice(at);
      const ends = run.findIndex((day) => !day.items.has(key));
      const streak = ends < 0 ? run : run.slice(0, ends);
      if (streak.length < REST_AFTER_DECKS || streak.some((day) => day.items.get(key)!.source === 'user')) continue;
      resting.set(key, { decks: streak.length, since: streak.at(-1)!.createdAt, last: date, until });
    }
  });
  return resting;
}

interface Restable { id: string; updatedAt: string; hardDeadline: string | null; recurrence: string | null }

/**
 * Today's tasks without the ones resting. One stays on when it's due today or
 * in the week ahead, repeats on its own schedule, or has been touched since it
 * first came up. `atLeast` others have to be left, or nobody rests: a short
 * list has nothing better to show.
 */
export function restTasks<T extends Restable>(tasks: readonly T[], resting: ReadonlyMap<string, Rest>, today: string, atLeast: number): { tasks: T[]; rested: { task: T; rest: Rest }[] } {
  const rested = tasks.flatMap((task) => {
    const rest = resting.get(`task:${task.id}`);
    if (!rest || task.recurrence) return [];
    const due = toDateOnly(task.hardDeadline);
    if (due && due >= today && due <= addDays(today, REST_DAYS)) return [];
    if (timestampEpoch(task.updatedAt) > timestampEpoch(rest.since)) return [];
    return [{ task, rest }];
  });
  if (tasks.length - rested.length < atLeast) return { tasks: [...tasks], rested: [] };
  const off = new Set(rested.map(({ task }) => task.id));
  return { tasks: tasks.filter((task) => !off.has(task.id)), rested };
}
