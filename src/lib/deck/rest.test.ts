import { describe, expect, it } from 'vitest';
import type { DeckEntry } from '@/db/types';
import { withChatsKept } from './entries';
import { addDays, restingToday, restTasks } from './rest';

const TODAY = '2026-06-15';
const task = (taskId: string, source: 'ai' | 'user' = 'ai'): DeckEntry => ({ taskId, rationale: '', continuityContext: null, source });
const chat = (chatId: string, askedAt = 'monday'): DeckEntry => ({ chatId, rationale: '', askedAt, source: 'ai' });
/** One deck a day up to yesterday, the newest first. An empty day had no deck. */
const decks = (...days: (DeckEntry[] | null)[]) => days.flatMap((items, at) => {
  const forDate = addDays(TODAY, -(at + 1));
  return items ? [{ forDate, createdAt: `${forDate}T12:00:00.000Z`, items }] : [];
});
const resting = (...days: (DeckEntry[] | null)[]) => Object.fromEntries([...restingToday(decks(...days), TODAY)].map(([key, { decks: count, until }]) => [key, [count, until]]));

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

  it('keep everything when there would be too little else', () => {
    expect(left({}, 3)).toEqual(['a', 'b', 'c']);
  });
});

it('keeps the chats where they were when someone who only sees tasks saves the deck', () => {
  const before = [task('a'), chat('c'), task('b'), chat('d')];
  expect(withChatsKept(before, [task('b'), task('a')])).toEqual([task('b'), chat('c'), task('a'), chat('d')]);
  expect(withChatsKept(before, [task('b')])).toEqual([task('b'), chat('c'), chat('d')]);
  expect(withChatsKept(before, [])).toEqual([chat('c'), chat('d')]);
});
