/** A new home's Deck: nothing to plan, then its first tasks, with no model asked. */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DeckItem } from '@/db/types';
import { createTestHome, type TestHome } from '@/test/fixtures/home';

const generateDeck = vi.hoisted(() => vi.fn());
vi.mock('@/lib/ai/generate-deck', () => ({ generateDeck }));
vi.mock('@/lib/deck/calendar-integration', () => ({ ensureCalendarProvider: () => {} }));

let home: TestHome;

beforeEach(async () => {
  home = await createTestHome({ prefix: 'ri-first-deck-' });
  generateDeck.mockReset();
  generateDeck.mockImplementation(async () => {
    const q = await import('@/lib/db/queries');
    const { todayLocalDate } = await import('./date');
    return q.supersedeAndInsertDeck({ forDate: todayLocalDate(), origin: 'first_open', items: [], alternatives: [], framing: 'Planned' } as never);
  });
});

afterEach(async () => {
  await home.cleanup();
});

async function openDeck(): Promise<{ id: string; framing: string | null; items: DeckItem[] } | null> {
  const { GET } = await import('@/app/api/deck/route');
  const { NextRequest } = await import('next/server');
  return (await GET(new NextRequest('http://127.0.0.1/api/deck'))).json();
}

async function addTasks(...titles: string[]): Promise<string[]> {
  const q = await import('@/lib/db/queries');
  return titles.map((title) => q.createTask({ title, rawInput: title }).id);
}

describe('a first deck', () => {
  it('stays empty while there are no tasks, then starts with the first one', async () => {
    expect(await openDeck()).toBeNull();
    const [first] = await addTasks('Call the bank');
    const deck = await openDeck();
    expect(deck?.items.map((item) => item.taskId)).toEqual([first]);
    // The same deck the next time, with whatever the person did to it since.
    await addTasks('Another one');
    expect((await openDeck())?.id).toBe(deck!.id);
    expect(generateDeck).not.toHaveBeenCalled();
  });

  it('is planned as usual with more tasks than fit without choosing', async () => {
    await addTasks('One', 'Two', 'Three', 'Four');
    expect((await openDeck())?.framing).toBe('Planned');
    expect(generateDeck).toHaveBeenCalledTimes(1);
  });

  it('is only the first: a home that has had a deck gets its day planned', async () => {
    await addTasks('One');
    const q = await import('@/lib/db/queries');
    q.supersedeAndInsertDeck({ forDate: '2020-01-01', origin: 'first_open', items: [], alternatives: [] } as never);
    expect((await openDeck())?.framing).toBe('Planned');
  });
});
