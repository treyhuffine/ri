/**
 * The Board you work from (docs/board-trial.md), in a real browser: the real
 * modal, columns, cards, hooks and toasts over a small synthetic Home. Only
 * the chat itself is a stand-in, a message box that tells the board it
 * answered the way the real one does.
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
  import { RAIL_KEY, useRailSessions } from '@/hooks/use-workspaces';
  import { sessionsApi } from '@/lib/api/sessions';
  import { withoutBoard } from '@/lib/client/task-board';
  const changed = () => window.dispatchEvent(new Event('address'));
  for (const name of ['pushState', 'replaceState']) { const real = history[name].bind(history); history[name] = (...args) => { real(...args); changed(); }; }
  window.addEventListener('popstate', changed);
  const useSearch = () => useSyncExternalStore((fn) => { window.addEventListener('address', fn); return () => window.removeEventListener('address', fn); }, () => location.search);
  export const useSearchParams = () => { const search = useSearch(); return useMemo(() => new URLSearchParams(search), [search]); };
  export const usePathname = () => '/';
  export const useRouter = () => ({ push() {}, replace() {} });
  const go = (id) => { const params = withoutBoard(new URLSearchParams(location.search)); params.delete('session'); if (id) params.set('session', id); history.pushState(null, '', '/?' + params); };
  const nothing = () => {};
  export const useDashboard = () => {
    const session = new URLSearchParams(useSearch()).get('session');
    const { data } = useRailSessions();
    const live = useMemo(() => ({ streamingSessionIds: new Set(data?.runningSessionIds), pendingInputSessionIds: new Set(data?.pendingSessionIds), backgroundSessionIds: new Set() }), [data]);
    return { ...live, activeView: session ? { kind: 'execution', id: session } : { kind: 'home' }, activeSessionId: session, activeExecutionId: null, setActiveExecutionId: nothing, setSessionStreaming: nothing,
      closeAllSlideouts: nothing, openExecution: go, openAgent: () => go(null), goHome: () => go(null), openTask: nothing, openNote: nothing };
  };
  export const useOptionalDashboard = useDashboard;
  export const useOptionalHomeContext = () => null;
  export const useHomeStorageScope = () => null;
  export const useHomeDocumentScope = () => null;
  export const AgentActivityBoard = () => <p>The board as it was</p>;
  export const TaskKanban = () => <p>Task columns</p>;
  export const TeamBoard = () => null;
  export function AgentBesideChat({ chatId, onOpenFull }) {
    const place = useAnswerPlace();
    const qc = useQueryClient();
    const [text, setText] = useState('');
    const send = async () => {
      await sessionsApi.sendMessage(chatId, text, { sentFrom: place?.sentFrom });
      void qc.invalidateQueries({ queryKey: RAIL_KEY });
      setText('');
      place?.onAnswered(chatId, 'message');
    };
    return <section aria-label={'Chat ' + chatId}><button onClick={() => onOpenFull(chatId)}>Full view</button>
      <textarea aria-label="Message" value={text} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void send(); } }} /></section>;
  }
`;
const stubs: Plugin = { name: 'stubs', setup(api) {
  api.onResolve({ filter: /^(next\/navigation|@\/contexts\/dashboard-context|@\/components\/home\/home-context|@\/components\/agents\/agent-beside-chat|@\/components\/board\/agent-activity-board|@\/components\/team\/team-board|\.\/task-kanban)$/ }, () => ({ path: 'stubs', namespace: 'stubs' }));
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
    import { WorkContext } from '@/contexts/work-context';
    import { useDashboard } from '@/contexts/dashboard-context';
    import { TaskBoardModal } from '@/components/tasks/task-board-modal';
    import { openBoard } from '@/lib/client/task-board';
    function Page() {
      const dashboard = useDashboard();
      return <WorkContext navigation={dashboard} activity={dashboard}><button onClick={() => openBoard({ view: 'activity' })}>Board</button><p>Page: {dashboard.activeSessionId ?? 'home'}</p><TaskBoardModal /></WorkContext>;
    }
    const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    // What the Home's live events do: read again what changed.
    window.homeChanged = () => client.invalidateQueries();
    createRoot(document.getElementById('root')).render(<QueryClientProvider client={client}>
      <TipProvider><ConfirmProvider><Page /></ConfirmProvider><Toaster position="bottom-left" /></TipProvider></QueryClientProvider>);
  `, [stubs], { css: true });
}, BROWSER_SETUP_MS);
afterAll(async () => { await fixture?.close(); });

const LONG = 'a-name-with-no-spaces-in-it-at-all-'.repeat(8);
interface Row { id: string; label: string; turnStatus: ChatTurnStatus | null; lastActivityAt: string; lastOutcomeEventAt: string | null; lastViewedAt: string | null; [key: string]: unknown }
interface Sent { id: string; content: string; sentFrom?: string }
let rows: Row[];
let pending: Set<string>;
let running: Set<string>;
let sent: Sent[];
let answered: unknown[];
let failSend: boolean;
let cards: Record<string, object>;
let asked: Record<string, object>;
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
    row('seeds', 'Seed order', 4),
    row('stock', 'Green stock', 5, { ...unread(5), turnStatus: { line: 'Two weeks of beans left', needsYou: false, effort: null, unblocks: null, at: day(5) } }),
    row('photos', 'Photo cleanup', 6, unread(6)),
    row('tests', 'Slow tests', 7),
    row('old', 'Something read', 8),
  ];
  pending = new Set(['seeds']);
  running = new Set(['tests']);
  sent = [];
  answered = [];
  unknown = [];
  errors.length = 0;
  failSend = false;
  asked = { page: { pulls: [pull('acme/site', 12)], over: false } };
  cards = {
    sync: { lastReply: 'Fixed on two commits. All six tests pass.', nextStep: null, decision: { question: 'Open the PR, or test it first?', options: [{ label: 'Open the PR', message: 'Open the PR now.', recommended: true }, { label: 'Test it first', message: 'Test it on a phone first.' }] }, pictures: [] },
    stock: { lastReply: 'You have 138 kg left.', nextStep: { label: 'Order more', message: 'Order ten more bags.' }, decision: null, pictures: [] },
  };
});

const pull = (repo: string, number: number, state = 'OPEN') => ({ repo, number, url: `https://example.com/${repo}/pull/${number}`, state, checks: 'SUCCESS' });
const find = (id: string) => rows.find((r) => r.id === id)!;
/** A message reached a chat: its ask is answered, it's read, and its agent is on it. */
function take(id: string) { Object.assign(find(id), { turnStatus: null, lastViewedAt: day(0) }); pending.delete(id); running.add(id); }

async function home(route: Route) {
  const url = new URL(route.request().url());
  const procedure = url.pathname.split('/api/trpc/')[1];
  const input = JSON.parse(route.request().postData() || url.searchParams.get('input') || '{}');
  const id: string = input?.params?.id;
  const reply = (data: unknown) => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ result: { data } }) });
  switch (procedure) {
    case 'sessions.railGet': return reply({ sessions: rows, pendingSessionIds: [...pending], runningSessionIds: [...running], continuingSessionIds: [], backgroundSessionIds: [], backgroundChats: [], mainChats: [], homeChat: null, resultReviewAttention: [] });
    case 'workspaces.list': return reply([{ id: 'shop', name: 'Coffee shop', attachments: [], emoji: '☕', areaId: null }]);
    case 'sessions.boardCardGet': return reply(cards[id] ?? { lastReply: null, nextStep: null, decision: null, pictures: [] });
    case 'sessions.askPullsGet': return reply(asked[id] ?? { pulls: [], over: false });
    case 'sessions.runtimeStatusGet': return reply({ canAnswer: true, canApprove: true });
    case 'sessions.pendingInputGet': return reply(pending.has(id) ? [{ kind: 'question', requestId: 'q1', sessionId: id, toolUseId: 't1', originalInput: {}, createdAt: day(4), questions: [{ header: 'Tomatoes', question: 'Which tomato goes in the second bed?', options: [{ label: 'Sungold' }, { label: 'San Marzano' }] }] }] : []);
    case 'sessions.pendingInputRequestIdPost': answered.push(input.body); take(id); return reply({ ok: true });
    case 'sessions.messagesPost':
      if (failSend) return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: { message: 'The Home is asleep', code: -32603, data: { code: 'INTERNAL_SERVER_ERROR', httpStatus: 500 } } }) });
      sent.push({ id, content: input.body.content, sentFrom: input.body.sentFrom }); take(id); return reply({ ok: true });
    case 'sessions.readPost': Object.assign(find(id), { lastViewedAt: day(0) }); return reply({ ok: true });
    case 'sessions.settleAskPost': {
      const chat = find(id);
      if (chat.turnStatus?.at === input.body.at) chat.turnStatus = { ...chat.turnStatus!, needsYou: !input.body.settled };
      return reply({ turnStatus: chat.turnStatus });
    }
    case 'sessions.archivePost': rows = rows.filter((r) => r.id !== id); return reply({ id });
    case 'areas.list': return reply([]);
    case 'userState.list': return reply({});
    case 'sessions.get': return reply({ ...find(id), prNumber: find(id)?.prNumber ?? null });
    default: unknown.push(procedure); return reply(null);
  }
}

async function open(search = '?board=activity', { width = 1280, height = 1000, storage = {} as Record<string, string> } = {}): Promise<Page> {
  const context = await fixture.browser.newContext({ viewport: { width, height } });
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
/** Answer the question an agent is stopped on, from its card. */
async function answerSeeds(page: Page) {
  await card(page, 'Seed order').getByText('Sungold').click();
  await card(page, 'Seed order').getByRole('button', { name: 'Submit' }).click();
  await expect.poll(() => answered.length).toBe(1);
  await page.evaluate(() => (window as unknown as { homeChanged: () => void }).homeChanged());
  await column(page, 'Working').getByRole('article', { name: 'Coffee shop: Seed order' }).waitFor();
}
const chat = (page: Page, id: string) => page.getByRole('region', { name: `Chat ${id}`, exact: true });
const address = (page: Page, name: string) => page.evaluate((key) => new URLSearchParams(location.search).get(key), name);
const closed = async (page: Page) => { expect(errors).toEqual([]); expect(unknown).toEqual([]); await page.context().close(); };

it('sorts chats by what they need from you, the quick ones first', async () => {
  const page = await open();
  await card(page, 'Fix the sync').getByText('Fixed on two commits.').waitFor();
  expect(await titles(page, 'Needs you')).toEqual(['Seed order', 'Fix the sync', 'Landing page', 'Price tiers']);
  expect(await column(page, 'Needs you').getByRole('heading', { level: 3 }).allTextContents()).toEqual(['Stopped until you answer1', 'Quick for you2', 'Needs your time1']);
  expect(await titles(page, 'Finished')).toEqual(['Green stock', 'Photo cleanup']);
  expect(await titles(page, 'Working')).toEqual(['Slow tests']);
  expect(await column(page, 'Quiet').count()).toBe(0);
  // Enough on the card to answer from.
  const sync = await card(page, 'Fix the sync').innerText();
  for (const words of ['Open the PR, or test it first?', 'Then: testers can update', 'Test it first']) expect(sync).toContain(words);
  expect(sync.match(/Open the PR, or test it first\?/g)).toHaveLength(1);
  await card(page, 'Landing page').getByRole('link', { name: '#12 · checks passed' }).waitFor();
  // A working chat isn't waiting for a reply.
  expect(await card(page, 'Slow tests').getByRole('textbox').count()).toBe(0);
  await closed(page);
});

it('says where the pull requests an ask names stand, and when they are all in', async () => {
  Object.assign(find('plan'), ask('Merge app#7 and site#12, then restart the shop', 3));
  asked.plan = { pulls: [pull('acme/app', 7, 'MERGED'), pull('acme/site', 12, 'MERGED')], over: true };
  cards.plan = { lastReply: null, nextStep: null, decision: { question: 'Merge them?', options: [{ label: 'Merge both', message: 'Merge both.' }, { label: 'Undo the change', message: 'Undo it.' }] }, pictures: [] };
  cards.page = { lastReply: null, nextStep: { label: 'Merge PR #12', message: 'Merge it.' }, decision: null, pictures: [] };
  const page = await open();
  await card(page, 'Price tiers').getByRole('link', { name: 'app#7 · merged' }).waitFor();
  // A button to merge goes once they're in, and stays while they're open.
  await card(page, 'Price tiers').getByRole('button', { name: 'Undo the change' }).waitFor();
  expect(await card(page, 'Price tiers').getByRole('button', { name: 'Merge both' }).count()).toBe(0);
  await card(page, 'Landing page').getByRole('button', { name: 'Merge PR #12', exact: true }).last().waitFor();
  expect(await card(page, 'Price tiers').getByRole('link').allInnerTexts()).toEqual(['app#7 · merged', 'site#12 · merged']);
  // The one way to say so, now in words.
  await card(page, 'Price tiers').getByRole('button', { name: 'Already done' }).click();
  await expect.poll(() => titles(page, 'Needs you')).toEqual(['Seed order', 'Fix the sync', 'Landing page']);
  expect(sent).toEqual([]);
  await closed(page);
});

it('answers on the card, without opening the chat', async () => {
  const page = await open();
  const box = card(page, 'Landing page').getByRole('textbox', { name: 'Reply to Landing page' });
  await box.fill('Looks good. Merge it.');
  await box.press('Enter');
  await column(page, 'Working').getByRole('article', { name: 'Coffee shop: Landing page' }).waitFor();
  await card(page, 'Fix the sync').getByRole('button', { name: 'Open the PR', exact: true }).click();
  await column(page, 'Working').getByRole('article', { name: 'Coffee shop: Fix the sync' }).waitFor();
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
  expect(await address(page, 'boardChat')).toBeNull();
  await closed(page);
});

it('keeps your words when a reply fails, or the page reloads', async () => {
  const page = await open();
  failSend = true;
  const box = card(page, 'Landing page').getByRole('textbox');
  await box.fill('Merge it, and thank you');
  await box.press('Enter');
  await page.getByText("Couldn't send your reply").waitFor();
  expect(await box.inputValue()).toBe('Merge it, and thank you');
  await page.reload();
  await box.waitFor();
  expect(await box.inputValue()).toBe('Merge it, and thank you');
  failSend = false;
  await box.press('Enter');
  await column(page, 'Working').getByRole('article', { name: 'Coffee shop: Landing page' }).waitFor();
  expect(sent).toHaveLength(1);
  await closed(page);
});

it('opens a chat over the board, brings up the next once you answer, and ends at the last', async () => {
  const page = await open();
  await card(page, 'Fix the sync').getByRole('button', { name: 'Open the PR, or test it first?' }).click();
  await chat(page, 'sync').waitFor();
  await page.getByText('Needs you · 2 of 4').waitFor();
  expect(await address(page, 'boardChat')).toBe('sync');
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
  expect(await address(page, 'boardChat')).toBeNull();
  expect(await address(page, 'board')).toBe('activity');
  await column(page, 'Needs you').getByText('Nothing is waiting on you').waitFor();
  await closed(page);
});

it('takes an ask off without a reply, and puts it back', async () => {
  const page = await open();
  await card(page, 'Landing page').getByRole('button', { name: 'Already done' }).click();
  await page.getByText('Taken off Needs you').waitFor();
  expect(await titles(page, 'Needs you')).not.toContain('Landing page');
  // The toast sits over the board. Clicking it doesn't put the board away.
  await page.getByRole('button', { name: 'Undo' }).click();
  await column(page, 'Needs you').getByRole('article', { name: 'Coffee shop: Landing page' }).waitFor();
  expect(await address(page, 'board')).toBe('activity');
  expect(sent).toEqual([]);

  // From the open chat it goes on to the next.
  await card(page, 'Fix the sync').getByRole('button', { name: 'Open the PR, or test it first?' }).click();
  await page.locator('[data-board-chat]').getByRole('button', { name: 'Already done' }).click();
  await chat(page, 'page').waitFor();
  await closed(page);
});

it("keeps a finished chat's card in place while you read it, and takes it off after", async () => {
  const page = await open();
  await card(page, 'Green stock').getByRole('button', { name: 'Two weeks of beans left' }).click();
  await chat(page, 'stock').waitFor();
  find('stock').lastViewedAt = day(0);
  await page.evaluate(() => (window as unknown as { homeChanged: () => void }).homeChanged());
  await page.getByText('Finished · 1 of 2').waitFor();
  expect(await titles(page, 'Finished')).toEqual(['Green stock', 'Photo cleanup']);
  await page.getByRole('button', { name: 'Next chat' }).click();
  await chat(page, 'photos').waitFor();
  await page.locator('[data-board-chat]').getByRole('button', { name: 'Archive' }).click();
  await page.getByText('That was the last one in Finished').waitFor();
  expect(rows.map((r) => r.id)).not.toContain('photos');
  await closed(page);
});

it('steps back with Esc one level at a time, and never over what you typed', async () => {
  const page = await open();
  await card(page, 'Landing page').getByRole('button', { name: 'Merge PR #12', exact: true }).click();
  const box = chat(page, 'page').getByRole('textbox');
  await box.fill('Half a thought');
  await box.press('Escape');
  expect(await address(page, 'boardChat')).toBe('page');
  await box.fill('');
  await box.press('Escape');
  await chat(page, 'page').waitFor({ state: 'detached' });
  await expect.poll(() => page.evaluate(() => document.activeElement?.closest('article')?.getAttribute('aria-label'))).toBe('Coffee shop: Landing page');
  await page.keyboard.press('Escape');
  await page.getByRole('dialog').waitFor({ state: 'detached' });
  expect(await address(page, 'board')).toBeNull();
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
  await page.getByRole('dialog').waitFor({ state: 'detached' });
  expect(await address(page, 'board')).toBeNull();
  await page.goBack();
  await chat(page, 'page').waitFor();
  await page.getByText('Needs you · 3 of 4').waitFor();
  await closed(page);
});

it('stays up when you archive the chat the page underneath is on', async () => {
  const page = await open('?session=photos&board=activity');
  await card(page, 'Photo cleanup').getByRole('button', { name: 'Archive' }).click();
  await page.getByText('Page: home').waitFor({ state: 'attached' });
  await expect.poll(() => titles(page, 'Finished')).toEqual(['Green stock']);
  expect(await address(page, 'board')).toBe('activity');
  await closed(page);
});

it('is the board as it was when the trial is off', async () => {
  const page = await open('?board=activity', { storage: { 'ri.board.work': '0' } });
  await page.getByText('The board as it was').waitFor();
  expect(await column(page, 'Needs you').count()).toBe(0);
  await page.context().close();
});

it.each([['a phone', 390, 844], ['a desktop', 1280, 900]])('fits long names on %s without scrolling sideways', async (_name, width, height) => {
  find('sync').label = LONG;
  find('sync').workspaceName = LONG;
  find('sync').turnStatus = { ...find('sync').turnStatus!, line: LONG, unblocks: LONG };
  cards.sync = { lastReply: LONG, nextStep: null, decision: { question: LONG, options: [{ label: LONG.slice(0, 60), message: 'Yes' }, { label: LONG.slice(1, 60), message: 'No' }] }, pictures: [] };
  const page = await open('?board=activity', { width, height });
  await page.getByRole('article', { name: LONG }).first().waitFor();
  await page.waitForTimeout(300);
  const wide = await page.evaluate(() => [...document.querySelectorAll('[data-board-card], [data-column] > div')].filter((box) => box.scrollWidth > box.clientWidth + 1).map((box) => `${box.tagName} ${box.scrollWidth}/${box.clientWidth}`));
  expect(wide).toEqual([]);
  if (width < 768) {
    // One chat at a time on a phone: it covers the board.
    await page.getByRole('button', { name: LONG }).first().click();
    const [panel, board] = await Promise.all([page.locator('[data-board-chat]'), page.getByRole('dialog')].map((box) => box.boundingBox()));
    await page.waitForTimeout(250);
    expect(Math.round(panel!.width)).toBe(Math.round(board!.width));
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  }
  await closed(page);
});
