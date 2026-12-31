/**
 * Planning the deck with the chats that wait on the person (docs/deck-chats.md):
 * which ones the planner is told about, and what's kept of the order it gives
 * back. The two model calls are stand-ins.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { DeckEntry } from '@/db/types';
import { todayLocalDate } from '@/lib/deck/date';
import { addDays, restKey } from '@/lib/deck/rest';
import { createTestHome, type TestHome } from '@/test/fixtures/home';

const model = vi.hoisted(() => ({ text: vi.fn(), json: vi.fn() }));
vi.mock('@/lib/harness/one-shot', () => ({
  runHarnessText: model.text, runHarnessJson: model.json,
  resolveBackgroundHarness: () => 'codex', standardModelFor: () => null, harnessSupportsMcp: () => false,
}));
const pullStates = vi.hoisted(() => vi.fn());
vi.mock('@/lib/github/review/github', () => ({ pullStates }));

let home: TestHome;
let q: typeof import('@/lib/db/queries');
beforeEach(async () => {
  home = await createTestHome({ prefix: 'ri-deck-chats-' });
  q = await import('@/lib/db/queries');
  model.text.mockReset().mockResolvedValue({ text: '' });
  model.json.mockReset();
  pullStates.mockReset().mockResolvedValue([]);
});
afterEach(() => home.cleanup());

const today = todayLocalDate();
async function chat(label: string, line: string | null, extra: { hoursAgo?: number; needsYou?: boolean } = {}) {
  const workspace = q.listWorkspaces({ status: 'active' })[0] ?? q.createWorkspace({ name: 'Shop', cwd: home.root, isGit: false } as never);
  const { session } = q.createExecutionWithChat({ workspaceId: workspace.id, harness: 'claude', label });
  if (line) q.setChatTurnStatus(session.id, { line, needsYou: extra.needsYou ?? true, effort: 'quick', unblocks: 'the launch', at: new Date(Date.now() - (extra.hoursAgo ?? 1) * 3_600_000).toISOString() });
  return session.id;
}
const plan = (items: string[], extra: object = {}) => model.json.mockResolvedValue({
  items: items.map((taskId) => ({ taskId, rationale: `Why ${taskId}`, continuityContext: null })), alternatives: [], framing: null, reconciliation: [], ...extra,
});
const generate = async () => (await import('./generate-deck')).generateDeck({});
const prompt = () => model.json.mock.calls.at(-1)![0].prompt as string;
const ids = (items: DeckEntry[]) => items.map((item) => ('chatId' in item ? `chat:${item.chatId}` : item.taskId));

it('ranks chats that wait on the person among their tasks, in the order the planner gives', async () => {
  const [one, two] = ['Order beans', 'Call the roaster'].map((title) => q.createTask({ title, rawInput: title }).id);
  const ask = await chat('Launch page', 'Merge the launch page');
  await chat('Quiet one', null);
  await chat('Said something', 'All done', { needsYou: false });
  plan([two, `chat:${ask}`, one]);
  const deck = await generate();
  expect(ids(deck.items)).toEqual([two, `chat:${ask}`, one]);
  expect(deck.items[1]).toEqual({ chatId: ask, rationale: `Why chat:${ask}`, askedAt: q.getChatSession(ask)!.turnStatus!.at, source: 'ai' });
  const waiting = prompt().split('[Chats Waiting on You')[1];
  expect(waiting).toContain(`[chat:${ask}] "Merge the launch page"`);
  expect(waiting).toContain('answering unblocks: "the launch"');
  expect(prompt()).not.toContain('Quiet one');
  expect(prompt()).not.toContain('All done');
  // The change log is about tasks: a chat is there for as long as it asks.
  expect(deck.changes).toEqual([]);
});

it('leaves out an ask whose pull requests are all merged, which may have nothing left to do', async () => {
  q.createTask({ title: 'Order beans', rawInput: 'x' });
  const ask = await chat('Launch page', 'Merge #41');
  q.recordHandoffPulls({ id: null as never, sourceChatSessionId: ask, links: [], body: 'https://github.com/acme/site/pull/41', walkthrough: null });
  pullStates.mockResolvedValue([{ repo: 'acme/site', number: 41, url: 'https://github.com/acme/site/pull/41', state: 'MERGED', checks: 'SUCCESS' }]);
  plan([`chat:${ask}`]);
  expect((await generate()).items).toEqual([]);
  expect(prompt()).not.toContain('Chats Waiting on You');
});

it('keeps only what it was given, once each, and no more chats than it asked for', async () => {
  const task = q.createTask({ title: 'Order beans', rawInput: 'x' }).id;
  const asks: string[] = [];
  for (let n = 0; n < 9; n += 1) asks.push(await chat(`Chat ${n}`, `Answer ${n}`));
  plan([`chat:${asks[0]}`, `chat:${asks[0]}`, asks[1], 'chat:made-up', ...asks.slice(1).map((id) => `chat:${id}`), task]);
  expect(ids((await generate()).items)).toEqual([...asks.slice(0, 7).map((id) => `chat:${id}`), task]);
});

it('gives what was passed over three days in a row a week off, and says so once', async () => {
  const { getDb } = await import('@/lib/db');
  const { tasks } = await import('@/lib/db/schema');
  const stale = q.createTask({ title: 'Sort the garage', rawInput: 'x' }).id;
  getDb().update(tasks).set({ updatedAt: '2020-01-01 00:00:00' }).run();
  const fresh = Array.from({ length: 7 }, (_, n) => q.createTask({ title: `Task ${n}`, rawInput: 'x' }).id);
  const ask = await chat('Launch page', 'Merge the launch page', { hoursAgo: 100 });
  const askedAt = q.getChatSession(ask)!.turnStatus!.at;
  const other = await chat('Prices', 'Pick the prices');
  for (const back of [3, 2, 1]) {
    const items: DeckEntry[] = [
      { taskId: stale, rationale: '', continuityContext: null, source: 'ai' }, { chatId: ask, rationale: '', askedAt, source: 'ai' }, { taskId: fresh[0], rationale: '', continuityContext: null, source: 'user' },
    ];
    q.recordDeckShown(q.supersedeAndInsertDeck({ forDate: addDays(today, -back), origin: 'morning', alternatives: [], changes: [], calendarSnapshot: [], items }).id, items.map(restKey));
  }
  plan([stale, `chat:${ask}`, `chat:${other}`, fresh[0]], { reconciliation: [{ taskId: fresh[0], decision: 'carry', reason: 'Still on' }] });
  const deck = await generate();
  expect(ids(deck.items)).toEqual([`chat:${other}`, fresh[0]]);
  expect(prompt()).not.toContain('Sort the garage');
  expect(prompt()).not.toContain('Merge the launch page');
  const rests = deck.changes.filter((change) => change.kind === 'deferred');
  expect(rests.map((change) => [change.taskId, change.title])).toEqual([[stale, 'Sort the garage']]);
  expect(rests[0].reason).toMatch(/^On the deck 3 days in a row without a start, so it rests until \w+ \d+\.$/);

  // Put back on today's deck by hand, it stays up for the next one made today.
  q.updateDeck(deck.id, { items: [...deck.items, { taskId: stale, rationale: '', continuityContext: null, source: 'user' }] });
  const again = await generate();
  expect(prompt()).toContain('Sort the garage');
  expect(ids(again.items)).toContain(stale);
  expect(again.changes.filter((change) => change.reason.startsWith('On the deck'))).toEqual([]);
});
