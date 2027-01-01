/**
 * One note open in two windows, on the real Home: the real editor, save queue
 * and live connection in two pages that share browser storage, as two windows
 * of the desktop app do, over the real router and database. This is the case
 * that used to lose text: the window that hadn't heard of an edit saved its
 * whole older copy over it (docs/multi-window.md).
 */
import type { BrowserContext, Page } from 'playwright-core';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { createTestHome, type TestHome } from '@/test/fixtures/home';
import { startHomeServer, type HomeServer } from '@/test/fixtures/home-server';
import { browserFixture } from '@/test/fixtures/browser-fixture';
import { BROWSER_SETUP_MS, PAGE_LOAD_MS, testTimeouts } from '@/test/fixtures/browser-timeouts';
import { TRANSPORT_STORAGE_KEY } from '@/lib/trpc/transport-state';

let home: TestHome;
let server: HomeServer;
let fixture: Awaited<ReturnType<typeof browserFixture>>;
let context: BrowserContext;
let q: typeof import('@/lib/db/queries');
let bundle: string;

beforeAll(async () => {
  vi.stubEnv('RI_MIRROR_DISABLED', '1');
  home = await createTestHome({ prefix: 'ri-two-windows-' });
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
    import { NoteEditor } from './src/components/editor/rich-editor';
    import { TipProvider } from './src/components/ui/tip';
    import { useNote, useUpdateNote } from './src/hooks/use-notes';
    import { useDocumentAutosave, useLiveText, usePendingDocument } from './src/hooks/use-document-autosave';
    import { useGlobalSessionStream } from './src/hooks/use-global-session-stream';
    const id = new URLSearchParams(location.search).get('note');
    function Page() {
      useGlobalSessionStream();
      const { data } = useNote(id);
      const note = usePendingDocument('notes', id, data);
      const update = useUpdateNote();
      const live = useLiveText('notes', id);
      const autosave = useDocumentAutosave('notes', id, data, update.mutateAsync);
      return note ? <NoteEditor title={note.title} body={note.body} live={live} hideFooter
        onTitleChange={title => autosave({ title })} onBodyChange={body => autosave({ body })} /> : null;
    }
    createRoot(document.getElementById('root')).render(
      <QueryClientProvider client={getQueryClient()}><TipProvider><Page /></TipProvider></QueryClientProvider>);
  `);
  bundle = await (await fetch(`${fixture.url}/bundle.js`)).text();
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
  context = await fixture.browser.newContext();
  // The live connection signs in by cookie, as in the app.
  const { SESSION_COOKIE_NAME } = await import('@/lib/auth/session');
  await context.addCookies([{ name: SESSION_COOKIE_NAME, value: home.token, url: server.url }]);
  await context.addInitScript((token) => localStorage.setItem('ri.token', token), home.token);
  await context.route(`${server.url}/window*`, (route) => route.fulfill({
    contentType: 'text/html',
    body: '<!doctype html><meta charset="utf-8"><div id="root"></div><script src="/window.js"></script>',
  }));
  await context.route(`${server.url}/window.js`, (route) => route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: bundle }));
});

async function openWindow(noteId: string, beside?: Page): Promise<Page> {
  const url = `${server.url}/window?note=${noteId}`;
  let page: Page;
  if (beside) {
    // Its own window, so both stay on screen. A second tab would put the first in the background.
    [page] = await Promise.all([
      context.waitForEvent('page'),
      beside.evaluate((address) => { window.open(address, '_blank', 'popup,width=700,height=600'); }, url),
    ]);
  } else {
    page = await context.newPage();
  }
  testTimeouts(page, 10_000);
  page.on('pageerror', (error) => console.error(error));
  if (!beside) await page.goto(url);
  await page.locator('.rich-editor-body').waitFor({ timeout: PAGE_LOAD_MS });
  return page;
}
const paragraph = (page: Page, text: string) => page.locator('.rich-editor-body p', { hasText: text });
/**
 * Where a person's caret is by the time they type. A test clicks in no time at
 * all, and on a busy computer the editor can put its own caret back before it
 * hears of the click. So click again until the caret is there, far enough apart
 * not to count as a double click.
 */
async function caretAtEndOf(page: Page, text: string) {
  await expect.poll(async () => {
    await paragraph(page, text).click();
    await page.keyboard.press('End');
    return page.evaluate(() => {
      const { editor } = document.querySelector('.rich-editor-body') as unknown as { editor: import('@tiptap/core').Editor };
      const { $head } = editor.state.selection;
      return $head.parentOffset === $head.parent.content.size && $head.parent.textContent;
    });
  }, { interval: 600, timeout: 10_000 }).toContain(text);
}
async function typeAtEndOf(page: Page, text: string, typed: string) {
  await caretAtEndOf(page, text);
  await page.keyboard.type(typed);
}
const stored = (id: string) => q.getNote(id)!.body;

it('shows an edit in the other window, and keeps both when both windows edit', async () => {
  const note = q.createNote({ title: 'Trip', body: 'Pack bags\n\nBook train\n\nCall home' });
  const a = await openWindow(note.id);
  const b = await openWindow(note.id, a);

  await typeAtEndOf(a, 'Pack bags', ' tonight');
  await paragraph(b, 'Pack bags tonight').waitFor();

  await typeAtEndOf(b, 'Call home', ' at six');
  await paragraph(a, 'Call home at six').waitFor();
  await expect.poll(() => stored(note.id)).toBe('Pack bags tonight\n\nBook train\n\nCall home at six');
}, 60_000);

it('never saves an older copy over newer text, even with no live connection', async () => {
  const note = q.createNote({ title: 'Trip', body: 'Pack bags\n\nBook train\n\nCall home' });
  // B hears of nothing until it saves.
  await context.route(`${server.url}/api/live*`, (route) => route.abort());
  const b = await openWindow(note.id);
  q.updateNote(note.id, { body: 'Pack bags tonight\n\nBook train\n\nCall home' }, { source: 'human' });
  await typeAtEndOf(b, 'Call home', ' at six');
  await expect.poll(() => stored(note.id)).toBe('Pack bags tonight\n\nBook train\n\nCall home at six');
  await paragraph(b, 'Pack bags tonight').waitFor();
}, 60_000);

it('keeps typing, the caret and undo where they are when text arrives', async () => {
  const note = q.createNote({ title: 'Trip', body: 'Pack bags\n\nBook train\n\nCall home' });
  const a = await openWindow(note.id);
  await typeAtEndOf(a, 'Call home', ' at');
  await expect.poll(() => stored(note.id)).toContain('Call home at');

  // An agent adds a line above the caret while this window has the note focused.
  q.updateNote(note.id, { body: 'Passport\n\nPack bags\n\nBook train\n\nCall home at' }, { source: 'ai' });
  await paragraph(a, 'Passport').waitFor();
  await a.keyboard.type(' six');
  await expect.poll(() => stored(note.id)).toBe('Passport\n\nPack bags\n\nBook train\n\nCall home at six');

  await a.keyboard.press(process.platform === 'darwin' ? 'Meta+z' : 'Control+z');
  await expect.poll(() => stored(note.id)).not.toContain('six');
  expect(stored(note.id)).toContain('Passport');
}, 60_000);

it('leaves the caret and undo in a paragraph when an agent changes the ones around it', async () => {
  const note = q.createNote({ title: 'Trip', body: 'Pack bags\n\nBook train\n\nCall home' });
  const a = await openWindow(note.id);
  await typeAtEndOf(a, 'Book train', ' early');
  await expect.poll(() => stored(note.id)).toContain('Book train early');

  q.updateNote(note.id, { body: 'Pack two bags\n\nBook train early\n\nCall home at six' }, { source: 'ai' });
  await paragraph(a, 'Call home at six').waitFor();
  await a.keyboard.type(' on Friday');
  await expect.poll(() => stored(note.id)).toBe('Pack two bags\n\nBook train early on Friday\n\nCall home at six');

  for (let i = 0; i < 2; i += 1) await a.keyboard.press(process.platform === 'darwin' ? 'Meta+z' : 'Control+z');
  await expect.poll(() => stored(note.id)).toBe('Pack two bags\n\nBook train\n\nCall home at six');
}, 60_000);

it('keeps every word when both windows type at the same time', async () => {
  const note = q.createNote({ title: 'Trip', body: 'Morning\n\nMiddle\n\nEvening' });
  const a = await openWindow(note.id);
  const b = await openWindow(note.id, a);
  await caretAtEndOf(a, 'Morning');
  await caretAtEndOf(b, 'Evening');
  await Promise.all([
    a.keyboard.type(' walk by the river before anyone is up', { delay: 40 }),
    b.keyboard.type(' dinner with the neighbours next door', { delay: 40 }),
  ]);
  const both = 'Morning walk by the river before anyone is up\n\nMiddle\n\nEvening dinner with the neighbours next door';
  await expect.poll(() => stored(note.id)).toBe(both);
  for (const page of [a, b]) {
    await paragraph(page, 'before anyone is up').waitFor();
    await paragraph(page, 'neighbours next door').waitFor();
  }
}, 60_000);

it('keeps both when the windows change two items of a list next to each other', async () => {
  const note = q.createNote({ title: 'Trip', body: '- Buy milk\n- Call Sam' });
  const a = await openWindow(note.id);
  const b = await openWindow(note.id, a);
  await caretAtEndOf(a, 'Buy milk');
  await caretAtEndOf(b, 'Call Sam');
  await Promise.all([a.keyboard.type(' and eggs for the week', { delay: 40 }), b.keyboard.type(' about the spare keys', { delay: 40 })]);
  // The editor keeps an empty line after a list.
  await expect.poll(() => stored(note.id)).toMatch(/^- Buy milk and eggs for the week\n- Call Sam about the spare keys(\s|&nbsp;)*$/);
}, 60_000);

it('leaves the caret and undo in a paragraph an agent finished and added to', async () => {
  const note = q.createNote({ title: 'Trip', body: 'Paint door' });
  const a = await openWindow(note.id);
  await typeAtEndOf(a, 'Paint door', ' red');
  await expect.poll(() => stored(note.id)).toBe('Paint door red');
  q.updateNote(note.id, { body: 'Paint door red today\n\nBuy brushes' }, { source: 'ai' });
  await paragraph(a, 'Buy brushes').waitFor();
  await a.keyboard.type(' twice');
  await expect.poll(() => stored(note.id)).toBe('Paint door red twice today\n\nBuy brushes');
  for (let i = 0; i < 2; i += 1) await a.keyboard.press(process.platform === 'darwin' ? 'Meta+z' : 'Control+z');
  await expect.poll(() => stored(note.id)).toBe('Paint door today\n\nBuy brushes');
}, 60_000);

it("neither doubles a line nor brings one back when a save's answer is lost", async () => {
  const note = q.createNote({ title: 'Trip', body: 'Pack\n\nCall home' });
  // Over HTTP a test can cut off one answer, as a dropped connection does.
  await context.addInitScript((key) => localStorage.setItem(key, 'http'), TRANSPORT_STORAGE_KEY);
  let lose = true;
  await context.route((url) => url.pathname.includes('notes.update'), async (route) => {
    if (!lose) return route.continue();
    lose = false;
    await route.fetch();
    await route.abort();
  });
  const a = await openWindow(note.id);
  await typeAtEndOf(a, 'Pack', ' the wee');
  await expect.poll(() => stored(note.id)).toBe('Pack the wee\n\nCall home');
  await a.keyboard.type('kend bag');
  await expect.poll(() => stored(note.id)).toBe('Pack the weekend bag\n\nCall home');

  lose = true;
  await typeAtEndOf(a, 'Call home', ' at six');
  await expect.poll(() => stored(note.id)).toContain('Call home at six');
  for (let i = 0; i < ' at six'.length; i += 1) await a.keyboard.press('Backspace');
  await expect.poll(() => stored(note.id)).toBe('Pack the weekend bag\n\nCall home');
  expect(await a.locator('.rich-editor-body p').allInnerTexts()).toEqual(['Pack the weekend bag', 'Call home']);
}, 60_000);
