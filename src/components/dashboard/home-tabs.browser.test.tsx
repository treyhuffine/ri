/**
 * My stuff, the third of Home's tabs (docs/home-tabs.md), and the side list
 * beside it, in a real browser: the real dashboard state, tabs, panels, side
 * list and Areas. What's in the lists, the chat, the deck and the editor are
 * stand-ins.
 */
import type { Plugin } from 'esbuild';
import type { Page, Route } from 'playwright-core';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { browserFixture } from '@/test/fixtures/browser-fixture';
import { BROWSER_SETUP_MS, testTimeouts } from '@/test/fixtures/browser-timeouts';

const ADDRESS = `
  import { useMemo, useSyncExternalStore } from 'react';
  const changed = () => window.dispatchEvent(new Event('address'));
  for (const name of ['pushState', 'replaceState']) { const real = history[name].bind(history); history[name] = (...args) => { real(...args); changed(); }; }
  window.addEventListener('popstate', changed);
  const use = (read) => useSyncExternalStore((fn) => { window.addEventListener('address', fn); return () => window.removeEventListener('address', fn); }, read);
  export const useSearchParams = () => { const search = use(() => location.search); return useMemo(() => new URLSearchParams(search), [search]); };
  export const usePathname = () => use(() => location.pathname);
  export const useRouter = () => ({ push() {}, replace() {} });
`;
const STUBS: Record<string, string> = {
  '@/lib/navigation': ADDRESS,
  '@/components/home/home-context': `export const useHomeContext = () => ({ home: { kind: 'personal' }, capabilities: {}, viewer: {} }); export const useOptionalHomeContext = useHomeContext; export const useHomeStorageScope = () => null; export const useHomeDocumentScope = () => null;`,
  '@/components/tasks/task-surface': `export const TaskSurface = () => <p>Your tasks</p>;`,
  '@/components/notes/note-list': `export const NoteList = () => <p>Your notes</p>;`,
  '@/components/stream/stream-list': `export const StreamList = () => <p>Your stream</p>;`,
  '@/components/chat/main-chat-content': `export const PersonalMainChatContent = () => <p>Main chat</p>;`,
  '@/components/deck/deck-container': `export const DeckContainer = () => <p>The deck</p>;`,
  '@/components/documents/documents-page': `import { useEffect } from 'react'; import { showDocumentTab } from '@/lib/client/document-tabs'; export const DocumentsPage = ({ doc }) => { useEffect(() => { if (doc) showDocumentTab(doc); }, [doc]); return <p>Editor: {doc ? doc.id : 'nothing open'}</p>; };`,
  '@/components/board/work-board': `export const WorkBoard = () => <p>The board</p>;`,
  '@/components/code-review/review-tool': `export const ReviewTool = () => <p>Code to review</p>;`,
  '@/components/browser/browser-view': `export const BrowserView = () => <p>A browser</p>;`,
  '@/components/dashboard/home-terminal': `export const HomeTerminal = () => <p>A terminal</p>;`,
  '@/components/team/team-coordinator-chat': `export const TeamCoordinatorChat = () => null;`,
  '@/components/team/team-board': `export const TeamBoard = () => null;`,
  '@/components/team/team-notes': `export const TeamNotes = () => null;`,
  '@/components/apps/use-app-places': `export const useAppPlaces = () => [];`,
  '@/components/shared/coordinator-mark': `export const CoordinatorAvatar = () => <i>@</i>;`,
  '@/components/dashboard/area-create-modal': `export const AreaCreateModal = ({ open }) => open ? <p>A new area</p> : null;`,
};
const stubs: Plugin = { name: 'stubs', setup(api) {
  for (const [name, contents] of Object.entries(STUBS)) {
    const filter = new RegExp(`^${name.replace(/[/.]/g, '\\$&')}$`);
    api.onResolve({ filter }, () => ({ path: name, namespace: 'stubs' }));
    api.onLoad({ filter, namespace: 'stubs' }, () => ({ contents, loader: 'tsx', resolveDir: process.cwd() }));
  }
} };

let fixture: Awaited<ReturnType<typeof browserFixture>>;
beforeAll(async () => {
  fixture = await browserFixture(`
    import { createRoot } from 'react-dom/client';
    import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
    import { TipProvider } from '@/components/ui/tip';
    import { DashboardProvider, useDashboard } from '@/contexts/dashboard-context';
    import { useRailContextHydrate } from '@/hooks/use-rail-context-hydrate';
    import { useViewportTier } from '@/hooks/use-viewport-tier';
    import { ArtifactPreviewProvider } from '@/components/chat-ui/artifacts/artifact-preview-provider';
    import { HomeTabScreen } from '@/components/dashboard/home-tabs';
    import { PanelLayout } from '@/components/dashboard/panel-layout';
    import { RailHome } from '@/components/workspaces/rail-home';
    import { RailPlaceRows, useRailPlaces } from '@/components/workspaces/rail-nav';
    const folded = new URLSearchParams(location.search).has('folded');
    function Page() {
      useRailContextHydrate();
      const home = useDashboard();
      const tier = useViewportTier();
      const places = useRailPlaces({ schedulesOpen: false, onOpenSchedules() {} });
      window.home = home;
      return <div className="flex h-dvh">
        <nav aria-label="Side list" className={folded ? 'w-11' : 'w-56'}><RailHome collapsed={folded} /><RailPlaceRows places={places} /></nav>
        <main className="flex min-h-0 min-w-0 flex-1 flex-col">
          {home.activeSessionId ? <p>Page: {home.activeSessionId} <button onClick={home.goHome}>Close chat</button></p>
            : tier && (home.homeTab ? <HomeTabScreen tablet={tier === 'tablet'} /> : home.activeView.kind === 'documents' ? <p>Notes & tasks page</p> : <PanelLayout />)}
        </main>
      </div>;
    }
    const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    createRoot(document.getElementById('root')).render(<QueryClientProvider client={client}>
      <TipProvider><DashboardProvider><ArtifactPreviewProvider><Page /></ArtifactPreviewProvider></DashboardProvider></TipProvider></QueryClientProvider>);
  `, [stubs], { css: true });
}, BROWSER_SETUP_MS);
afterAll(async () => { await fixture?.close(); });

let areas: { id: string; name: string; status: string; sortOrder: number; emoji: null; description: null; attachments: [] }[];
/** Whether the main chat has something new. */
let news: boolean;
/** Whether no chat asks for anything. */
let quiet: boolean;
let holdAreas: Promise<void> | null;
const errors: string[] = [];
const hour = (n: number) => new Date(Date.now() - n * 3_600_000).toISOString();
const chat = (id: string, line: string | null) => ({
  id, label: `Chat ${id}`, executionId: `work-${id}`, workspaceId: 'shop', workspaceName: 'Coffee shop', workspaceAttachments: [], workspaceEmoji: null, workspaceAreaId: null,
  status: 'active', surfaceKind: null, startedAt: hour(3), lastActivityAt: hour(2), lastOutcomeEventAt: null, unreadMarkerAt: null, lastViewedAt: hour(1), prNumber: null,
  turnStatus: line && { line, needsYou: true, effort: 'quick', unblocks: null, at: hour(2) },
});
const area = (id: string, name: string, status = 'active') => ({ id, name, status, sortOrder: 0, emoji: null, description: null, attachments: [] as [] });
beforeEach(() => {
  areas = [area('shop', 'Coffee shop'), area('garden', 'Garden club'), area('old', 'Old job', 'archived')];
  news = false;
  quiet = false;
  holdAreas = null;
  errors.length = 0;
});

async function answer(route: Route) {
  const procedure = new URL(route.request().url()).pathname.split('/api/trpc/')[1];
  const reply = (data: unknown) => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ result: { data } }) });
  if (procedure === 'sessions.railGet') {
    const homeChat = { ...chat('main', null), workspaceId: null, executionId: null, ...(news ? { lastOutcomeEventAt: hour(0), lastViewedAt: hour(1) } : {}) };
    return reply({ sessions: [chat('sync', quiet ? null : 'Open the PR?'), chat('page', quiet ? null : 'Pick a color'), chat('quiet', null)], pendingSessionIds: [], runningSessionIds: [], continuingSessionIds: [], backgroundSessionIds: [], backgroundChats: [], mainChats: [], homeChat, resultReviewAttention: [] });
  }
  if (procedure === 'areas.list') { await holdAreas; return reply(areas); }
  if (procedure === 'userState.list') return reply({});
  if (/list$|deadlines$|Get$/i.test(procedure)) return reply([]);
  return reply(null);
}

async function open(search = '/?home=mine', { width = 1280, height = 900, storage = { 'ri.home.tabs': '1' } as Record<string, string> } = {}): Promise<Page> {
  const context = await fixture.browser.newContext({ viewport: { width, height } });
  await context.addInitScript((saved) => { for (const [key, value] of Object.entries({ 'ri.client.apiTransport': 'http', ...saved })) if (localStorage.getItem(key) === null) localStorage.setItem(key, value); }, storage);
  const page = await context.newPage();
  testTimeouts(page, 8_000);
  page.on('pageerror', (error) => errors.push(error.message));
  await page.route('**/api/trpc/**', answer);
  await page.goto(fixture.url + search);
  return page;
}
const closed = async (page: Page) => { expect(errors).toEqual([]); await page.context().close(); };
const panel = (page: Page, id: 'a' | 'b') => page.locator(`[data-home-panel="${id}"]`);
const pick = (page: Page, id: 'a' | 'b', name: string) => panel(page, id).getByRole('tab', { name, exact: true }).click();
const picked = (page: Page) => Promise.all((['a', 'b'] as const).map((id) => panel(page, id).getByRole('tab', { selected: true }).innerText()));
const homeTab = (page: Page, name: string | RegExp) => page.getByRole('group', { name: 'Home' }).getByRole('button', { name });
const view = (page: Page, name: string) => page.getByRole('group', { name: 'View' }).getByRole('button', { name });
const side = (page: Page) => page.getByRole('navigation', { name: 'Side list' });
const where = (page: Page) => page.evaluate(() => location.pathname + location.search);
type Home = Record<'showPanelTab' | 'openExecution' | 'resetLayout' | 'openDocument' | 'openDocuments', (arg?: unknown) => void>;
const call = (page: Page, name: keyof Home, arg?: unknown) => page.evaluate(([method, value]) => (window as unknown as { home: Home }).home[method as keyof Home](value), [name, arg] as const);

it('has every list as a tab on both sides, and keeps what you pick', async () => {
  const page = await open();
  await panel(page, 'a').getByText('Your tasks').waitFor();
  await panel(page, 'b').getByText('Your notes').waitFor();
  for (const id of ['a', 'b'] as const) expect(await panel(page, id).getByRole('tab').allInnerTexts()).toEqual(['Tasks', 'Notes', 'Stream', 'Areas']);
  // No chat, no deck, and no menu of tools.
  expect(await panel(page, 'a').getByRole('button', { name: 'More' }).count()).toBe(0);

  await pick(page, 'a', 'Areas');
  await panel(page, 'a').getByText('Garden club').waitFor();
  await pick(page, 'b', 'Stream');
  await panel(page, 'b').getByText('Your stream').waitFor();
  await page.reload();
  await panel(page, 'a').getByText('Garden club').waitFor();
  expect(await picked(page)).toEqual(['Areas', 'Stream']);
  // The other tab's chat and deck are its own.
  await homeTab(page, 'Coordinator').click();
  await panel(page, 'a').getByText('Main chat').waitFor();
  await panel(page, 'b').getByText('The deck').waitFor();
  await homeTab(page, 'My stuff').click();
  expect(await picked(page)).toEqual(['Areas', 'Stream']);
  await call(page, 'resetLayout');
  await expect.poll(() => picked(page)).toEqual(['Tasks', 'Notes']);
  await closed(page);
});

it('lists your areas once they are read, not an empty list before', async () => {
  let release = () => {};
  holdAreas = new Promise((done) => { release = done; });
  const page = await open();
  await pick(page, 'a', 'Areas');
  await panel(page, 'a').getByRole('button', { name: 'New' }).waitFor();
  expect(await page.getByText('No areas yet').count()).toBe(0);
  release();
  await panel(page, 'a').getByText('Coffee shop').waitFor();
  expect(await page.getByText('Old job').count()).toBe(0);
  await panel(page, 'a').getByRole('button', { name: 'Show 1 archived' }).click();
  await page.getByText('Old job').waitFor();
  await panel(page, 'a').getByRole('button', { name: 'New' }).click();
  await page.getByText('A new area').waitFor();
  await closed(page);
});

it('keeps an area where you drop it, before the Home has answered', async () => {
  const page = await open();
  await pick(page, 'a', 'Areas');
  await panel(page, 'a').getByText('Coffee shop').waitFor();
  const names = async () => (await panel(page, 'a').getByText(/^(Coffee shop|Garden club)$/).allInnerTexts());
  expect(await names()).toEqual(['Coffee shop', 'Garden club']);
  // Neither the save nor another read of the list comes back.
  await page.route(/areas\./, () => {});
  const handle = panel(page, 'a').locator('[aria-roledescription="sortable"]').first();
  const [from, to] = [(await handle.boundingBox())!, (await panel(page, 'a').getByText('Garden club').boundingBox())!];
  await page.mouse.move(from.x + 4, from.y + 4);
  await page.mouse.down();
  await page.mouse.move(from.x + 4, to.y, { steps: 6 });
  await page.mouse.move(from.x + 4, to.y + to.height, { steps: 4 });
  await page.mouse.up();
  await expect.poll(names).toEqual(['Garden club', 'Coffee shop']);
  await page.waitForTimeout(400);
  expect(await names()).toEqual(['Garden club', 'Coffee shop']);
  await closed(page);
});

it('shows a list you ask for where it is, else beside your tasks, whatever fills the page', async () => {
  const page = await open('/');
  await panel(page, 'a').getByText('Main chat').waitFor();
  await call(page, 'showPanelTab', 'notes');
  await expect.poll(() => picked(page)).toEqual(['Tasks', 'Notes']);
  await call(page, 'showPanelTab', 'areas');
  await expect.poll(() => picked(page)).toEqual(['Tasks', 'Areas']);
  await panel(page, 'a').getByRole('button', { name: /^Expand/ }).click();
  await panel(page, 'b').getByText('Garden club').waitFor({ state: 'hidden' });
  await call(page, 'showPanelTab', 'areas');
  await panel(page, 'b').getByText('Garden club').waitFor();
  // Filling the page here leaves the other tab's two panels alone.
  await panel(page, 'a').getByRole('button', { name: /^Expand/ }).click();
  await homeTab(page, 'Coordinator').click();
  await panel(page, 'b').getByText('The deck').waitFor();
  await closed(page);
});

it('switches to the editor, and opens on the view and the note you left', async () => {
  const page = await open();
  await view(page, 'Editor').click();
  await page.getByText('Editor: nothing open').waitFor();
  expect(await where(page)).toBe('/notes');
  expect(await homeTab(page, 'My stuff').getAttribute('aria-pressed')).toBe('true');
  await call(page, 'openDocument', { type: 'note', id: 'beans' });
  await page.getByText('Editor: beans').waitFor();

  await homeTab(page, 'Coordinator').click();
  await panel(page, 'a').getByText('Main chat').waitFor();
  await homeTab(page, 'My stuff').click();
  await page.getByText('Editor: beans').waitFor();
  // And back from a chat.
  await call(page, 'openExecution', 'sync');
  await page.getByRole('button', { name: 'Close chat' }).click();
  await page.getByText('Editor: beans').waitFor();

  await view(page, 'Lists').click();
  await panel(page, 'a').getByText('Your tasks').waitFor();
  await homeTab(page, /^Board/).click();
  await homeTab(page, 'My stuff').click();
  await panel(page, 'a').getByText('Your tasks').waitFor();
  // The keys and the command for Notes & tasks go to the same page.
  await call(page, 'openDocuments');
  await page.getByText('Editor: beans').waitFor();
  // A list asked for by name is in the lists.
  await call(page, 'showPanelTab', 'stream');
  await panel(page, 'b').getByText('Your stream').waitFor();
  await closed(page);
});

it('opens on the tab you were last on, unless its address names a place', async () => {
  const page = await open('/');
  await panel(page, 'a').getByText('Main chat').waitFor();
  const reopen = (path = '/') => page.goto(fixture.url + path);
  await homeTab(page, /^Board/).click();
  await page.getByText('The board').waitFor();
  await reopen();
  await page.getByText('The board').waitFor();
  expect(await where(page)).toBe('/?home=board');
  // My stuff on the view, and the note, you left.
  await call(page, 'openDocument', { type: 'note', id: 'beans' });
  await page.getByText('Editor: beans').waitFor();
  await reopen();
  await page.getByText('Editor: beans').waitFor();
  // A new window starts from the last tab too. A chat's own link is still that chat, and closing it goes to the tab.
  const other = await page.context().newPage();
  await other.route('**/api/trpc/**', answer);
  await other.goto(`${fixture.url}/`);
  await other.getByText('Editor: beans').waitFor();
  await reopen('/?session=sync');
  await page.getByText('Page: sync').waitFor();
  await page.getByRole('button', { name: 'Close chat' }).click();
  await page.getByText('Editor: beans').waitFor();
  // Coordinator is a place to be left on like the others.
  await homeTab(page, 'Coordinator').click();
  await panel(page, 'a').getByText('Main chat').waitFor();
  await page.reload();
  await panel(page, 'a').getByText('Main chat').waitFor();
  expect(await where(page)).toBe('/');
  await closed(page);
});

it('has no Board or Notes & tasks in the side list, and the number that need you on the way Home', async () => {
  const page = await open('/');
  await homeTab(page, 'Board, 2 need you').waitFor();
  expect(await side(page).getByRole('button', { name: /Board|Notes/ }).count()).toBe(0);
  // One place at a time: on Home it's on Board's tab.
  const way = side(page).getByRole('button', { name: /, home/ });
  expect(await way.getAttribute('aria-label')).not.toContain('need you');
  expect(await way.getAttribute('aria-current')).toBe('page');
  await homeTab(page, /^Board/).click();
  await page.getByText('The board').waitFor();
  expect(await way.getAttribute('aria-current')).toBe('page');

  await call(page, 'openExecution', 'sync');
  await expect.poll(() => way.getAttribute('aria-label')).toContain('2 need you');
  expect(await way.innerText()).toContain('2');
  expect(await way.getAttribute('aria-current')).toBeNull();
  // Where its number is, whichever tab you left, then its chat.
  await way.click();
  await page.getByText('The board').waitFor();
  await way.click();
  await panel(page, 'a').getByText('Main chat').waitFor();
  await homeTab(page, 'My stuff').click();
  await call(page, 'openExecution', 'sync');
  await expect.poll(() => way.getAttribute('aria-label')).toContain('2 need you');
  await way.click();
  await page.getByText('The board').waitFor();
  // With nothing waiting it's back to the tab you left.
  await homeTab(page, 'My stuff').click();
  quiet = true;
  await call(page, 'openExecution', 'sync');
  await page.reload();
  await page.getByText('Page: sync').waitFor();
  await expect.poll(() => way.getAttribute('aria-label')).not.toContain('need you');
  await way.click();
  await panel(page, 'a').getByText('Your tasks').waitFor();
  await closed(page);
});

it('goes to the main chat from anywhere when it has something new', async () => {
  news = true;
  const page = await open('/?home=board&folded');
  await page.getByText('The board').waitFor();
  const way = side(page).getByRole('button', { name: /, home/ });
  await call(page, 'openExecution', 'sync');
  await expect.poll(() => way.getAttribute('aria-label')).toMatch(/new message, 2 need you$/);
  expect(await way.innerText()).toContain('2');
  await way.click();
  await panel(page, 'a').getByText('Main chat').waitFor();
  await closed(page);
});

it('keeps its tools in More on Coordinator, without the areas', async () => {
  const page = await open('/');
  await page.getByRole('button', { name: 'More' }).click();
  expect(await page.locator('[data-slot="popover-content"]').getByRole('button').allInnerTexts()).toEqual(['Code review', 'Terminal', 'Browser']);
  await page.getByRole('button', { name: 'Terminal' }).click();
  await page.getByText('A terminal').waitFor();
  await closed(page);
});

it("shows a tool you pick from More on a tablet, where there's room for one thing", async () => {
  const page = await open('/', { width: 820, height: 1100 });
  await page.getByText('Main chat').waitFor();
  await page.getByRole('button', { name: 'More' }).click();
  await page.getByRole('button', { name: 'Terminal' }).click();
  await page.getByText('A terminal').waitFor();
  // Something else asked for by name is shown, too.
  await call(page, 'showPanelTab', 'deck');
  await page.getByText('A terminal').waitFor({ state: 'detached' });
  await page.getByRole('group', { name: 'Coordinator' }).getByRole('button', { name: 'Chat' }).click();
  await page.getByText('Main chat').waitFor();
  await closed(page);
});

it('has one list at a time on a tablet, picked in the bar', async () => {
  const page = await open('/?home=mine', { width: 820, height: 1100 });
  await page.getByText('Your tasks').waitFor();
  const lists = page.getByRole('group', { name: 'My stuff' });
  expect(await lists.getByRole('button').allInnerTexts()).toEqual(['Tasks', 'Notes', 'Stream', 'Areas']);
  await lists.getByRole('button', { name: 'Areas' }).click();
  await page.getByText('Garden club').waitFor();
  expect(await page.getByText('Your tasks').count()).toBe(0);
  await view(page, 'Editor').click();
  await page.getByText('Editor: nothing open').waitFor();
  expect(await lists.count()).toBe(0);
  await view(page, 'Lists').click();
  await page.getByText('Garden club').waitFor();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await closed(page);
});

it('is as it was with the trial off: Board in the side list, and Notes & tasks a page of its own', async () => {
  const page = await open('/?home=mine', { storage: {} });
  await panel(page, 'a').getByText('Main chat').waitFor();
  expect(await panel(page, 'a').getByRole('tab').allInnerTexts()).toEqual(['Chat', 'Deck', 'Stream', 'Tasks', 'Notes']);
  expect(await page.getByRole('group', { name: 'Home' }).count()).toBe(0);
  await side(page).getByRole('button', { name: 'Board', exact: true }).waitFor();
  await call(page, 'openExecution', 'sync');
  expect(await side(page).getByRole('button', { name: /, home/ }).getAttribute('aria-label')).not.toContain('need you');
  await side(page).getByRole('button', { name: 'Notes & tasks' }).click();
  await page.getByText('Notes & tasks page').waitFor();
  await closed(page);
});
