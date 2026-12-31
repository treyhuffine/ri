import { describe, expect, it } from 'vitest';
import type { DeckEntry } from '@/db/types';
import { withChatsKept } from './entries';
import { addDays, restingToday, restKey, restTasks } from './rest';

const TODAY = '2026-06-15';
const task = (taskId: string, source: 'ai' | 'user' = 'ai'): DeckEntry => ({ taskId, rationale: '', continuityContext: null, source });
const chat = (chatId: string, askedAt = 'monday'): DeckEntry => ({ chatId, rationale: '', askedAt, source: 'ai' });
/** One deck a day up to yesterday, the newest first, each of them seen. An empty day had no deck. */
const decks = (...days: (DeckEntry[] | null)[]) => days.flatMap((items, at) => (items ? [deck(at + 1, items)] : []));
const deck = (daysAgo: number, items: DeckEntry[], extra: { shown?: string[]; at?: string; supersededAt?: string } = {}) => {
  const forDate = addDays(TODAY, -daysAgo);
  return { forDate, createdAt: `${forDate}T${extra.at ?? '12:00'}:00.000Z`, supersededAt: extra.supersededAt ?? null, items, shown: extra.shown ?? items.map(restKey) };
};
const resting = (...days: (DeckEntry[] | null)[]) => Object.fromEntries([...restingToday(decks(...days), TODAY)].map(([key, { seen, until }]) => [key, [seen.length, until]]));

describe('what rests', () => {
  it('is what was on three decks in a row, for a week from the last of them', () => {
    expect(resting([task('a'), task('b')], [task('a'), task('b')], [task('a')])).toEqual({ 'task:a': [3, '2026-06-21'] });
    expect(resting([task('a')], [task('a')], [task('a')], [task('a')], [task('a')])).toEqual({ 'task:a': [5, '2026-06-21'] });
  });

  it('comes back once the week is over', () => {
    const passedOver = [[task('a')], [task('a')], [task('a')]];
    const off = Array.from({ length: 5 }, () => [task('b')]);
    expect(resting(...off, ...passedOver)['task:a']).toEqual([3, '2026-06-16']);
    expect(resting(...off, [task('b')], ...passedOver)['task:a']).toBeUndefined();
  });

  it('goes by decks, not days, and starts over once something has been off one', () => {
    expect(resting([task('a')], null, [task('a')], null, [task('a')])).toHaveProperty('task:a');
    expect(resting([task('a')], [task('a')], [task('b')], [task('a')], [task('a')], [task('a')])).toEqual({});
  });

  it('takes no notice of a deck nobody saw, so time away is not passing things over', () => {
    const unseen = { shown: [] };
    expect(restingToday([deck(1, [task('a')], unseen), deck(2, [task('a')], unseen), deck(3, [task('a')])], TODAY).size).toBe(0);
    // Seen on the days around it, it's three in a row all the same.
    expect(restingToday([deck(1, [task('a')]), deck(2, [task('a')], unseen), deck(3, [task('a')]), deck(4, [task('a')])], TODAY).get('task:a')).toMatchObject({ seen: { length: 3 }, last: '2026-06-14' });
    // Off a deck nobody saw is off: it had its week, and starts again.
    expect(restingToday([deck(1, [task('a')]), deck(2, [task('b')], unseen), deck(3, [task('a')]), deck(4, [task('a')])], TODAY).size).toBe(0);
  });

  it('counts Not today as passing it over, and every version of a day as one deck', () => {
    const notToday = (daysAgo: number) => deck(daysAgo, [task('b')], { shown: ['task:a', 'task:b'] });
    expect(restingToday([notToday(1), notToday(2), notToday(3)], TODAY).has('task:a')).toBe(true);
    const morning = (daysAgo: number) => deck(daysAgo, [task('a')], { at: '08:00', supersededAt: 'later' });
    expect(restingToday([morning(1), deck(1, [task('b')])], TODAY).size).toBe(0);
    expect(restingToday([1, 2, 3].flatMap((day) => [deck(day, [task('b')]), morning(day)]), TODAY).get('task:a')).toMatchObject({ seen: ['2026-06-14T08:00:00.000Z', '2026-06-13T08:00:00.000Z', '2026-06-12T08:00:00.000Z'] });
  });

  it('is news only until the next deck you see', () => {
    const passedOver = [2, 3, 4].map((day) => deck(day, [task('a')]));
    expect(restingToday([deck(1, [task('b')], { shown: [] }), ...passedOver], TODAY).get('task:a')!.starts).toBe(true);
    expect(restingToday([deck(1, [task('b')]), ...passedOver], TODAY).get('task:a')!.starts).toBe(false);
  });

  it('is never what the person put there', () => {
    expect(resting([task('a', 'user')], [task('a')], [task('a')])).toEqual({});
  });

  it('is one ask of a chat, not the chat', () => {
    expect(resting([chat('c')], [chat('c')], [chat('c')])).toEqual({ 'chat:c@monday': [3, '2026-06-21'] });
    expect(resting([chat('c', 'today')], [chat('c')], [chat('c')])).toEqual({});
  });
});

describe('the tasks left for today', () => {
  const rests = restingToday(decks([task('a')], [task('a')], [task('a')]), TODAY);
  const row = (id: string, extra: object = {}) => ({ id, updatedAt: '2026-06-01 09:00:00', hardDeadline: null, recurrence: null, ...extra });
  const others = ['b', 'c'].map((id) => row(id));
  const left = (extra: object, atLeast = 2) => restTasks([row('a', extra), ...others], rests, TODAY, atLeast).tasks.map(({ id }) => id);

  it('leave out what rests, overdue or not', () => {
    expect(left({})).toEqual(['b', 'c']);
    expect(left({ hardDeadline: '2026-05-01' })).toEqual(['b', 'c']);
    expect(left({ hardDeadline: '2026-07-30' })).toEqual(['b', 'c']);
  });

  it('keep what is due today or this week, repeats, or was touched since it came up', () => {
    for (const extra of [{ hardDeadline: TODAY }, { hardDeadline: '2026-06-22' }, { recurrence: 'daily' }, { updatedAt: '2026-06-14 09:00:00' }]) expect(left(extra)).toEqual(['a', 'b', 'c']);
  });

  it('start the count again when one is worked on', () => {
    const five = restingToday(decks(...[1, 2, 3, 4, 5].map(() => [task('a')])), TODAY);
    const rested = (updatedAt: string) => restTasks([row('a', { updatedAt }), ...others], five, TODAY, 2).rested.map(({ decks: count }) => count);
    // The decks were made at noon on June 10 to 14.
    expect(rested('2026-06-01 09:00:00')).toEqual([5]);
    expect(rested('2026-06-11 18:00:00')).toEqual([3]);
    expect(rested('2026-06-12 18:00:00')).toEqual([]);
  });

  it('keep one whose subtasks you worked on', () => {
    const with_ = (updatedAt: string) => restTasks([row('a'), ...others], rests, TODAY, 2, [{ parentId: 'a', updatedAt }]).tasks.length;
    expect([with_('2026-06-14 09:00:00'), with_('2026-06-01 09:00:00')]).toEqual([3, 2]);
  });

  it('are enough to choose from, with the ones that have rested longest back first', () => {
    expect(left({}, 3)).toEqual(['a', 'b', 'c']);
    const older = [2, 3, 4].map((day) => deck(day, [task('b')]));
    const both = restingToday([deck(1, [task('a')]), ...older.map((one) => ({ ...one, shown: ['task:a', 'task:b'] }))], TODAY);
    expect([...both.keys()].sort()).toEqual(['task:a', 'task:b']);
    const kept = restTasks([row('a'), ...others], both, TODAY, 2);
    expect(kept.tasks.map(({ id }) => id)).toEqual(['b', 'c']);
    expect(kept.rested.map(({ task: one }) => one.id)).toEqual(['a']);
  });
});

it('keeps the chats where they were when someone who only sees tasks saves the deck', () => {
  const before = [task('a'), chat('c'), task('b'), chat('d')];
  expect(withChatsKept(before, [task('b'), task('a')])).toEqual([task('b'), chat('c'), task('a'), chat('d')]);
  expect(withChatsKept(before, [task('b')])).toEqual([task('b'), chat('c'), chat('d')]);
  expect(withChatsKept(before, [])).toEqual([chat('c'), chat('d')]);
});
