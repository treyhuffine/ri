import { afterEach, beforeEach, expect, it } from 'vitest';
import { todayLocalDate } from '@/lib/deck/date';
import { addDays } from '@/lib/deck/rest';
import { createTestHome, type TestHome } from '@/test/fixtures/home';

let home: TestHome;
beforeEach(async () => { home = await createTestHome({ prefix: 'ri-deck-shown-' }); });
afterEach(() => home.cleanup());

it("keeps what was seen on today's deck, once each, through later edits, and nothing of an earlier day's", async () => {
  const q = await import('@/lib/db/queries');
  const { POST, POSTInput } = await import('./shown');
  const deck = (forDate: string) => q.supersedeAndInsertDeck({ forDate, origin: 'morning', items: [], alternatives: [], changes: [], calendarSnapshot: [] });
  const see = (id: string, ...keys: string[]) => POST(POSTInput.parse({ params: { id }, body: { keys } }), {} as never);
  const [today, yesterday] = [deck(todayLocalDate()), deck(addDays(todayLocalDate(), -1))];
  const before = q.getDeck(today.id)!.updatedAt;
  await see(today.id, 'task:a', 'chat:c@monday');
  await see(today.id, 'task:a', 'task:b');
  expect(q.getDeck(today.id)).toMatchObject({ shown: ['task:a', 'chat:c@monday', 'task:b'], updatedAt: before });
  q.updateDeck(today.id, { items: [] });
  expect(q.getDeck(today.id)!.shown).toHaveLength(3);
  // On screen while today's is being made.
  await see(yesterday.id, 'task:a');
  expect(q.getDeck(yesterday.id)!.shown).toEqual([]);
  expect((await see('nope', 'task:a')).status).toBe(404);
  expect(() => POSTInput.parse({ params: { id: 'x' }, body: { keys: ['<script>'] } })).toThrow();
});
