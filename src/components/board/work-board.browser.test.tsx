/**
 * Home's tabs and its Board (docs/home-tabs.md), in a real browser: the real
 * dashboard state, tabs, columns, cards, hooks and toasts over a small
 * synthetic Home. Only the chat itself is a stand-in, a message box that tells
 * the board it answered the way the real one does, and what's in the other
 * two tabs (`home-tabs.browser.test.tsx` has the third).
 */
import type { Plugin } from 'esbuild';
import type { Page, Route } from 'playwright-core';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import type { ChatTurnStatus } from '@/lib/sessions/turn-status';
import { browserFixture } from '@/test/fixtures/browser-fixture';
import { BROWSER_SETUP_MS, testTimeouts } from '@/test/fixtures/browser-timeouts';

const STUBS = `
  import { useMemo, useState, useSyncExternalStore } from 'react';
  import { useQueryClient } from '@tanstack/react-query';
  import { useAnswerPlace } from '@/contexts/answered-context';
  import { useWorkNavigation } from '@/contexts/work-context';
  import { RAIL_KEY } from '@/hooks/use-workspaces';
  import { sessionsApi } from '@/lib/api/sessions';
  import { PendingInputArea } from '@/components/chat-ui/pending-input-area';
  const changed = () => window.dispatchEvent(new Event('address'));
  for (const name of ['pushState', 'replaceState']) { const real = history[name].bind(history); history[name] = (...args) => { real(...args); changed(); }; }
  window.addEventListener('popstate', changed);
  const useSearch = () => useSyncExternalStore((fn) => { window.addEventListener('address', fn); return () => window.removeEventListener('address', fn); }, () => location.search);
  export const useSearchParams = () => { const search = useSearch(); return useMemo(() => new URLSearchParams(search), [search]); };
  export const usePathname = () => '/';
  export const useRouter = () => ({ push() {}, replace() {} });
  export const PanelLayout = ({ only, tabs }) => <p>{tabs ? 'Panels: ' + tabs.showing.a + ' and ' + tabs.showing.b : only ? 'Chat and deck' : 'Home as it was'}</p>;
  export const ContentPanel = ({ mobileTab }) => <p>Panel: {mobileTab ?? 'shown'}</p>;
  export const DocumentsPage = () => <p>Editor</p>;
  export function AgentBesideChat({ chatId, onOpenFull }) {
    const place = useAnswerPlace();
    const qc = useQueryClient();
    const { openExecution } = useWorkNavigation();
    const [text, setText] = useState('');
    const send = async () => {
      await sessionsApi.sendMessage(chatId, text, { sentFrom: place?.sentFrom });
      void qc.invalidateQueries({ queryKey: RAIL_KEY });
      setText('');
      place?.onAnswered(chatId, 'message');
    };
    return <section aria-label={'Chat ' + chatId}><button onClick={() => onOpenFull(chatId)}>Full view</button><button onClick={() => openExecution('plan')}>A link to Price tiers</button>
      {chatId === 'seeds' && <PendingInputArea sessionId={chatId} />}
      <textarea aria-label="Message" value={text} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void send(); } }} /></section>;
  }
`;
const stubs: Plugin = { name: 'stubs', setup(api) {
  api.onResolve({ filter: /^(@\/lib\/navigation|@\/components\/dashboard\/(content-panel|panel-layout)|@\/components\/(agents\/agent-beside-chat|documents\/documents-page))$/ }, () => ({ path: 'stubs', namespace: 'stubs' }));
  api.onLoad({ filter: /.*/, namespace: 'stubs' }, () => ({ contents: STUBS, loader: 'tsx', resolveDir: process.cwd() }));
} };

let fixture: Awaited<ReturnType<typeof browserFixture>>;
beforeAll(async () => {
  fixture = await browserFixture(`
    import { createRoot } from 'react-dom/client';
    import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
    import { TipProvider } from '@/components/ui/tip';
    import { Toaster } from '@/components/system/toast';
    import { ConfirmProvider } from '@/components/system/confirm-dialog';
    import { DashboardProvider, useDashboard } from '@/contexts/dashboard-context';
    import { useRailContextHydrate } from '@/hooks/use-rail-context-hydrate';
    import { useViewportTier } from '@/hooks/use-viewport-tier';
    import { HomeTabScreen } from '@/components/dashboard/home-tabs';
    import { MobileTabBar } from '@/components/mobile/mobile-tab-bar';
    import { PanelLayout } from '@/components/dashboard/panel-layout';
    import { closeTaskBoard, openTaskBoard } from '@/lib/client/task-board';
    window.taskBoard = { open: openTaskBoard, close: closeTaskBoard };
    function Page() {
      useRailContextHydrate();
      const home = useDashboard();
      const tier = useViewportTier();
      window.home = home;
      return <div className="flex h-dvh flex-col">
        <main className="flex min-h-0 flex-1 flex-col">
          {home.activeSessionId ? <p>Page: {home.activeSessionId} <button onClick={home.goHome}>Close chat</button></p>
            : tier && (home.homeTab ? <HomeTabScreen tablet={tier === 'tablet'} /> : <PanelLayout />)}
        </main>
        {tier === 'phone' && <MobileTabBar />}
      </div>;
    }
    const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    // What the Home's live events do: read again what changed.
    window.homeChanged = () => client.invalidateQueries();
    createRoot(document.getElementById('root')).render(<QueryClientProvider client={client}>
      <TipProvider><ConfirmProvider><DashboardProvider><Page /></DashboardProvider></ConfirmProvider><Toaster position="bottom-left" /></TipProvider></QueryClientProvider>);
  `, [stubs], { css: true });
}, BROWSER_SETUP_MS);
afterAll(async () => { await fixture?.close(); });

const LONG = 'a-name-with-no-spaces-in-it-at-all-'.repeat(8);
interface Row { id: string; label: string; turnStatus: ChatTurnStatus | null; lastActivityAt: string; lastOutcomeEventAt: string | null; lastViewedAt: string | null; [key: string]: unknown }
interface Sent { id: string; content: string; sentFrom?: string }
/** The IDs messages came with, in order. The same one twice is the same message. */
let eventIds: string[];
let rows: Row[];
let agents: { id: string; name: string; attachments: []; emoji: string; areaId: null }[];
let pending: Set<string>;
let running: Set<string>;
let sent: Sent[];
let answered: unknown[];
let failSend: boolean;
let failSettle: boolean;
/** Its agent takes a while to start: the message is in, and nothing runs yet. */
let startsLate: boolean;
let cards: Record<string, object>;
let asked: Record<string, object>;
let mainChats: object[];
/** Archived since the page opened, by chat. */
let archived: Map<string, Row>;
/** More questions the chat that's stopped is waiting on, newest last. */
let alsoPending: string[];
/** Set to hold a message at the door (the Home has it, and hasn't said so), or an archive before it. */
let slow: Promise<void> | null;
let unknown: string[];
const errors: string[] = [];

const day = (n: number) => new Date(Date.now() - n * 3_600_000).toISOString();
const row = (id: string, label: string, hours: number, extra: Partial<Row> = {}): Row => ({
  id, label, executionId: `work-${id}`, workspaceId: 'shop', workspaceName: 'Coffee shop', workspaceAttachments: [], workspaceEmoji: '☕', workspaceAreaId: null,
  status: 'active', surfaceKind: null, startedAt: day(hours + 1), lastActivityAt: day(hours), lastOutcomeEventAt: null, unreadMarkerAt: null, lastViewedAt: day(0), turnStatus: null, prNumber: null, ...extra,
});
const ask = (line: string, hours: number, extra: Partial<ChatTurnStatus> = {}): Partial<Row> => ({ turnStatus: { line, needsYou: true, effort: 'quick', unblocks: null, at: day(hours), ...extra } });
const unread = (hours: number) => ({ lastOutcomeEventAt: day(hours), lastViewedAt: day(hours + 1) });

beforeEach(() => {
  rows = [
    row('sync', 'Fix the sync', 1, ask('Open the PR, or test it first?', 1, { unblocks: 'testers can update' })),
    row('page', 'Landing page', 2, ask('Merge PR #12', 2)),
    row('plan', 'Price tiers', 3, ask('Read the plan and pick the prices', 3, { effort: 'block' })),
    row('seeds', 'Seed order', 4, { waitingOn: 'Which tomato goes in the second bed?' }),
    row('stock', 'Green stock', 5, { ...unread(5), turnStatus: { line: 'Two weeks of beans left', needsYou: false, effort: null, unblocks: null, at: day(5) } }),
    row('photos', 'Photo cleanup', 6, unread(6)),
    row('tests', 'Slow tests', 7),
    row('old', 'Something read', 8),
  ];
  agents = [{ id: 'shop', name: 'Coffee shop', attachments: [], emoji: '☕', areaId: null }, { id: 'garden', name: 'Garden club', attachments: [], emoji: '🌱', areaId: null }];
  pending = new Set(['seeds']);
  running = new Set(['tests']);
  sent = [];
  eventIds = [];
  answered = [];
  failSettle = false;
  unknown = [];
  errors.length = 0;
  failSend = false;
  startsLate = false;
  mainChats = [];
  archived = new Map();
  alsoPending = [];
  slow = null;
  asked = { page: { pulls: [pull('acme/site', 12)], over: false } };
  cards = {
    sync: { lastReply: 'Fixed on two commits. All six tests pass.', nextStep: null, decision: { question: 'Open the PR, or test it first?', options: [{ label: 'Open the PR', message: 'Open the PR now.', recommended: true }, { label: 'Test it first', message: 'Test it on a phone first.' }] } },
    photos: { lastReply: 'Cleaned up two hundred.', nextStep: null, decision: null },
    stock: { lastReply: 'You have 138 kg left.', nextStep: { label: 'Order more', message: 'Order ten more bags.' }, decision: null },
  };
});

const pull = (repo: string, number: number, state = 'OPEN') => ({ repo, number, url: `https://example.com/${repo}/pull/${number}`, state, checks: 'SUCCESS' });
const find = (id: string) => rows.flatMap((r) => [r, ...((r.otherTabs as Row[] | undefined) ?? [])]).find((r) => r.id === id) ?? mainChats.find((c) => (c as Row).id === id) as Row;
/** A message reached a chat: its ask is answered, it's read, and its agent is on it. */
function take(id: string) { Object.assign(find(id), { turnStatus: null, waitingOn: undefined, lastViewedAt: day(0) }); pending.delete(id); if (!startsLate) running.add(id); }

async function home(route: Route) {
  const url = new URL(route.request().url());
  const procedure = url.pathname.split('/api/trpc/')[1];
  const input = JSON.parse(route.request().postData() || url.searchParams.get('input') || '{}');
  const id: string = input?.params?.id;
  const reply = (data: unknown) => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ result: { data } }) });
  switch (procedure) {
    case 'sessions.railGet': return reply({ sessions: rows, pendingSessionIds: [...pending], runningSessionIds: [...running], continuingSessionIds: [], backgroundSessionIds: [], backgroundChats: [], mainChats, homeChat: null, resultReviewAttention: [] });
    case 'workspaces.list': return reply(agents);
    case 'sessions.boardCardGet': return reply(cards[id] ?? { lastReply: null, nextStep: null, decision: null });
    case 'sessions.askPullsGet': return reply(asked[id] ?? { pulls: [], over: false });
    case 'sessions.runtimeStatusGet': return reply({ canAnswer: true, canApprove: true });
    case 'sessions.pendingInputGet': return reply(pending.has(id) ? ['Which tomato goes in the second bed?', ...alsoPending].map((question) => ({ kind: 'question', requestId: question, sessionId: id, toolUseId: question, originalInput: {}, createdAt: day(4), questions: [{ header: 'Tomatoes', question, options: [{ label: 'Sungold' }, { label: 'San Marzano' }] }] })) : []);
    case 'sessions.pendingInputRequestIdPost': answered.push(input.body); if (!alsoPending.pop()) take(id); return reply({ ok: true });
    case 'sessions.messagesPost':
      eventIds.push(input.body.id);
      if (failSend) return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: { message: 'The Home is asleep', code: -32603, data: { code: 'INTERNAL_SERVER_ERROR', httpStatus: 500 } } }) });
      sent.push({ id, content: input.body.content, sentFrom: input.body.sentFrom }); take(id);
      await slow;
      return reply({ ok: true });
    case 'sessions.readPost': Object.assign(find(id), { lastViewedAt: day(0) }); return reply({ ok: true });
    case 'sessions.settleAskPost': {
      const chat = find(id);
      if (failSettle) return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: { message: 'The Home is asleep', code: -32603, data: { code: 'INTERNAL_SERVER_ERROR', httpStatus: 500 } } }) });
      if (chat.turnStatus?.at === input.body.at) chat.turnStatus = { ...chat.turnStatus!, needsYou: !input.body.settled };
      return reply({ turnStatus: chat.turnStatus });
    }
    case 'sessions.archivePost': await slow; archived.set(id, find(id)); rows = rows.filter((r) => r.id !== id); return reply({ id });
    case 'sessions.continuePost': rows.push(archived.get(id)!); archived.delete(id); return reply({ id, worktreePath: null });
    case 'areas.list': case 'tasks.deadlines': case 'sessions.needsReviewGet': return reply([]);
    case 'userState.list': return reply({});
    case 'sessions.get': return reply({ ...find(id), prNumber: find(id)?.prNumber ?? null });
    default: unknown.push(procedure); return reply(null);
  }
}

async function open(search = '?home=board', { width = 1280, height = 1000, storage = { 'ri.home.tabs': '1' } as Record<string, string>, reducedMotion = 'no-preference' as 'no-preference' | 'reduce' } = {}): Promise<Page> {
  const context = await fixture.browser.newContext({ viewport: { width, height }, reducedMotion });
  await context.addInitScript((saved) => { for (const [key, value] of Object.entries({ 'ri.client.apiTransport': 'http', ...saved })) if (localStorage.getItem(key) === null) localStorage.setItem(key, value); }, storage);
  const page = await context.newPage();
  testTimeouts(page, 8_000);
  page.on('pageerror', (error) => errors.push(error.message));
  await page.route('**/api/trpc/**', home);
  await page.goto(`${fixture.url}/${search}`);
  return page;
}
const column = (page: Page, name: string) => page.getByRole('region', { name, exact: true });
const card = (page: Page, title: string) => page.getByRole('article', { name: `Coffee shop: ${title}`, exact: true });
const titles = (page: Page, name: string) => column(page, name).getByRole('article').evaluateAll((all) => all.map((one) => one.getAttribute('aria-label')!.replace('Coffee shop: ', '')));
/** Open the answer on a card: the first of the buttons that show when you point at it. */
async function reply(page: Page, title: string) {
  await card(page, title).hover();
  await card(page, title).getByRole('button', { name: /^(Reply|Answer)$/ }).click();
  return card(page, title).getByRole('textbox', { name: `Reply to ${title}` });
}
async function press(page: Page, title: string, name: string) {
  await card(page, title).hover();
  await card(page, title).getByRole('button', { name, exact: true }).click();
}
/** Answer the question an agent is stopped on, from its card. */
async function answerSeeds(page: Page) {
  await reply(page, 'Seed order');
  await card(page, 'Seed order').getByText('Sungold').click();
  await card(page, 'Seed order').getByRole('button', { name: 'Submit' }).click();
  await expect.poll(() => answered.length).toBe(1);
  await changed(page);
  await column(page, 'Working').getByRole('article', { name: 'Coffee shop: Seed order' }).waitFor();
}
const changed = (page: Page) => page.evaluate(() => (window as unknown as { homeChanged: () => void }).homeChanged());
const tab = (page: Page, name: string | RegExp) => page.getByRole('group', { name: 'Home' }).getByRole('button', { name });
const chat = (page: Page, id: string) => page.getByRole('region', { name: `Chat ${id}`, exact: true });
const address = (page: Page, name: string) => page.evaluate((key) => new URLSearchParams(location.search).get(key), name);
const closed = async (page: Page) => { expect(errors).toEqual([]); expect(unknown).toEqual([]); await page.context().close(); };

it('keeps each card to what it asks, how big it is, and one line of why', async () => {
  const page = await open();
  await card(page, 'Photo cleanup').getByText('Cleaned up two hundred').waitFor();
  // The quick ones first, after what an agent is stopped on.
  expect(await titles(page, 'Needs you')).toEqual(['Seed order', 'Fix the sync', 'Landing page', 'Price tiers']);
  expect(await titles(page, 'Finished')).toEqual(['Green stock', 'Photo cleanup']);
  expect(await titles(page, 'Working')).toEqual(['Slow tests']);
  // What it says comes first in the page, so it's the first thing Tab and a screen reader get to. On screen the agent is above it.
  const words = async (title: string) => (await card(page, title).innerText()).split('\n').filter((word) => word && word !== '☕');
  expect(await words('Seed order')).toEqual(['Which tomato goes in the second bed?', 'Coffee shop', 'Paused', 'Seed order']);
  expect(await words('Fix the sync')).toEqual(['Open the PR, or test it first?', 'Coffee shop', 'Quick', 'Unblocks: testers can update']);
  expect(await words('Price tiers')).toEqual(['Read the plan and pick the prices', 'Coffee shop', 'Long']);
  // A line says it all. Without one, the reply does.
  expect(await words('Green stock')).toEqual(['Two weeks of beans left', 'Coffee shop', '5h']);
  expect(await words('Photo cleanup')).toEqual(['Photo cleanup', 'Coffee shop', '6h', 'Cleaned up two hundred.']);
  expect(await words('Slow tests')).toEqual(['Slow tests', 'Coffee shop', '7h']);
  const topOf = (text: string) => card(page, 'Fix the sync').getByText(text, { exact: true }).evaluate((one) => one.getBoundingClientRect().top);
  expect(await topOf('Coffee shop')).toBeLessThan(await topOf('Open the PR, or test it first?'));
  // Nothing to press until you point at one, and pointing at it moves nothing.
  expect(await page.locator('[data-work-board] textarea').count()).toBe(0);
  const actions = card(page, 'Fix the sync').getByRole('button', { name: 'Reply' }).locator('..');
  const [opacity, height] = [() => actions.evaluate((box) => getComputedStyle(box).opacity), async () => (await card(page, 'Fix the sync').boundingBox())!.height];
  const before = await height();
  expect(await opacity()).toBe('0');
  await card(page, 'Fix the sync').hover();
  await expect.poll(opacity).toBe('1');
  expect(await height()).toBe(before);
  // A working chat isn't waiting for anything.
  expect(await card(page, 'Slow tests').getByRole('button').count()).toBe(1);
  await closed(page);
});

it('goes between its three tabs, and Back, reload and closing a chat come back to the one you were on', async () => {
  const page = await open('');
  await page.getByText('Chat and deck').waitFor();
  expect(await page.getByRole('group', { name: 'Home' }).getByRole('button').allInnerTexts()).toEqual(['Coordinator', 'Board\n4', 'My stuff']);
  await tab(page, 'Board, 4 need you').click();
  await column(page, 'Needs you').waitFor();
  expect(await address(page, 'home')).toBe('board');
  await tab(page, 'My stuff').click();
  await page.getByText('Panels: tasks and notes').waitFor();
  expect(await address(page, 'home')).toBe('mine');
  await page.reload();
  await page.getByText('Panels: tasks and notes').waitFor();
  await page.goBack();
  await column(page, 'Needs you').waitFor();
  await page.goBack();
  await page.getByText('Chat and deck').waitFor();

  // The tabs are Home's: a chat's own page has none, and closing it goes back to Board.
  await page.goForward();
  await card(page, 'Landing page').getByRole('button', { name: 'Merge PR #12', exact: true }).click();
  await page.getByRole('button', { name: 'Full view' }).click();
  await page.getByText('Page: page').waitFor();
  expect(await page.getByRole('group', { name: 'Home' }).count()).toBe(0);
  await page.getByRole('button', { name: 'Close chat' }).click();
  await column(page, 'Needs you').waitFor();
  expect(await address(page, 'chat')).toBeNull();
  // Ri's own ways to something in Home go to its tab, as one step.
  const length = await page.evaluate(() => history.length);
  await page.evaluate(() => { const { home } = window as unknown as { home: { showPanelTab: (tab: string) => void } }; home.showPanelTab('stream'); });
  await page.getByText('Panels: tasks and stream').waitFor();
  await page.evaluate(() => { const { home } = window as unknown as { home: { openExecution: (id: string) => void; goHome: () => void; showPanelTab: (tab: string) => void } }; home.openExecution('page'); });
  await page.getByText('Page: page').waitFor();
  await page.evaluate(() => { const { home } = window as unknown as { home: { goHome: () => void; showPanelTab: (tab: string) => void } }; home.goHome(); home.showPanelTab('deck'); });
  await page.getByText('Chat and deck').waitFor();
  expect(await page.evaluate(() => history.length)).toBe(length + 3);
  await closed(page);
});

it('says when everything an ask named is in, with one button to take it off', async () => {
  Object.assign(find('plan'), ask('Merge app#7 and site#12, then restart the shop', 3));
  asked.plan = { pulls: [pull('acme/app', 7, 'MERGED'), pull('acme/site', 12, 'MERGED')], over: true };
  cards.plan = { lastReply: null, nextStep: null, decision: { question: 'Merge them?', options: [{ label: 'Merge both', message: 'Merge both.' }, { label: 'Undo the change', message: 'Undo it.' }] } };
  cards.page = { lastReply: null, nextStep: { label: 'Merge PR #12', message: 'Merge it.' }, decision: null };
  const page = await open();
  await card(page, 'Price tiers').getByText('#7 and #12 merged').waitFor();
  // A button to merge goes once they're in, and stays while they're open.
  await reply(page, 'Price tiers');
  expect(await card(page, 'Price tiers').getByRole('link').allInnerTexts()).toEqual(['app#7 · merged', 'site#12 · merged']);
  await card(page, 'Price tiers').getByRole('button', { name: 'Undo the change' }).waitFor();
  expect(await card(page, 'Price tiers').getByRole('button', { name: 'Merge both' }).count()).toBe(0);
  await reply(page, 'Landing page');
  await card(page, 'Landing page').getByRole('link', { name: '#12 · checks passed' }).waitFor();
  await card(page, 'Landing page').getByRole('button', { name: 'Merge PR #12', exact: true }).last().waitFor();
  // Answering another put the first away, with its line back.
  await card(page, 'Price tiers').getByText('#7 and #12 merged').waitFor();
  await card(page, 'Price tiers').getByRole('button', { name: 'Done', exact: true }).last().click();
  await expect.poll(() => titles(page, 'Needs you')).toEqual(['Seed order', 'Fix the sync', 'Landing page']);
  expect(sent).toEqual([]);
  await closed(page);
});

it('answers on one card at a time, without opening the chat', async () => {
  const page = await open();
  let box = await reply(page, 'Landing page');
  await expect.poll(() => box.evaluate((field) => field === document.activeElement)).toBe(true);
  // Opening another puts the first away, and its words are there when you come back.
  await box.fill('Looks good.');
  await reply(page, 'Fix the sync');
  expect(await page.locator('[data-work-board] textarea').count()).toBe(1);
  box = await reply(page, 'Landing page');
  expect(await box.inputValue()).toBe('Looks good.');
  await box.fill('Looks good. Merge it.');
  await box.press('Enter');
  await column(page, 'Working').getByRole('article', { name: 'Coffee shop: Landing page' }).waitFor();
  await reply(page, 'Fix the sync');
  await card(page, 'Fix the sync').getByRole('button', { name: 'Open the PR', exact: true }).click();
  await column(page, 'Working').getByRole('article', { name: 'Coffee shop: Fix the sync' }).waitFor();
  await reply(page, 'Green stock');
  await card(page, 'Green stock').getByRole('button', { name: 'Order more' }).click();
  await column(page, 'Working').getByRole('article', { name: 'Coffee shop: Green stock' }).waitFor();
  expect(sent).toEqual([
    { id: 'page', content: 'Looks good. Merge it.', sentFrom: 'board_card' },
    { id: 'sync', content: 'Open the PR now.', sentFrom: 'board_card' },
    { id: 'stock', content: 'Order ten more bags.', sentFrom: 'board_card' },
  ]);
  // A question it's stopped on, too.
  await answerSeeds(page);
  expect(answered).toEqual([{ allow: true, answers: { 'Which tomato goes in the second bed?': 'Sungold' } }]);
  expect(await address(page, 'chat')).toBeNull();
  await closed(page);
});

it('keeps your words when a reply fails, or the page reloads', async () => {
  const page = await open();
  failSend = true;
  let box = await reply(page, 'Landing page');
  await box.fill('Merge it, and thank you');
  await box.press('Enter');
  await page.getByText("Couldn't send your reply").waitFor();
  expect(await box.inputValue()).toBe('Merge it, and thank you');
  await page.reload();
  box = await reply(page, 'Landing page');
  expect(await box.inputValue()).toBe('Merge it, and thank you');
  failSend = false;
  await box.press('Enter');
  await column(page, 'Working').getByRole('article', { name: 'Coffee shop: Landing page' }).waitFor();
  expect(sent).toHaveLength(1);
  // The same message both times, so one that had landed isn't there twice. The same word to its next question is a new one.
  failSend = true;
  running.delete('page');
  Object.assign(find('page'), ask('Merge PR #13 too?', 0));
  await changed(page);
  box = await reply(page, 'Landing page');
  await box.fill('Yes');
  await box.press('Enter');
  await expect.poll(() => eventIds.length).toBe(3);
  failSend = false;
  Object.assign(find('page'), ask('Delete the branch?', 0));
  await page.reload();
  box = await reply(page, 'Landing page');
  await card(page, 'Landing page').getByText('Delete the branch?').waitFor();
  await box.press('Enter');
  await expect.poll(() => eventIds.length).toBe(4);
  expect(eventIds[1]).toBe(eventIds[0]);
  expect(new Set(eventIds).size).toBe(3);
  await closed(page);
});

it('opens a chat over the board, brings up the next once you answer, and ends at the last', async () => {
  const page = await open();
  await card(page, 'Fix the sync').getByRole('button', { name: 'Open the PR, or test it first?' }).click();
  await chat(page, 'sync').waitFor();
  await page.getByText('Needs you · 2 of 4').waitFor();
  // In its card's words, whatever the chat is called.
  expect(await page.locator('[data-board-line]').innerText()).toBe('Open the PR, or test it first?');
  expect(await address(page, 'chat')).toBe('sync');
  // The question it skipped is answered on its card meanwhile, so it isn't brought up.
  await answerSeeds(page);
  await chat(page, 'sync').getByRole('textbox').fill('Open it');
  await chat(page, 'sync').getByRole('textbox').press('Enter');
  await chat(page, 'page').waitFor();
  expect(sent).toEqual([{ id: 'sync', content: 'Open it', sentFrom: 'board_chat' }]);

  // Back to add something, then on.
  await page.getByRole('button', { name: 'Go back' }).click();
  await chat(page, 'sync').waitFor();
  await page.keyboard.press('Alt+KeyJ');
  await chat(page, 'page').waitFor();
  await page.keyboard.press('Alt+KeyK');
  await chat(page, 'sync').waitFor();
  await page.keyboard.press('Alt+KeyJ');
  await chat(page, 'page').getByRole('textbox').fill('Merge');
  await chat(page, 'page').getByRole('textbox').press('Enter');
  await chat(page, 'plan').getByRole('textbox').fill('Use the middle one');
  await chat(page, 'plan').getByRole('textbox').press('Enter');
  await page.getByText('That was the last one in Needs you').waitFor();
  expect(await address(page, 'chat')).toBeNull();
  expect(await address(page, 'home')).toBe('board');
  await column(page, 'Needs you').getByText('Nothing is waiting on you').waitFor();
  await closed(page);
});

it('takes an ask off without a reply, and puts it back', async () => {
  const page = await open();
  await press(page, 'Landing page', 'Done');
  await page.getByText('Taken off Needs you').waitFor();
  expect(await titles(page, 'Needs you')).not.toContain('Landing page');
  await page.getByRole('button', { name: 'Undo' }).click();
  await column(page, 'Needs you').getByRole('article', { name: 'Coffee shop: Landing page' }).waitFor();
  expect(sent).toEqual([]);

  // From the open chat it goes on to the next.
  await card(page, 'Fix the sync').getByRole('button', { name: 'Open the PR, or test it first?' }).click();
  await page.locator('[data-board-chat]').getByRole('button', { name: 'Done' }).click();
  await chat(page, 'page').waitFor();
  // When the Home doesn't take it, you stay where you are, and the ask does too.
  failSettle = true;
  await page.locator('[data-board-chat]').getByRole('button', { name: 'Done' }).click();
  await page.getByText("Couldn't update the chat").waitFor();
  await chat(page, 'page').waitFor();
  await column(page, 'Needs you').getByRole('article', { name: 'Coffee shop: Landing page' }).waitFor();
  await closed(page);
});

it("keeps a finished chat's card in place while you read it, and takes it off after", async () => {
  const page = await open();
  await card(page, 'Green stock').getByRole('button', { name: 'Two weeks of beans left' }).click();
  await chat(page, 'stock').waitFor();
  find('stock').lastViewedAt = day(0);
  await changed(page);
  await page.getByText('Finished · 1 of 2').waitFor();
  expect(await titles(page, 'Finished')).toEqual(['Green stock', 'Photo cleanup']);
  await page.getByRole('button', { name: 'Next chat' }).click();
  await chat(page, 'photos').waitFor();
  await page.locator('[data-board-chat]').getByRole('button', { name: 'Archive' }).click();
  await page.getByText('That was the last one in Finished').waitFor();
  expect(rows.map((r) => r.id)).not.toContain('photos');
  await closed(page);
});

it('puts away what is open with Esc, back to its card, and never over what you typed', async () => {
  const page = await open();
  await card(page, 'Landing page').getByRole('button', { name: 'Merge PR #12', exact: true }).click();
  const box = chat(page, 'page').getByRole('textbox');
  await box.fill('Half a thought');
  await box.press('Escape');
  expect(await address(page, 'chat')).toBe('page');
  await box.fill('');
  await box.press('Escape');
  await chat(page, 'page').waitFor({ state: 'detached' });
  const focused = () => page.evaluate(() => document.activeElement?.closest('article')?.getAttribute('aria-label'));
  await expect.poll(focused).toBe('Coffee shop: Landing page');

  const answer = await reply(page, 'Fix the sync');
  await answer.press('Escape');
  await answer.waitFor({ state: 'detached' });
  await expect.poll(focused).toBe('Coffee shop: Fix the sync');
  expect(await address(page, 'home')).toBe('board');
  await closed(page);
});

it('comes back with Back after the full view, and picks up at the same chat after a reload', async () => {
  const page = await open();
  await card(page, 'Landing page').getByRole('button', { name: 'Merge PR #12', exact: true }).click();
  await page.reload();
  await chat(page, 'page').waitFor();
  await page.getByText('Needs you · 3 of 4').waitFor();
  await page.getByRole('button', { name: 'Full view' }).click();
  await page.getByText('Page: page').waitFor();
  expect(await address(page, 'home')).toBeNull();
  await page.goBack();
  await chat(page, 'page').waitFor();
  await page.getByText('Needs you · 3 of 4').waitFor();
  // A reload in the full view still knows which tab closing it goes to.
  await page.getByRole('button', { name: 'Full view' }).click();
  await page.getByText('Page: page').waitFor();
  await page.reload();
  await page.getByRole('button', { name: 'Close chat' }).click();
  await column(page, 'Needs you').waitFor();
  await closed(page);
});

it('archives with a way back, and only one chat for a double-click', async () => {
  let land = () => {};
  slow = new Promise((resolve) => { land = resolve; });
  const page = await open();
  await card(page, 'Fix the sync').hover();
  // The next card slides under the pointer between the two clicks.
  const at = (await card(page, 'Fix the sync').getByRole('button', { name: 'Archive' }).boundingBox())!;
  const [x, y] = [at.x + at.width / 2, at.y + at.height / 2];
  await page.mouse.click(x, y);
  await expect.poll(() => titles(page, 'Needs you')).toEqual(['Seed order', 'Landing page', 'Price tiers']);
  await expect.poll(() => page.evaluate(([left, top]) => document.elementFromPoint(left, top)?.closest('article')?.getAttribute('aria-label'), [x, y])).toBe('Coffee shop: Landing page');
  await page.mouse.move(x, y);
  await page.mouse.down({ clickCount: 2 });
  await page.mouse.up({ clickCount: 2 });
  // It says so at once, and offers the way back once there's something to bring back.
  await page.getByText('Archiving…').waitFor();
  expect(await page.getByRole('button', { name: 'Undo' }).count()).toBe(0);
  land();
  await page.getByText('Archived').waitFor();
  expect(await page.getByText('Archiving…').count()).toBe(0);
  expect(archived.size).toBe(1);
  expect(await address(page, 'chat')).toBeNull();
  await page.getByRole('button', { name: 'Undo' }).click();
  await column(page, 'Needs you').getByRole('article', { name: 'Coffee shop: Fix the sync' }).waitFor();
  expect(archived.size).toBe(0);

  // The same with the buttons over the open chat, where the next chat comes up under them.
  await card(page, 'Fix the sync').locator('[data-board-open]').click();
  await page.locator('[data-board-chat]').getByRole('button', { name: 'Done' }).dblclick();
  await chat(page, 'page').waitFor();
  await page.waitForTimeout(300);
  expect(await titles(page, 'Needs you')).toEqual(['Seed order', 'Landing page', 'Price tiers']);
  await closed(page);
});

it('puts the open chat away with Back as with Close, and leaves nothing behind it', async () => {
  const page = await open('');
  await page.getByText('Chat and deck').waitFor();
  await tab(page, 'Board, 4 need you').click();
  await card(page, 'Fix the sync').locator('[data-board-open]').click();
  await chat(page, 'sync').waitFor();
  await page.getByRole('button', { name: 'Next chat' }).click();
  await chat(page, 'page').waitFor();
  // From chat to chat is one step.
  await page.goBack();
  await chat(page, 'page').waitFor({ state: 'detached' });
  expect(await address(page, 'home')).toBe('board');
  await page.goForward();
  await chat(page, 'page').waitFor();
  // Through its own page and back it's still that step.
  await page.getByRole('button', { name: 'Full view' }).click();
  await page.getByText('Page: page').waitFor();
  await page.goBack();
  await chat(page, 'page').waitFor();
  await page.getByRole('button', { name: 'Close chat' }).click();
  await chat(page, 'page').waitFor({ state: 'detached' });
  await expect.poll(() => address(page, 'chat')).toBeNull();

  // One closed and another opened before the first is gone from the address: the second is there, a step of its own.
  await card(page, 'Fix the sync').locator('[data-board-open]').click();
  await chat(page, 'sync').waitFor();
  await page.evaluate(() => { const { home } = window as unknown as { home: { showBoardChat: (id: string | null) => void } }; home.showBoardChat(null); home.showBoardChat('plan'); });
  await expect.poll(() => address(page, 'chat')).toBe('plan');
  await chat(page, 'plan').waitFor();
  // The task board over it writes the address too, and it's still that step after.
  await page.evaluate(() => (window as unknown as { taskBoard: { open: () => void } }).taskBoard.open());
  expect(await address(page, 'board')).not.toBeNull();
  await page.evaluate(() => (window as unknown as { taskBoard: { close: () => void } }).taskBoard.close());
  expect(await address(page, 'board')).toBeNull();
  await page.getByRole('button', { name: 'Close chat' }).click();
  await chat(page, 'plan').waitFor({ state: 'detached' });
  await expect.poll(() => address(page, 'chat')).toBeNull();
  await page.goBack();
  await page.getByText('Chat and deck').waitFor();
  await closed(page);
});

it("keeps your place in a column while you're on a chat's own page", async () => {
  rows.push(...Array.from({ length: 24 }, (_, i) => row(`more-${i}`, `Ask ${i}`, 10 + i, ask(`Is number ${i} right?`, 10 + i))));
  const page = await open('?home=board', { height: 700 });
  await card(page, 'Fix the sync').waitFor();
  const list = page.locator('[data-board-list="needsYou"]');
  const top = () => list.evaluate((box) => box.scrollTop);
  await list.evaluate((box) => { box.scrollTop = 900; });
  await expect.poll(top).toBeGreaterThan(800);
  const there = await list.evaluate((box) => { const edge = box.getBoundingClientRect(); return [...box.querySelectorAll('article')].find((one) => one.getBoundingClientRect().top > edge.top + 40)!.getAttribute('aria-label')!; });
  await page.getByRole('article', { name: there, exact: true }).locator('[data-board-open]').click();
  await page.getByRole('button', { name: 'Full view' }).click();
  await page.getByText(/^Page:/).waitFor();
  await page.goBack();
  await page.getByRole('article', { name: there, exact: true }).waitFor();
  await expect.poll(async () => { const [box, edge] = [await page.getByRole('article', { name: there, exact: true }).boundingBox(), await list.boundingBox()]; return !!box && !!edge && box.y >= edge.y - 60 && box.y < edge.y + edge.height; }).toBe(true);
  await closed(page);
});

it('keeps the keyboard on the board: the card first, then what you can do to it, and the next when it goes', async () => {
  startsLate = true;
  const page = await open();
  const focused = () => page.evaluate(() => { const at = document.activeElement; return `${at?.closest('article')?.getAttribute('aria-label')?.replace('Coffee shop: ', '')}: ${at?.getAttribute('aria-label') ?? at?.textContent}`; });
  await card(page, 'Fix the sync').locator('[data-board-open]').focus();
  await page.keyboard.press('Tab');
  await expect.poll(focused).toBe('Fix the sync: Reply');
  await page.keyboard.press('Enter');
  await card(page, 'Fix the sync').getByRole('textbox').fill('Open it');
  // What it's for stays while you answer.
  await card(page, 'Fix the sync').getByText('Unblocks: testers can update').waitFor();
  await page.keyboard.press('Enter');
  await card(page, 'Fix the sync').getByText("Sent. It's on it.").waitFor();
  await expect.poll(focused).toBe('Fix the sync: Open the PR, or test it first?');
  // Off to work, and the one now in its place has the keyboard.
  running.add('sync');
  await changed(page);
  await column(page, 'Working').getByRole('article', { name: 'Coffee shop: Fix the sync' }).waitFor();
  await expect.poll(focused).toBe('Landing page: Merge PR #12');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  await expect.poll(focused).toBe('Landing page: Done');
  await page.keyboard.press('Enter');
  await page.getByText('Taken off Needs you').waitFor();
  await expect.poll(focused).toBe('Price tiers: Read the plan and pick the prices');

  // Once you've clicked somewhere, it's yours to put back: a card leaving doesn't take it, or move the column.
  await page.keyboard.press('Tab');
  await page.keyboard.press('Enter');
  await card(page, 'Price tiers').getByRole('textbox').fill('The middle ones');
  await page.keyboard.press('Enter');
  await card(page, 'Price tiers').getByText("Sent. It's on it.").waitFor();
  await expect.poll(focused).toBe('Price tiers: Read the plan and pick the prices');
  // Beside the tabs, where nothing takes the keyboard.
  const tabs = (await page.getByRole('group', { name: 'Home' }).boundingBox())!;
  await page.mouse.click(tabs.x + tabs.width + 80, tabs.y + tabs.height / 2);
  await expect.poll(() => page.evaluate(() => document.activeElement === document.body)).toBe(true);
  running.add('plan');
  await changed(page);
  await column(page, 'Working').getByRole('article', { name: 'Coffee shop: Price tiers' }).waitFor();
  await page.waitForTimeout(200);
  expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true);
  await closed(page);
});

it('keeps replies gone quiet for a week behind one line, and never an ask', async () => {
  const week = 24 * 9;
  rows.push(row('ages', 'Old ask', week, { ...garden, ...ask('Pick a name', week) }), row('gone', 'Old reply', week, unread(week)));
  const page = await open();
  // An ask is yours until it's dealt with, so it stays, counts, and says how long it has waited.
  await page.getByRole('article', { name: 'Garden club: Old ask' }).getByText('Quick · 1w').waitFor();
  await tab(page, 'Board, 5 need you').waitFor();
  await agentMenu(page, 'All agents').click();
  await page.getByRole('menuitemradio', { name: 'Garden club, 1 needs you' }).waitFor();
  await page.keyboard.press('Escape');
  expect(await column(page, 'Needs you').getByRole('button', { name: /older/ }).count()).toBe(0);
  expect(await titles(page, 'Finished')).not.toContain('Old reply');
  await column(page, 'Finished').getByRole('button', { name: 'Show 1 older' }).click();
  await card(page, 'Old reply').waitFor();
  await column(page, 'Finished').getByRole('button', { name: 'Hide older' }).click();
  await card(page, 'Old reply').waitFor({ state: 'detached' });
  // Still open after a look at one on its own page.
  await column(page, 'Finished').getByRole('button', { name: 'Show 1 older' }).click();
  await card(page, 'Old reply').locator('[data-board-open]').click();
  await page.getByRole('button', { name: 'Full view' }).click();
  await page.getByText('Page: gone').waitFor();
  await page.goBack();
  await card(page, 'Old reply').waitFor();
  await column(page, 'Finished').getByRole('button', { name: 'Hide older' }).waitFor();
  await closed(page);
});

// ─── The right chat, and nothing lost ─────────────────────────

/** A second tab of a chat, with its own ask. */
const withTab = (id: string, label: string, first: Partial<Row>, second: Partial<Row>) => {
  const other = row(`${id}-2`, label, 2, { executionId: `work-${id}`, ...second });
  return row(id, label, 1, { ...first, otherTabs: [other] });
};

it('sends an answer to the chat you opened it for, even once its card is about another of its tabs', async () => {
  rows = [withTab('duo', 'Two asks', { ...ask('Send the invoice?', 1), ...unread(1) }, { ...ask('Delete the old list?', 2), ...unread(2) })];
  cards.duo = { lastReply: null, nextStep: null, decision: { question: 'Send it?', options: [{ label: 'Send it', message: 'Send the invoice.' }] } };
  const page = await open();
  await card(page, 'Two asks').getByText('Send the invoice?').waitFor();
  const box = await reply(page, 'Two asks');
  await box.fill('Yes, send');
  await card(page, 'Two asks').getByRole('button', { name: 'Send it', exact: true }).waitFor();
  // Read in another window, which leaves the other tab as the one behind the card.
  find('duo').lastViewedAt = day(0);
  await changed(page);
  await expect.poll(() => page.evaluate(() => performance.now() > 0)).toBe(true);
  await page.waitForTimeout(300);
  await box.press('Enter');
  await expect.poll(() => sent.length).toBe(1);
  expect(sent[0]).toMatchObject({ id: 'duo', content: 'Yes, send' });
  // The other one still asks, with a reply box and buttons of its own.
  await card(page, 'Two asks').getByText('Delete the old list?').waitFor();
  const other = await reply(page, 'Two asks');
  expect(await other.inputValue()).toBe('');
  expect(await card(page, 'Two asks').getByRole('button', { name: 'Send it', exact: true }).count()).toBe(0);
  await closed(page);
});

it("shows what the open tab asks, even once its card is about another of the chat's tabs", async () => {
  rows = [withTab('duo', 'Two asks', { ...ask('Send the invoice?', 1), ...unread(1) }, { ...ask('Delete the old list?', 2), ...unread(2) })];
  const page = await open();
  await card(page, 'Two asks').getByRole('button', { name: 'Send the invoice?' }).click();
  await chat(page, 'duo').waitFor();
  find('duo').lastViewedAt = day(0);
  await changed(page);
  await card(page, 'Two asks').getByText('Delete the old list?').waitFor();
  expect(await page.locator('[data-board-line]').innerText()).toBe('Send the invoice?');
  await closed(page);
});

it('archives the chat on screen, not the one whose link opened it, and goes back to that one', async () => {
  const page = await open();
  await card(page, 'Fix the sync').getByRole('button', { name: 'Open the PR, or test it first?' }).click();
  await chat(page, 'sync').getByRole('button', { name: 'A link to Price tiers' }).click();
  await chat(page, 'plan').waitFor();
  await page.locator('[data-board-chat]').getByRole('button', { name: 'Archive' }).click();
  await chat(page, 'sync').waitFor();
  expect(rows.map((r) => r.id)).toContain('sync');
  expect(rows.map((r) => r.id)).not.toContain('plan');
  await page.getByText('Needs you · 2 of 3').waitFor();
  await closed(page);
});

it('stays on a chat a link led to when an answer sent before that lands', async () => {
  let land = () => {};
  slow = new Promise((resolve) => { land = resolve; });
  const page = await open();
  const box = await reply(page, 'Fix the sync');
  await box.fill('Open it');
  await box.press('Enter');
  await expect.poll(() => sent.length).toBe(1);
  await card(page, 'Fix the sync').locator('[data-board-open]').click();
  await chat(page, 'sync').getByRole('button', { name: 'A link to Price tiers' }).click();
  await chat(page, 'plan').waitFor();
  land();
  await page.waitForTimeout(400);
  expect(await address(page, 'chat')).toBe('plan');
  await closed(page);
});

it("takes off one ask with Done, and leaves another tab's news unread", async () => {
  rows.unshift(withTab('duo', 'Two tabs', { ...ask('Send the invoice?', 1), ...unread(1) }, { ...unread(2), turnStatus: { line: 'The report is ready', needsYou: false, effort: null, unblocks: null, at: day(2) } }));
  const page = await open();
  await press(page, 'Two tabs', 'Done');
  await column(page, 'Finished').getByRole('article', { name: 'Coffee shop: Two tabs' }).getByText('The report is ready').waitFor();
  expect(Date.parse(find('duo-2').lastViewedAt!)).toBeLessThan(Date.parse(find('duo-2').lastOutcomeEventAt!));
  await closed(page);
});

it("keeps an answer you were typing to an agent's question while you look at another card", async () => {
  const page = await open();
  await reply(page, 'Seed order');
  await card(page, 'Seed order').getByRole('button', { name: /^Other/ }).click();
  await card(page, 'Seed order').getByRole('textbox', { name: 'Your answer' }).fill('Neither, plant basil');
  await reply(page, 'Fix the sync');
  await reply(page, 'Seed order');
  expect(await card(page, 'Seed order').getByRole('textbox', { name: 'Your answer' }).inputValue()).toBe('Neither, plant basil');
  await card(page, 'Seed order').getByRole('button', { name: 'Submit' }).click();
  await expect.poll(() => answered).toEqual([{ allow: true, answers: { 'Which tomato goes in the second bed?': 'Neither, plant basil' } }]);
  await closed(page);
});

it('starts empty the next time a chat asks, once your reply was sent', async () => {
  const page = await open();
  let box = await reply(page, 'Landing page');
  await box.fill('Looks good');
  await box.press('Enter');
  await column(page, 'Working').getByRole('article', { name: 'Coffee shop: Landing page' }).waitFor();
  running.delete('page');
  Object.assign(find('page'), ask('Now merge PR #13?', 0));
  await changed(page);
  await card(page, 'Landing page').getByText('Now merge PR #13?').waitFor();
  box = await reply(page, 'Landing page');
  expect(await box.inputValue()).toBe('');
  await closed(page);
});

it('goes through every question an agent is stopped on, on its card and over the board', async () => {
  alsoPending = ['And which one in the third?'];
  let page = await open();
  await reply(page, 'Seed order');
  const answer = async (scope = card(page, 'Seed order')) => { await scope.getByText('Sungold').click(); await scope.getByRole('button', { name: 'Submit' }).click(); };
  await card(page, 'Seed order').getByText('And which one in the third?').waitFor();
  // One more comes in while you answer, which nothing here has heard of yet.
  alsoPending = ['And in the fourth?', ...alsoPending];
  await answer();
  await card(page, 'Seed order').getByText('And in the fourth?').waitFor();
  await answer();
  await card(page, 'Seed order').getByText('Which tomato goes in the second bed?').last().waitFor();
  await answer();
  await card(page, 'Seed order').getByText("Sent. It's on it.").waitFor();
  expect(answered).toHaveLength(3);
  await closed(page);

  // The open chat stays for the second, and goes on after it.
  running.delete('seeds');
  pending.add('seeds');
  find('seeds').waitingOn = 'And which one in the third?';
  alsoPending = ['And which one in the third?'];
  page = await open('?home=board&chat=seeds');
  await chat(page, 'seeds').getByText('And which one in the third?').waitFor();
  await answer(chat(page, 'seeds'));
  await chat(page, 'seeds').getByText('Which tomato goes in the second bed?').waitFor();
  await answer(chat(page, 'seeds'));
  await chat(page, 'sync').waitFor();
  await closed(page);
});

it("leaves you where you've gone when a slow answer lands", async () => {
  let land = () => {};
  slow = new Promise((resolve) => { land = resolve; });
  const page = await open();
  await card(page, 'Fix the sync').getByRole('button', { name: 'Open the PR, or test it first?' }).click();
  await chat(page, 'sync').getByRole('textbox').fill('Open it');
  await chat(page, 'sync').getByRole('textbox').press('Enter');
  await expect.poll(() => sent.length).toBe(1);
  await tab(page, 'My stuff').click();
  await page.getByText('Panels: tasks and notes').waitFor();
  land();
  await page.waitForTimeout(400);
  expect(await address(page, 'home')).toBe('mine');
  await closed(page);
});

it("goes on after an answer in an agent's main chat, whose card stays while you read it", async () => {
  mainChats = [{ id: 'main-garden', workspaceId: 'garden', status: 'active', startedAt: day(9), lastActivityAt: day(1), unreadMarkerAt: null, waitingOn: null, ...unread(1) }];
  const page = await open();
  const garden = page.getByRole('article', { name: 'Garden club: Main chat' });
  await garden.locator('[data-board-open]').click();
  await chat(page, 'main-garden').waitFor();
  find('main-garden').lastViewedAt = day(0);
  await changed(page);
  await page.waitForTimeout(300);
  expect(await garden.count()).toBe(1);
  await chat(page, 'main-garden').getByRole('textbox').fill('Thanks');
  await chat(page, 'main-garden').getByRole('textbox').press('Enter');
  await chat(page, 'stock').waitFor();
  await closed(page);
});

it('is Home as it was until the trial is turned on', async () => {
  const page = await open('?home=board', { storage: {} });
  await page.getByText('Home as it was').waitFor();
  expect(await page.getByRole('group', { name: 'Home' }).count()).toBe(0);
  expect(await column(page, 'Needs you').count()).toBe(0);
  await page.context().close();
});

// ─── Motion ───────────────────────────────────────────────────

interface Seen { copies: number; at: number[]; trip: [from: number, to: number] | null; slid: boolean }
/** Watch every frame from here: what travels over the board, where it is, and whether anything slides within a column. */
const watch = (page: Page) => page.evaluate(() => {
  const seen: Seen = { copies: 0, at: [], trip: null, slid: false };
  Object.assign(window, { seen });
  const look = () => {
    const over = [...document.querySelector('[data-board-motion]')?.children ?? []];
    seen.copies = Math.max(seen.copies, over.length);
    if (over[0]) {
      const now = over[0].getBoundingClientRect().left;
      seen.at.push(now);
      // Where it set out from and where it's going, whichever frame this is.
      const by = (transform: string) => new DOMMatrix(transform).m41;
      const path = over[0].getAnimations().flatMap((one) => (one.effect as KeyframeEffect).getKeyframes()).findLast((frame) => String(frame.transform ?? 'none') !== 'none');
      const start = now - by(getComputedStyle(over[0]).transform);
      if (path) seen.trip = [start, start + by(String(path.transform))];
    }
    seen.slid ||= document.getAnimations().some((animation) => animation.id === 'board-shift');
    requestAnimationFrame(look);
  };
  look();
});
const seen = (page: Page) => page.evaluate(() => (window as unknown as { seen: Seen }).seen);
const left = async (page: Page, name: string) => (await column(page, name).locator('[data-board-list]').boundingBox())!.x;
/** Whether what travelled has landed: nothing left over the board, and the card itself showing. */
const landed = async (page: Page, title: string) => {
  await expect.poll(async () => (await seen(page)).copies).toBe(1);
  await expect.poll(() => page.locator('[data-board-motion] > *').count()).toBe(0);
  expect(await card(page, title).evaluate((one) => getComputedStyle(one).opacity)).toBe('1');
};

it('takes a card to its new column, from where it was, and closes the gap behind it', async () => {
  const page = await open();
  await card(page, 'Photo cleanup').getByText('Cleaned up two hundred').waitFor();
  const [from, to] = [await left(page, 'Needs you'), await left(page, 'Working')];
  await watch(page);
  Object.assign(find('sync'), { turnStatus: null });
  running.add('sync');
  await changed(page);
  await expect.poll(() => titles(page, 'Working')).toEqual(['Fix the sync', 'Slow tests']);
  await landed(page, 'Fix the sync');
  const { at, trip, slid } = await seen(page);
  // It sets out from the column it left, ends in the one it went to, and never turns back between them.
  expect(Math.abs(trip![0] - from)).toBeLessThan(2);
  expect(Math.abs(trip![1] - to)).toBeLessThan(2);
  expect(at).toEqual(at.toSorted((a, b) => a - b));
  expect(slid).toBe(true);
  await closed(page);
});

it('keeps an answered card where it is until its agent starts, then takes it from there', async () => {
  startsLate = true;
  const page = await open();
  const box = await reply(page, 'Landing page');
  await box.fill('Merge it');
  await watch(page);
  await box.press('Enter');
  await card(page, 'Landing page').getByText("Sent. It's on it.").waitFor();
  await changed(page);
  await expect.poll(() => tab(page, 'Board, 3 need you').count()).toBe(1);
  // It says what it said, in its place, with nothing left to press.
  expect(await titles(page, 'Needs you')).toEqual(['Seed order', 'Fix the sync', 'Landing page', 'Price tiers']);
  await card(page, 'Landing page').getByText('Merge PR #12').waitFor();
  expect((await seen(page)).copies).toBe(0);
  running.add('page');
  await changed(page);
  await column(page, 'Working').getByRole('article', { name: 'Coffee shop: Landing page' }).waitFor();
  await landed(page, 'Landing page');
  expect(await titles(page, 'Needs you')).toEqual(['Seed order', 'Fix the sync', 'Price tiers']);
  // Done already, and read: it's nowhere on the board, not back where it was answered.
  running.delete('page');
  await changed(page);
  await card(page, 'Landing page').waitFor({ state: 'detached' });
  await closed(page);
});

it('moves an answered card once, when the list still has its last reply as new', async () => {
  startsLate = true;
  const asNew = unread(2);
  Object.assign(find('page'), asNew);
  const page = await open();
  const box = await reply(page, 'Landing page');
  await box.fill('Merge it');
  await box.press('Enter');
  await card(page, 'Landing page').getByText("Sent. It's on it.").waitFor();
  Object.assign(find('page'), asNew);
  await changed(page);
  await expect.poll(() => tab(page, 'Board, 3 need you').count()).toBe(1);
  expect(await titles(page, 'Finished')).toEqual(['Green stock', 'Photo cleanup']);
  await watch(page);
  running.add('page');
  await changed(page);
  await column(page, 'Working').getByRole('article', { name: 'Coffee shop: Landing page' }).waitFor();
  await landed(page, 'Landing page');
  await closed(page);
});

it("doesn't move anything as it loads, when a lot has changed, or for someone who asked for less motion", async () => {
  let page = await open();
  await watch(page);
  await card(page, 'Photo cleanup').getByText('Cleaned up two hundred').waitFor();
  await page.waitForTimeout(400);
  expect(await seen(page)).toEqual({ copies: 0, at: [], trip: null, slid: false });
  // Away for lunch: five chats have moved on at once.
  for (const id of ['sync', 'page', 'plan', 'stock', 'photos']) take(id);
  await changed(page);
  await expect.poll(() => titles(page, 'Working')).toHaveLength(6);
  expect(await seen(page)).toEqual({ copies: 0, at: [], trip: null, slid: false });
  await closed(page);

  rows.push(row('late', 'Late one', 1, ask('Pick a color', 1)));
  page = await open('?home=board', { reducedMotion: 'reduce' });
  await card(page, 'Late one').waitFor();
  await watch(page);
  take('late');
  await changed(page);
  await column(page, 'Working').getByRole('article', { name: 'Coffee shop: Late one' }).waitFor();
  expect(await seen(page)).toEqual({ copies: 0, at: [], trip: null, slid: false });
  await closed(page);
});

it('leaves a phone as it was, whatever this browser chose', async () => {
  const page = await open('?home=board', { width: 390, height: 844 });
  await page.getByText('Home as it was').waitFor();
  const bar = page.getByRole('navigation', { name: 'Home' });
  await expect.poll(() => bar.getByRole('button').allInnerTexts()).toEqual(['Chat', '1\nAgents', '', 'Deck', 'More']);
  expect(await page.locator('[data-work-board]').count()).toBe(0);
  expect(await page.getByRole('group', { name: 'Home' }).count()).toBe(0);
  // Agents is where it was, and closing a chat stays in it.
  await bar.getByRole('button', { name: 'Agents' }).click();
  await page.evaluate(() => { (window as unknown as { home: { openExecution: (id: string) => void } }).home.openExecution('page'); });
  await page.getByText('Page: page').waitFor();
  await page.getByRole('button', { name: 'Close chat' }).click();
  await page.getByText('Home as it was').waitFor();
  expect(await bar.getByRole('button', { name: 'Agents' }).getAttribute('aria-current')).toBe('page');
  // The same window made wider has the tabs.
  await page.setViewportSize({ width: 1280, height: 900 });
  await tab(page, 'Board, 4 need you').waitFor();
  await closed(page);
});

// ─── One agent at a time ──────────────────────────────────────

const garden = { workspaceId: 'garden', workspaceName: 'Garden club', workspaceEmoji: '🌱' };
const agentMenu = (page: Page, now: string) => page.getByRole('button', { name: now, exact: true });
async function pick(page: Page, now: string, next: string | RegExp) {
  await agentMenu(page, now).click();
  await page.getByRole('menuitemradio', { name: next }).click();
}
const allTitles = (page: Page, name: string) => column(page, name).getByRole('article').evaluateAll((all) => all.map((one) => one.getAttribute('aria-label')!));

it('shows one agent at a time, and still counts everyone on the tab', async () => {
  rows.push(
    row('beds', 'Raised beds', 1, { ...garden, ...ask('Cedar or pine?', 1) }),
    row('newsletter', 'Newsletter', 2, { ...garden, ...ask('Send it now?', 2, { effort: 'minutes' }) }),
  );
  const page = await open();
  await tab(page, 'Board, 6 need you').waitFor();
  // The agents with something here, the most waiting on you first.
  await agentMenu(page, 'All agents').click();
  expect(await page.getByRole('menuitemradio').evaluateAll((all) => all.map((one) => one.getAttribute('aria-label') ?? one.textContent))).toEqual(['All agents', 'Coffee shop, 4 need you', 'Garden club, 2 need you']);
  await page.getByRole('menuitemradio', { name: 'Garden club' }).click();
  await expect.poll(() => allTitles(page, 'Needs you')).toEqual(['Garden club: Raised beds', 'Garden club: Newsletter']);
  await column(page, 'Finished').getByText('Nothing from Garden club').waitFor();
  expect(await allTitles(page, 'Working')).toEqual([]);
  expect(await tab(page, 'Board, 6 need you').count()).toBe(1);

  // Going through the column stays with the agent, and so does the full view and back.
  await column(page, 'Needs you').getByRole('button', { name: 'Cedar or pine?' }).click();
  await page.getByText('Needs you · 1 of 2').waitFor();
  await page.getByRole('button', { name: 'Full view' }).click();
  await page.getByText('Page: beds').waitFor();
  await page.goBack();
  await agentMenu(page, 'Agent: Garden club').waitFor();
  await page.getByText('Needs you · 1 of 2').waitFor();
  await chat(page, 'beds').getByRole('textbox').fill('Cedar');
  await chat(page, 'beds').getByRole('textbox').press('Enter');
  await chat(page, 'newsletter').getByRole('textbox').fill('Send it');
  await chat(page, 'newsletter').getByRole('textbox').press('Enter');
  await page.getByText('That was the last one from Garden club').waitFor();
  await expect.poll(() => allTitles(page, 'Working')).toEqual(['Garden club: Raised beds', 'Garden club: Newsletter']);
  await tab(page, 'Board, 4 need you').waitFor();

  // Another agent while a chat is open: on through that agent's.
  await pick(page, 'Agent: Garden club', 'All agents');
  await card(page, 'Fix the sync').getByRole('button', { name: 'Open the PR, or test it first?' }).click();
  await page.getByText('Needs you · 2 of 4').waitFor();
  await pick(page, 'All agents', /^Garden club/);
  await expect.poll(() => allTitles(page, 'Needs you')).toEqual([]);
  await chat(page, 'sync').waitFor();
  await page.keyboard.press('Escape');
  await chat(page, 'sync').waitFor({ state: 'detached' });
  // It isn't kept: a fresh start has everything.
  await page.reload();
  await agentMenu(page, 'All agents').waitFor();
  await card(page, 'Fix the sync').waitFor();
  await closed(page);
});

it('has nothing to pick with one agent on the board', async () => {
  const page = await open();
  await card(page, 'Fix the sync').waitFor();
  expect(await page.getByRole('button', { name: 'All agents' }).count()).toBe(0);
  await closed(page);
});

it.each([['a tablet', 768, 1024], ['a desktop', 1280, 900]])('fits long names on %s without scrolling sideways', async (_name, width, height) => {
  find('sync').label = LONG;
  find('sync').workspaceName = LONG;
  find('sync').turnStatus = { ...find('sync').turnStatus!, line: LONG, unblocks: LONG };
  cards.sync = { lastReply: LONG, nextStep: null, decision: { question: LONG, options: [{ label: LONG.slice(0, 60), message: 'Yes' }, { label: LONG.slice(1, 60), message: 'No' }] } };
  rows.push(row('beds', 'Raised beds', 1, { ...garden, ...ask('Cedar or pine?', 1) }));
  agents[0].name = LONG;
  const page = await open('?home=board', { width, height });
  await pick(page, 'All agents', new RegExp(LONG.slice(0, 30)));
  const long = page.getByRole('article', { name: LONG }).first();
  await long.waitFor();
  const wide = () => page.evaluate(() => [...document.querySelectorAll('[data-board-card], [data-column] > div, [data-work-board]')].filter((box) => box.scrollWidth > box.clientWidth + 1).map((box) => `${box.tagName} ${box.scrollWidth}/${box.clientWidth}`));
  expect(await wide()).toEqual([]);
  await long.hover();
  await long.getByRole('button', { name: 'Reply' }).click();
  await long.getByRole('textbox').waitFor();
  expect(await wide()).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await closed(page);
});
