/**
 * The deck with the chats that wait on you among your tasks
 * (docs/deck-chats.md), in a real browser: the real section, stack, cards and
 * hooks over a small synthetic Home.
 */
import type { Plugin } from 'esbuild';
import type { Page, Route } from 'playwright-core';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import type { ChatTurnStatus } from '@/lib/sessions/turn-status';
import { browserFixture } from '@/test/fixtures/browser-fixture';
import { BROWSER_SETUP_MS, testTimeouts } from '@/test/fixtures/browser-timeouts';

const STUBS = `
  const none = new Set();
  const nothing = () => {};
  export const useDashboard = () => ({ streamingSessionIds: none, pendingInputSessionIds: none, backgroundSessionIds: none, continuingSessionIds: none, setSessionStreaming: nothing, homeTabs: window.tabs, focusedPanel: 'a', setPanelTab() {}, openTask: (id) => window.went.push('task ' + id), openExecution: (id) => window.went.push('chat ' + id), openHomeTab: (tab) => window.went.push('tab ' + tab) });
  export const HeartbeatChip = () => null;
  export const useHeartbeatDeckSignal = () => null;
  export const useProposedDecisions = () => ({ data: [] });
  export const useTriagePasses = () => ({ data: [] });
  export const useMarkPassSeen = () => ({ mutate() {} });
`;
const stubs: Plugin = { name: 'stubs', setup(api) {
  api.onResolve({ filter: /^@\/(contexts\/dashboard-context|hooks\/use-stream|components\/heartbeat\/heartbeat-chip)$/ }, () => ({ path: 'stubs', namespace: 'stubs' }));
  api.onLoad({ filter: /.*/, namespace: 'stubs' }, () => ({ contents: STUBS, loader: 'tsx', resolveDir: process.cwd() }));
} };

let fixture: Awaited<ReturnType<typeof browserFixture>>;
beforeAll(async () => {
  fixture = await browserFixture(`
    import { useState } from 'react';
    import { createRoot } from 'react-dom/client';
    import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
    import { TipProvider } from '@/components/ui/tip';
    import { Toaster } from '@/components/system/toast';
    import { ConfirmProvider } from '@/components/system/confirm-dialog';
    import { WorkContext } from '@/contexts/work-context';
    import { DeckToday } from '@/components/deck/deck-today';
    window.went = [];
    window.tabs = !location.search.includes('off');
    const task = (id, title) => ({ id, taskId: id, title, rationale: 'Why ' + title });
    const chat = (chatId, rationale, askedAt = 'monday') => ({ id: 'chat:' + chatId, chatId, rationale, askedAt });
    const nothing = () => {};
    function Page() {
      const [items, setItems] = useState([task('beans', 'Order beans'), chat('page', 'The launch waits on it'), task('dana', 'Call Dana'), chat('plan', 'Renewals start Monday'), chat('done', 'Already answered')]);
      const [filters, setFilters] = useState({ areaId: null, workMode: null, dueToday: false });
      window.items = items; window.filter = (next) => setFilters({ ...filters, ...next }); window.put = setItems;
      return <div style={{ width: 420 }}><DeckToday currentDeckId="today" items={items} changes={[]} versions={[]} completedItems={[]} filters={filters} onRevert={nothing} onComplete={nothing} onStart={nothing} onSubtaskComplete={nothing} onSubtaskDefer={nothing}
        onNotToday={(id) => setItems(items.filter((item) => item.id !== id))} onReorder={setItems} /></div>;
    }
    const activity = { activeSessionId: null, streamingSessionIds: new Set(), backgroundSessionIds: new Set(), pendingInputSessionIds: new Set(), setActiveExecutionId: nothing, setSessionStreaming: nothing };
    const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    window.homeChanged = () => client.invalidateQueries();
    createRoot(document.getElementById('root')).render(<QueryClientProvider client={client}><TipProvider><ConfirmProvider>
      <WorkContext navigation={{}} activity={activity}><Page /></WorkContext></ConfirmProvider><Toaster position="bottom-left" /></TipProvider></QueryClientProvider>);
  `, [stubs], { css: true });
}, BROWSER_SETUP_MS);
afterAll(async () => { await fixture?.close(); });

interface Row { id: string; turnStatus: ChatTurnStatus | null; [key: string]: unknown }
let rows: Row[];
let sent: { id: string; content: string; sentFrom?: string }[];
let shown: string[][];
const errors: string[] = [];
const at = new Date().toISOString();
const row = (id: string, label: string, turnStatus: Partial<ChatTurnStatus> | null, extra: object = {}): Row => ({
  id, label, executionId: `work-${id}`, workspaceId: 'shop', workspaceName: 'Coffee shop', workspaceAttachments: [], workspaceEmoji: '☕', workspaceAreaId: 'work',
  status: 'active', surfaceKind: null, startedAt: at, lastActivityAt: at, lastOutcomeEventAt: null, unreadMarkerAt: null, lastViewedAt: at, prNumber: null,
  turnStatus: turnStatus && { line: label, needsYou: true, effort: 'quick', unblocks: null, at: 'monday', ...turnStatus }, ...extra,
});
beforeEach(() => {
  errors.length = 0;
  sent = [];
  shown = [];
  rows = [
    row('page', 'Launch page', { line: 'Merge the launch page', unblocks: 'the waitlist' }),
    row('plan', 'Price tiers', { line: 'Pick the three prices', effort: 'block' }),
    row('done', 'Answered', null),
    row('other', 'Not on the deck', { line: 'Try the form on your phone' }),
  ];
});

async function home(route: Route) {
  const url = new URL(route.request().url());
  const input = JSON.parse(route.request().postData() || url.searchParams.get('input') || '{}');
  const id: string = input?.params?.id;
  const reply = (data: unknown) => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ result: { data } }) });
  const chat = rows.find((one) => one.id === id);
  switch (url.pathname.split('/api/trpc/')[1]) {
    case 'sessions.railGet': return reply({ sessions: rows, pendingSessionIds: [], runningSessionIds: [], continuingSessionIds: [], backgroundSessionIds: [], backgroundChats: [], mainChats: [], homeChat: null, resultReviewAttention: [] });
    case 'sessions.boardCardGet': return reply({ lastReply: 'It is ready.', nextStep: { label: 'Merge it', message: 'Merge it now.' }, decision: null });
    case 'sessions.askPullsGet': return reply({ pulls: [], over: false });
    case 'sessions.messagesPost': sent.push({ id, content: input.body.content, sentFrom: input.body.sentFrom }); chat!.turnStatus = null; return reply({ ok: true });
    case 'deck.shownPost': shown.push([id, ...input.body.keys]); return reply({ ok: true });
    case 'sessions.settleAskPost': chat!.turnStatus = { ...chat!.turnStatus!, needsYou: !input.body.settled }; return reply({ turnStatus: chat!.turnStatus });
    case 'workspaces.list': return reply([{ id: 'shop', name: 'Coffee shop', attachments: [], emoji: '☕', areaId: 'work' }]);
    case 'tasks.attention': case 'tasks.attentionGet': return reply({});
    case 'userState.list': return reply({});
    default: return reply([]);
  }
}
async function open(search = ''): Promise<Page> {
  const context = await fixture.browser.newContext({ viewport: { width: 900, height: 900 } });
  await context.addInitScript(() => localStorage.setItem('ri.client.apiTransport', 'http'));
  const page = await context.newPage();
  testTimeouts(page, 8_000);
  page.on('pageerror', (error) => errors.push(error.message));
  await page.route('**/api/trpc/**', home);
  await page.goto(`${fixture.url}/${search}`);
  await page.getByText('Order beans', { exact: true }).waitFor().catch((e) => { throw new Error(errors.join('\n') || String(e)); });
  return page;
}
const chat = (page: Page, title: string) => page.getByRole('article', { name: `Coffee shop: ${title}` });
/** Everything on the deck by its first words, top to bottom. */
const order = (page: Page) => page.locator('[data-board-open], button:text-is("Order beans"), button:text-is("Call Dana")').evaluateAll((all) => all.map((one) => one.textContent));
const went = (page: Page) => page.evaluate('window.went');
const items = (page: Page) => page.evaluate('window.items.map((item) => item.id)');
const press = async (page: Page, title: string, name: string) => { await chat(page, title).hover(); await chat(page, title).getByRole('button', { name, exact: true }).click(); };
const done = async (page: Page) => { expect(errors).toEqual([]); await page.context().close(); };

it('puts the chats that still wait on you among your tasks, each with what it asks and why now', async () => {
  const page = await open();
  await expect.poll(() => order(page)).toEqual(['Order beans', 'Merge the launch page', 'Call Dana', 'Pick the three prices']);
  const words = (await chat(page, 'Launch page').innerText()).split('\n').filter((word) => word && word !== '☕');
  expect(words).toEqual(['Merge the launch page', 'Coffee shop asks', 'Quick', 'The launch waits on it']);
  await chat(page, 'Launch page').getByText('Merge the launch page').click();
  await page.getByRole('button', { name: '1 more chat needs you' }).click();
  expect(await went(page)).toEqual(['chat page', 'tab board']);
  // It asks something else now, so this morning's reason isn't about it.
  rows[0].turnStatus = { ...rows[0].turnStatus!, line: 'Deploy it too?', at: 'tuesday' };
  await page.evaluate('window.homeChanged()');
  await chat(page, 'Launch page').getByText('Deploy it too?').waitFor();
  await chat(page, 'Launch page').getByText('Unblocks: the waitlist').waitFor();
  await done(page);
});

it('is answered on the card, says so, and leaves', async () => {
  const page = await open();
  await press(page, 'Launch page', 'Reply');
  const box = chat(page, 'Launch page').getByRole('textbox');
  await box.press('Escape');
  await box.waitFor({ state: 'detached' });
  await press(page, 'Launch page', 'Reply');
  await box.fill('Yes, and tell me when it is up');
  await box.press('Escape');
  expect(await box.inputValue()).toBe('Yes, and tell me when it is up');
  await box.press('Enter');
  await chat(page, 'Launch page').getByText("Sent. It's on it.").waitFor();
  expect(sent).toEqual([{ id: 'page', content: 'Yes, and tell me when it is up', sentFrom: 'deck_card' }]);
  await chat(page, 'Launch page').waitFor({ state: 'detached', timeout: 12_000 });
  // It keeps its place, for when it asks again.
  expect(await items(page)).toContain('chat:page');
  await done(page);
});

it('answers what it asks now, not what it asked when Reply was opened', async () => {
  const page = await open();
  await press(page, 'Launch page', 'Reply');
  const box = chat(page, 'Launch page').getByRole('textbox');
  await box.fill('Yes');
  // Answered in its chat meanwhile, and it has a new question.
  rows[0].turnStatus = { ...rows[0].turnStatus!, line: 'Delete the old page?', at: 'tuesday' };
  await page.evaluate('window.homeChanged()');
  await chat(page, 'Launch page').getByText('Delete the old page?').waitFor();
  expect(await box.inputValue()).toBe('Yes');
  await box.press('Enter');
  await chat(page, 'Launch page').getByText("Sent. It's on it.").waitFor();
  // Its agent is quick, and asks again before the word that it was sent is gone.
  rows[0].turnStatus = { line: 'And the old pictures?', needsYou: true, effort: 'quick', unblocks: null, at: 'wednesday' };
  await page.evaluate('window.homeChanged()');
  await chat(page, 'Launch page').getByText('And the old pictures?').waitFor();
  expect(await chat(page, 'Launch page').getByText("Sent. It's on it.").count()).toBe(0);
  await press(page, 'Launch page', 'Reply');
  await done(page);
});

it('counts as shown once someone is there to see it, each card once, and only what was drawn', async () => {
  const page = await open();
  await chat(page, 'Launch page').waitFor();
  await page.waitForTimeout(300);
  expect(shown).toEqual([]);
  await page.mouse.move(200, 200);
  await expect.poll(() => shown).toEqual([['today', 'task:beans', 'chat:page@monday', 'task:dana', 'chat:plan@monday']]);
  await press(page, 'Price tiers', 'Not today');
  await page.evaluate(() => { const w = window as unknown as { put: (f: (items: object[]) => object[]) => void }; w.put((items) => [...items, { id: 'late', taskId: 'late', title: 'Added later', rationale: '' }]); });
  await page.getByText('Added later').waitFor();
  await page.mouse.move(210, 210);
  await expect.poll(() => shown.slice(1)).toEqual([['today', 'task:late']]);
  await done(page);
});

it('comes off with Done, which has Undo, or for today with Not today', async () => {
  const page = await open();
  await press(page, 'Launch page', 'Done');
  await chat(page, 'Launch page').waitFor({ state: 'detached' });
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect.poll(() => order(page)).toEqual(['Order beans', 'Merge the launch page', 'Call Dana', 'Pick the three prices']);
  await press(page, 'Price tiers', 'Not today');
  await page.getByRole('button', { name: '2 more chats need you' }).waitFor();
  expect(await items(page)).toEqual(['beans', 'chat:page', 'dana', 'chat:done']);
  await done(page);
});

it('moves among the tasks by hand', async () => {
  const page = await open();
  await chat(page, 'Launch page').waitFor();
  const from = chat(page, 'Launch page').locator('xpath=ancestor::div[contains(@class,"group")][1]').getByRole('button', { name: 'Move' });
  await chat(page, 'Launch page').hover();
  const [start, end] = [(await from.boundingBox())!, (await page.getByText('Order beans', { exact: true }).boundingBox())!];
  await page.mouse.move(start.x + 5, start.y + 5);
  await page.mouse.down();
  await page.mouse.move(start.x + 5, start.y - 20, { steps: 4 });
  await page.mouse.move(start.x + 5, end.y, { steps: 8 });
  await page.mouse.up();
  await expect.poll(() => order(page)).toEqual(['Merge the launch page', 'Order beans', 'Call Dana', 'Pick the three prices']);
  await done(page);
});

it('goes through the deck\'s filters: a decision is deep work, a quick answer is light, and neither is due', async () => {
  const page = await open();
  await chat(page, 'Launch page').waitFor();
  const chats = () => page.getByRole('article').evaluateAll((all) => all.map((one) => one.getAttribute('aria-label')!.split(': ')[1]));
  for (const [filter, left] of [[{ workMode: 'light' }, ['Launch page']], [{ workMode: 'deep' }, ['Price tiers']], [{ workMode: null, areaId: 'work' }, ['Launch page', 'Price tiers']], [{ areaId: 'home' }, []], [{ areaId: null, dueToday: true }, []]] as const) {
    await page.evaluate((next) => (window as unknown as { filter: (f: object) => void }).filter(next), filter);
    await expect.poll(chats).toEqual(left);
  }
  await done(page);
});

it('is tasks alone with Three tabs off', async () => {
  const page = await open('?off');
  await page.waitForTimeout(500);
  expect(await order(page)).toEqual(['Order beans', 'Call Dana']);
  expect(await page.getByRole('article').count()).toBe(0);
  expect(await page.getByText(/needs? you/).count()).toBe(0);
  await done(page);
});
