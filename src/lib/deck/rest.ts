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

/** Decks in a row something was in front of you, with nothing done, before it rests. */
export const REST_AFTER_DECKS = 3;
export const REST_DAYS = 7;
/** How far back decks are read. Three in a row can be weeks apart for someone who looks now and then. */
export const REST_LOOK_BACK_DAYS = 30;

export interface Rest {
  /** When each of the decks in a row was made. Something done to it since one means it wasn't passed over then. */
  seen: string[];
  /** The last day you saw it on the deck. */
  last: string;
  /** The day it can come back (YYYY-MM-DD). */
  until: string;
  /** It was on the last deck you saw, so this is the first you hear of its rest. */
  starts: boolean;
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

type PastDeck = Pick<DeckRecord, 'forDate' | 'createdAt' | 'supersededAt' | 'items' | 'shown'>;

/** Each day before today that had a deck, the newest first. `shown` is what was seen on any version of it, `on` and `yours` are how it ended. */
function pastDays(decks: readonly PastDeck[], today: string) {
  const days = new Map<string, { date: string; made: string; shown: Set<string>; on: Set<string>; yours: Set<string> }>();
  for (const deck of decks) {
    if (!deck.forDate || deck.forDate >= today) continue;
    const day = days.get(deck.forDate) ?? { date: deck.forDate, made: deck.createdAt, shown: new Set<string>(), on: new Set<string>(), yours: new Set<string>() };
    if (timestampEpoch(deck.createdAt) < timestampEpoch(day.made)) day.made = deck.createdAt;
    for (const key of deck.shown) day.shown.add(key);
    if (!deck.supersededAt) for (const entry of deck.items) (entry.source === 'user' ? day.yours : day.on).add(restKey(entry));
    days.set(deck.forDate, day);
  }
  return [...days.values()].sort((a, b) => b.date.localeCompare(a.date));
}

/**
 * Everything resting today, from every version of the decks before it. A deck
 * nobody saw doesn't count either way, so time away isn't time spent passing
 * things over. "Not today" is: what it took off was seen. Something the person
 * put on the deck themselves doesn't rest.
 */
export function restingToday(decks: readonly PastDeck[], today: string): Map<string, Rest> {
  const days = pastDays(decks, today);
  const resting = new Map<string, Rest>();
  days.forEach(({ date, shown }, at) => {
    const until = addDays(date, REST_DAYS);
    if (until <= today) return;
    const later = days.slice(0, at);
    for (const key of shown) {
      // Only its latest run of decks says anything about now.
      if (later.some((day) => day.shown.has(key))) continue;
      const seen: string[] = [];
      let yours = false;
      for (const day of days.slice(at)) {
        yours ||= day.yours.has(key);
        if (day.shown.has(key)) seen.push(day.made);
        else if (day.shown.size || !day.on.has(key)) break;
      }
      if (seen.length < REST_AFTER_DECKS || yours) continue;
      resting.set(key, { seen, last: date, until, starts: !later.some((day) => day.shown.size) });
    }
  });
  return resting;
}

interface Restable { id: string; updatedAt: string; hardDeadline: string | null; recurrence: string | null }

/**
 * Today's tasks without the ones resting. One stays on when it's due today or
 * in the week ahead, repeats on its own schedule, or has been worked on, which
 * starts its count again (`subtasks` has when its subtasks last changed). At
 * least `atLeast` are left: a short list has nothing better to show, so the
 * ones that have rested longest come back early.
 */
export function restTasks<T extends Restable>(tasks: readonly T[], resting: ReadonlyMap<string, Rest>, today: string, atLeast: number, subtasks: readonly { parentId: string; updatedAt: string }[] = []): { tasks: T[]; rested: { task: T; rest: Rest; decks: number }[] } {
  const could = tasks.flatMap((task) => {
    const rest = resting.get(`task:${task.id}`);
    if (!rest || task.recurrence) return [];
    const due = toDateOnly(task.hardDeadline);
    if (due && due >= today && due <= addDays(today, REST_DAYS)) return [];
    const worked = Math.max(timestampEpoch(task.updatedAt), ...subtasks.filter(({ parentId }) => parentId === task.id).map(({ updatedAt }) => timestampEpoch(updatedAt)));
    const decks = rest.seen.filter((made) => timestampEpoch(made) >= worked).length;
    return decks < REST_AFTER_DECKS ? [] : [{ task, rest, decks }];
  }).sort((a, b) => b.rest.last.localeCompare(a.rest.last));
  const rested = could.slice(0, Math.max(0, tasks.length - atLeast));
  const off = new Set(rested.map(({ task }) => task.id));
  return { tasks: tasks.filter((task) => !off.has(task.id)), rested };
}
