/**
 * The Notes & tasks page (docs/multi-window.md) on the real Home: the real
 * dashboard state, page, slide-overs and editor in a browser, over the real
 * router and database. Only Next's router and the chat about a note are
 * stand-ins.
 */
import type { BrowserContext, Page } from 'playwright-core';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { browserFixture } from '@/test/fixtures/browser-fixture';
import { TRANSPORT_STORAGE_KEY } from '@/lib/trpc/transport-state';
import { BROWSER_SETUP_MS, PAGE_LOAD_MS, testTimeouts } from '@/test/fixtures/browser-timeouts';
import { createTestHome, type TestHome } from '@/test/fixtures/home';
import { startHomeServer, type HomeServer } from '@/test/fixtures/home-server';

vi.setConfig({ testTimeout: PAGE_LOAD_MS + 60_000 });
const mod = process.platform === 'darwin' ? 'Meta' : 'Control';

let home: TestHome;
let server: HomeServer;
let fixture: Awaited<ReturnType<typeof browserFixture>>;
let context: BrowserContext;
let q: typeof import('@/lib/db/queries');
let assets: { js: string; css: string };

const STAND_INS: Record<string, string> = {
  // Next follows pushState and replaceState, and so do these.
  '@/lib/navigation': `
    import { useSyncExternalStore } from 'react';
    const listeners = new Set(), tell = () => listeners.forEach(listener => listener());
    for (const name of ['pushState', 'replaceState']) { const original = history[name].bind(history); history[name] = (...args) => { original(...args); queueMicrotask(tell); }; }
    addEventListener('popstate', tell);
    const subscribe = listener => { listeners.add(listener); return () => listeners.delete(listener); };
    export const usePathname = () => useSyncExternalStore(subscribe, () => location.pathname);
    export const useSearchParams = () => { const search = useSyncExternalStore(subscribe, () => location.search); return new URLSearchParams(search); };
    export const useRouter = () => ({ push: url => history.pushState(null, '', url), replace: url => history.replaceState(null, '', url) });`,
  '@/components/entities/entity-agent-view': 'export const EntityAgentView = () => null; export const EntityAgentBubble = () => null;',
};

beforeAll(async () => {
  vi.stubEnv('RI_MIRROR_DISABLED', '1');
  home = await createTestHome({ prefix: 'ri-documents-page-' });
  const identity = await import('@/lib/home/identity');
  identity.resetHomeIdentityCache();
  identity.ensureHomeIdentity();
  home.token = (await import('@/lib/auth/bootstrap')).ensureLocalToken().plaintext;
  q = await import('@/lib/db/queries');
  server = await startHomeServer();
  fixture = await browserFixture(`
    import { createRoot } from 'react-dom/client';
    import { QueryClientProvider } from '@tanstack/react-query';
    import { getQueryClient } from './src/lib/query/client';
    import { ConfirmProvider } from './src/components/ui/confirm-dialog';
    import { TipProvider } from './src/components/ui/tip';
    import { DashboardProvider, useDashboard } from './src/contexts/dashboard-context';
    import { DocumentsPage } from './src/components/documents/documents-page';
    import { NoteSlideout } from './src/components/notes/note-slideout';
    import { TaskSlideout } from './src/components/tasks/task-slideout';
    import { WindowLinks } from './src/components/shared/window-links';
    import { WindowTitle } from './src/components/dashboard/window-title';
    import { useGlobalSessionStream } from './src/hooks/use-global-session-stream';
    function Page() {
      useGlobalSessionStream();
      const { activeView, openNote, openNoteId, openTaskId, popSlideout, closeAllSlideouts, slideoutStack } = useDashboard();
      window.openNote = openNote;
      const over = { onClose: popSlideout, onCloseAll: closeAllSlideouts, hasHistory: slideoutStack.length > 1 };
      return <div style={{ display: 'flex', height: '100vh' }}>
        {activeView.kind === 'documents' ? <DocumentsPage doc={activeView.doc ?? null} /> : <p>Home</p>}
        <NoteSlideout noteId={openNoteId} {...over} /><TaskSlideout taskId={openTaskId} {...over} /><WindowLinks /><WindowTitle view={activeView} />
      </div>;
    }
    createRoot(document.getElementById('root')).render(<QueryClientProvider client={getQueryClient()}><TipProvider><ConfirmProvider>
      <DashboardProvider><Page /></DashboardProvider></ConfirmProvider></TipProvider></QueryClientProvider>);
  `, [{
    name: 'stand-ins',
    setup(build) {
      build.onResolve({ filter: /.*/ }, ({ path, resolveDir }) => {
        return path in STAND_INS ? { path, namespace: 'stand-in', pluginData: { resolveDir } } : undefined;
      });
      build.onLoad({ filter: /.*/, namespace: 'stand-in' }, ({ path, pluginData }) => ({ contents: STAND_INS[path], loader: 'js', resolveDir: pluginData.resolveDir }));
    },
  }], { css: true });
  const [js, css] = await Promise.all(['bundle.js', 'style.css'].map(async (file) => (await fetch(`${fixture.url}/${file}`)).text()));
  assets = { js, css };
}, BROWSER_SETUP_MS);
afterAll(async () => {
  await context?.close();
  await fixture?.close();
  await server?.close();
  await home?.cleanup();
  vi.unstubAllEnvs();
});

beforeEach(async () => {
  await context?.close();
  for (const note of q.listNotes({})) q.deleteNote(note.id);
  for (const task of q.listTasks({})) q.deleteTask(task.id);
  context = await fixture.browser.newContext({ viewport: { width: 1200, height: 800 } });
  const { SESSION_COOKIE_NAME } = await import('@/lib/auth/session');
  await context.addCookies([{ name: SESSION_COOKIE_NAME, value: home.token, url: server.url }]);
  await context.addInitScript((token) => localStorage.setItem('ri.token', token), home.token);
  await context.route((url) => /^\/(notes|note\/.*|task\/.*)?$/.test(url.pathname), (route) => route.fulfill({
    contentType: 'text/html',
    body: '<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/page.css"><div id="root"></div><script src="/page.js"></script>',
  }));
  await context.route(`${server.url}/page.js`, (route) => route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: assets.js }));
  await context.route(`${server.url}/page.css`, (route) => route.fulfill({ contentType: 'text/css; charset=utf-8', body: assets.css }));
});

async function open(path: string): Promise<Page> {
  const page = await context.newPage();
  testTimeouts(page, 10_000);
  page.on('pageerror', (error) => console.error(error));
  await page.goto(server.url + path);
  // The page and its first answers, which share the machine with every other test.
  await page.locator(path === '/' ? 'p' : '[data-opens]').first().waitFor({ timeout: PAGE_LOAD_MS });
  return page;
}
const row = (page: Page, title: string) => page.locator('[data-opens]', { hasText: title });
const tabs = (page: Page) => page.locator('[data-slot="document-tab"]');
const names = (page: Page) => tabs(page).allInnerTexts();
const current = (page: Page) => page.locator('[data-slot="document-tab"][data-current]');
const body = (page: Page) => page.locator('[data-document]:not([hidden]) .rich-editor-body');
const at = (page: Page) => new URL(page.url()).pathname;

it('opens notes, tasks and links as tabs, once each, and has them back after a restart', async () => {
  const suppliers = q.createNote({ title: 'Seed suppliers', body: 'Hilltop ships in two days.' });
  const plan = q.createNote({ title: 'Planting plan', body: `Order from [[note:${suppliers.id}]] first.` });
  const task = q.createTask({ title: 'Order compost' });
  const page = await open('/notes');

  await row(page, 'Planting plan').click();
  await body(page).getByText('Order from').waitFor();
  expect(at(page)).toBe(`/note/${plan.id}`);

  // A link in the text opens beside it, not over it.
  await body(page).getByText('Seed suppliers').click();
  await body(page).getByText('Hilltop ships in two days.').waitFor();
  expect(await names(page)).toEqual(['Planting plan', 'Seed suppliers']);
  expect(await page.title()).toBe('Seed suppliers');

  await page.getByRole('radio', { name: 'Tasks' }).or(page.getByRole('button', { name: 'Tasks', exact: true })).first().click();
  await row(page, 'Order compost').click();
  await expect.poll(() => at(page)).toBe(`/task/${task.id}`);
  await tabs(page).filter({ hasText: 'Planting plan' }).getByRole('button').first().click();
  await expect.poll(() => at(page)).toBe(`/note/${plan.id}`);
  expect(await names(page)).toEqual(['Planting plan', 'Seed suppliers', 'Order compost']);

  await page.goBack();
  await expect.poll(() => current(page).innerText()).toBe('Order compost');

  await page.reload();
  await current(page).getByText('Order compost').waitFor();
  expect(await names(page)).toEqual(['Planting plan', 'Seed suppliers', 'Order compost']);
});

it('closes and moves between tabs from the keyboard', async () => {
  for (const title of ['One', 'Two', 'Three']) q.createNote({ title, body: `${title} text` });
  const page = await open('/notes');
  for (const title of ['One', 'Two', 'Three']) {
    await row(page, title).click();
    await body(page).getByText(`${title} text`).waitFor();
  }
  await page.keyboard.press('Control+Tab');
  await expect.poll(() => current(page).innerText()).toBe('One');
  await page.keyboard.press('Control+Shift+Tab');
  await expect.poll(() => current(page).innerText()).toBe('Three');
  await page.keyboard.press(`${mod}+w`);
  await expect.poll(() => names(page)).toEqual(['One', 'Two']);
  await expect.poll(() => current(page).innerText()).toBe('Two');
  // Back never reopens what was closed.
  await page.goBack();
  await expect.poll(() => names(page)).not.toContain('Three');
  while (await tabs(page).count()) {
    const left = await tabs(page).count();
    await page.keyboard.press(`${mod}+w`);
    await expect.poll(() => tabs(page).count()).toBe(left - 1);
  }
  await page.getByText('Pick a note or task to open it here.').waitFor();
  expect(at(page)).toBe('/notes');
});

it('keeps what you were writing, and undo, while you look at another tab', async () => {
  const note = q.createNote({ title: 'Trip', body: 'Pack bags' });
  q.createNote({ title: 'Packing list', body: 'Socks' });
  const page = await open(`/note/${note.id}`);
  await body(page).getByText('Pack bags').click();
  await page.keyboard.press('End');
  await page.keyboard.type(' tonight');
  await row(page, 'Packing list').click();
  await body(page).getByText('Socks').waitFor();
  await expect.poll(() => q.getNote(note.id)!.body).toBe('Pack bags tonight');

  await tabs(page).filter({ hasText: 'Trip' }).getByRole('button').first().click();
  await body(page).getByText('Pack bags tonight').waitFor();
  await body(page).focus();
  await page.keyboard.press(`${mod}+z`);
  await expect.poll(() => q.getNote(note.id)!.body).toBe('Pack bags');
});

it('starts the text of the note showing on Enter in its title, and leaves a title on Escape', async () => {
  for (const title of ['One', 'Two']) q.createNote({ title, body: `${title} text` });
  const page = await open('/notes');
  for (const title of ['One', 'Two', 'One']) {
    await row(page, title).click();
    await body(page).getByText(`${title} text`).waitFor();
    const field = page.locator('[data-document]:not([hidden])').getByLabel('Note title');
    await field.press('Enter');
    await expect.poll(() => body(page).evaluate((element) => element.contains(document.activeElement))).toBe(true);
    await field.press('Escape');
    expect(await field.evaluate((element) => element === document.activeElement)).toBe(false);
    expect(await names(page)).toContain(title);
  }
});

it('counts only the note you look at as viewed, and reads the others again only when they change', async () => {
  await context.addInitScript((key) => localStorage.setItem(key, 'http'), TRANSPORT_STORAGE_KEY);
  const behind = q.createNote({ title: 'Behind', body: 'Behind text' });
  const front = q.createNote({ title: 'Front', body: 'Front text' });
  const page = await open(`/note/${behind.id}`);
  await expect.poll(() => q.getNote(behind.id)!.lastViewedAt).toBeTruthy();
  await row(page, 'Front').click();
  await body(page).getByText('Front text').waitFor();
  await expect.poll(() => q.getNote(front.id)!.lastViewedAt).toBeTruthy();

  const viewed = q.getNote(behind.id)!.lastViewedAt;
  const reads: string[] = [];
  page.on('request', (request) => { if (request.url().includes('notes.get')) reads.push(decodeURIComponent(request.url())); });
  await body(page).getByText('Front text').click();
  await page.keyboard.type('typed ');
  await expect.poll(() => q.getNote(front.id)!.body).toContain('typed');
  await expect.poll(() => reads.filter((url) => url.includes(front.id)).length).toBeGreaterThan(0);
  expect(reads.filter((url) => url.includes(behind.id))).toEqual([]);
  q.updateNote(behind.id, { title: 'Renamed by an agent' }, { source: 'ai' });
  await expect.poll(() => names(page)).toEqual(['Renamed by an agent', 'Front']);
  expect(q.getNote(behind.id)!.lastViewedAt).toBe(viewed);
});

it('opens a note while another one saves', async () => {
  await context.addInitScript((key) => localStorage.setItem(key, 'http'), TRANSPORT_STORAGE_KEY);
  const first = q.createNote({ title: 'First', body: 'First text' });
  const second = q.createNote({ title: 'Second', body: 'Second text' });
  // A slow connection: the save starts before the second note arrives.
  let saving!: () => void;
  const saved = new Promise<void>((resolve) => { saving = resolve; });
  await context.route((url) => url.pathname.includes('notes.update'), async (route) => { await route.continue(); saving(); });
  await context.route((url) => url.pathname.includes('notes.get') && decodeURIComponent(url.search).includes(second.id), async (route) => { await saved; await route.continue(); });
  const page = await open(`/note/${first.id}`);
  await body(page).getByText('First text').click();
  await page.keyboard.type('typed ');
  await row(page, 'Second').click();
  await body(page).getByText('Second text').waitFor();
});

it('keeps search results up to date with what you do to them, and with changes made elsewhere', async () => {
  await context.addInitScript((key) => localStorage.setItem(key, 'http'), TRANSPORT_STORAGE_KEY);
  q.createNote({ title: 'Any note', body: 'The list starts with notes' });
  const task = q.createTask({ title: 'Order compost' });
  const page = await open(`/task/${task.id}`);
  await page.getByRole('radio', { name: 'Tasks' }).or(page.getByRole('button', { name: 'Tasks', exact: true })).first().click();
  await page.getByLabel('Search tasks').fill('compost');
  await row(page, 'Order compost').waitFor();
  const list = page.locator('div', { has: page.getByLabel('Search tasks') });
  // It shows at once, before the Home has answered.
  let answer!: () => void;
  const held = new Promise<void>((resolve) => { answer = resolve; });
  await page.route((url) => url.pathname.includes('/trpc/tasks.'), async (route) => { if (route.request().method() === 'POST') await held; await route.continue(); });
  await list.getByRole('button', { name: 'Complete task' }).first().click();
  await list.getByRole('button', { name: 'Reopen task' }).first().waitFor();
  expect(q.getTask(task.id)!.status).toBe('todo');
  answer();
  await expect.poll(() => q.getTask(task.id)!.status).toBe('done');
  await list.getByRole('button', { name: 'Reopen task' }).first().click();
  await expect.poll(() => q.getTask(task.id)!.status).toBe('todo');

  q.updateTask(task.id, { title: 'Order more compost' }, { source: 'ai' });
  await row(page, 'Order more compost').waitFor();
});

it("shows a task's new title once you leave the one you were in", async () => {
  q.createNote({ title: 'Any note', body: 'The list starts with notes' });
  const task = q.createTask({ title: 'Order compost' });
  const page = await open(`/task/${task.id}`);
  const title = page.getByLabel('Task title');
  await title.click();
  q.updateTask(task.id, { title: 'Order two bags of compost' }, { source: 'ai' });
  await expect.poll(() => names(page)).toEqual(['Order two bags of compost']);
  expect(await title.inputValue()).toBe('Order compost');
  await title.press('Escape');
  await expect.poll(() => title.inputValue()).toBe('Order two bags of compost');
});

it('takes a slide-over to a tab, and opens over Home everywhere else', async () => {
  const note = q.createNote({ title: 'Trip', body: 'Pack bags' });
  const page = await open('/');
  await page.getByText('Home', { exact: true }).waitFor();
  await page.evaluate((id) => (window as unknown as { openNote: (id: string) => void }).openNote(id), note.id);
  const over = page.getByRole('dialog');
  await over.locator('.rich-editor-body').getByText('Pack bags').click();
  await page.keyboard.press('End');
  await page.keyboard.type(' tonight');
  await page.keyboard.press(`${mod}+Enter`);
  await body(page).getByText('Pack bags tonight').waitFor();
  await over.waitFor({ state: 'detached' });
  expect(at(page)).toBe(`/note/${note.id}`);
  await expect.poll(() => q.getNote(note.id)!.body).toBe('Pack bags tonight');
});

it('opens a note in a window of its own, with tabs of its own', async () => {
  q.createNote({ title: 'One', body: 'One text' });
  const two = q.createNote({ title: 'Two', body: 'Two text' });
  // The desktop app names each of its windows and opens them.
  await context.addInitScript(() => {
    const windowId = new URLSearchParams(location.search).get('window') ?? 'main';
    (window as unknown as { riDesktop: object }).riDesktop = {
      platform: 'darwin', windowId, openExternal: async () => {},
      openWindow: async (href: string) => { window.open(`${href}?window=other`, '_blank', 'noopener'); },
    };
  });
  const page = await open('/notes');
  await row(page, 'One').click();
  await body(page).getByText('One text').waitFor();

  await row(page, 'Two').click({ button: 'right' });
  const [beside] = await Promise.all([context.waitForEvent('page'), page.getByRole('menuitem', { name: 'Open in new window' }).click()]);
  testTimeouts(beside, PAGE_LOAD_MS);
  await body(beside).getByText('Two text').waitFor();
  expect(at(beside)).toBe(`/note/${two.id}`);
  expect(await names(page)).toEqual(['One']);
  expect(await names(beside)).toEqual(['Two']);

  const [again] = await Promise.all([context.waitForEvent('page'), row(page, 'Two').click({ modifiers: [mod] })]);
  await again.waitForURL(`**/note/${two.id}*`);
  expect(await names(page)).toEqual(['One']);
});

it('says so when a note was deleted, and closes it', async () => {
  const note = q.createNote({ title: 'Old plan', body: 'Gone soon' });
  const page = await open(`/note/${note.id}`);
  await body(page).getByText('Gone soon').waitFor();
  q.deleteNote(note.id);
  await page.getByText('This note was deleted.').waitFor();
  await page.keyboard.press(`${mod}+w`);
  await page.getByText('Pick a note or task to open it here.').waitFor();
});
