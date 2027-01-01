/** Several windows of the real app at once (docs/multi-window.md), in a temporary
 * home: opening them, closing one, quitting with text still unsaved in every one,
 * and all of them coming back. Only native dialogs are controlled.
 * RI_DESKTOP_PACKAGE=... pnpm desktop:multi-window-smoke, or without a package
 * from source, after `pnpm desktop:build`. That uses the production build
 * `node desktop/launch.mjs --build-only` leaves, or Next's dev server without one. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import type { BrowserWindow } from 'electron';
import type { Page } from 'playwright-core';
import { serviceStatus } from '../src/lib/service/client';
import { acceptance, api, bounded, eventually, hydrated } from './acceptance-fixture';
import { viewerExit } from './viewer-exit';
import { noteTitleField } from './renderer-locators';
import { TRANSPORT_STORAGE_KEY } from '../src/lib/trpc/transport-state';

interface Dialogs { asked: { message: string; detail: string; buttons: string[]; window: number | null }[]; response: number }
type NativeFixture = typeof globalThis & { riWindowDialogs: Dialogs };

const source = !process.env.RI_DESKTOP_PACKAGE;
const development = source && !fs.existsSync(path.resolve(__dirname, '../.next-desktop/BUILD_ID'));

void acceptance('multi-window-smoke', async fixture => {
  let main = await fixture.launch();
  // Next's dev server compiles every page and route the first time it's asked for, longer than a check waits.
  if (development) await main.evaluate(async routes => { for (const route of routes) await fetch(route).catch(() => {}); }, ['/api/notes', '/api/tasks', '/notes', '/note/none', '/task/none', '/api/trpc/notes.get', '/']);
  const service = await serviceStatus();
  const database = path.join(fixture.root, 'data.db');
  const stored = (id: string) => {
    const db = new Database(database, { readonly: true, fileMustExist: true });
    try { return (db.prepare('SELECT body FROM notes WHERE id = ?').get(id) as { body: string }).body; }
    finally { db.close(); }
  };
  const note = (title: string) => api<{ id: string }>(main, '/api/notes', 'POST', { title, body: `The start of ${title.toLowerCase()}.` });
  const notes = [await note('First note'), await note('Second note'), await note('Third note')];
  const task = await api<{ id: string }>(main, '/api/tasks', 'POST', { title: 'A task in a window', rawInput: 'A task in a window' });

  /** The app's own process, with the dialogs a person would answer. */
  const controlDialogs = () => fixture.app!.evaluate(({ dialog, BrowserWindow }) => {
    const state: Dialogs = { asked: [], response: 0 };
    (globalThis as NativeFixture).riWindowDialogs = state;
    dialog.showMessageBox = (async (...args: unknown[]) => {
      const options = args.at(-1) as { message?: string; detail?: string; buttons?: string[] };
      state.asked.push({ message: options.message ?? '', detail: options.detail ?? '', buttons: options.buttons ?? [], window: args[0] instanceof BrowserWindow ? args[0].id : null });
      return { response: state.response, checkboxChecked: false };
    }) as typeof dialog.showMessageBox;
  });
  const dialogs = () => fixture.app!.evaluate(() => (globalThis as NativeFixture).riWindowDialogs);
  const count = () => fixture.app!.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length);
  const native = async <T>(page: Page, run: (window: BrowserWindow) => T) => (await fixture.app!.browserWindow(page)).evaluate(run);
  const nativeId = (page: Page) => native(page, window => window.id);
  const ready = async (page: Page) => {
    page.setDefaultTimeout(60_000);
    page.on('dialog', dialog => { void dialog.dismiss().catch(() => {}); });
    await page.waitForURL(url => url.protocol === 'https:');
    await hydrated(page);
    return page;
  };
  /** The window that opens from what `open` does. */
  const opened = async (open: () => Promise<unknown>) => {
    const [page] = await Promise.all([fixture.app!.waitForEvent('window', { timeout: 60_000 }), open()]);
    return ready(page);
  };
  /** The other windows after a restart. Playwright also lists the app's own loading page. */
  const restored = async (expected: number) => {
    const shown = () => fixture.app!.windows().filter(page => page !== main && page.url().startsWith('https:'));
    await eventually(async () => shown().length === expected, 'the pages of the other windows', 60_000);
    return Promise.all(shown().map(ready));
  };
  const openFrom = (page: Page, href: string) => opened(() => page.evaluate(href => window.riDesktop!.openWindow!(href), href));
  const body = (page: Page) => page.locator('.rich-editor-body[contenteditable="true"]').filter({ visible: true }).first();
  const type = async (page: Page, text: string) => {
    await body(page).click();
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+ArrowDown' : 'Control+End');
    await page.keyboard.type(` ${text}`);
  };
  const close = (page: Page) => native(page, window => window.close());
  /** Saves this page makes fail, as with the Home out of reach. They're sent over HTTP meanwhile, which can be stopped. */
  const saves = (url: URL) => url.pathname === '/api/trpc/notes.update';
  const blockSaves = async (page: Page) => {
    await page.evaluate(key => localStorage.setItem(key, 'http'), TRANSPORT_STORAGE_KEY);
    await page.route(saves, route => route.abort('connectionrefused'));
  };
  const allowSaves = async (page: Page) => {
    await page.unroute(saves);
    await page.evaluate(key => localStorage.removeItem(key), TRANSPORT_STORAGE_KEY);
  };
  const alive = async (page: Page) => {
    assert.equal(page.isClosed(), false);
    await page.waitForFunction(() => !document.body.inert);
  };
  const shot = (page: Page, name: string) => page.screenshot({ path: path.join(fixture.base, `${name}.png`), timeout: 15_000 }).catch(() => {});

  await controlDialogs();
  assert.equal(await count(), 1);
  // The server only knows dark. The head script corrects the document before it's drawn, so nothing
  // inside may say it again, or a window in light opens dark.
  assert.deepEqual(await main.evaluate(async () => {
    const page = new DOMParser().parseFromString(await (await fetch('/')).text(), 'text/html');
    return [...page.querySelectorAll('.dark')].map(element => element.tagName);
  }), ['HTML']);
  assert.deepEqual(await main.evaluate(() => { const desktop = window.riDesktop!; return [desktop.windowId, typeof desktop.browser, typeof desktop.onQuickCapture, typeof desktop.openWindow]; }),
    ['main', 'object', 'function', 'function']);

  // Opening: from the page, from the menu, and from a link.
  const first = await openFrom(main, `/note/${notes[0].id}`);
  await noteTitleField(first).waitFor();
  assert.equal(await noteTitleField(first).inputValue(), 'First note');
  assert.deepEqual(await first.evaluate(() => { const desktop = window.riDesktop!; return [desktop.windowId === 'main', typeof desktop.browser, typeof desktop.onQuickCapture, typeof desktop.settings]; }),
    [false, 'undefined', 'undefined', 'function']);
  await eventually(async () => (await native(first, window => window.getTitle())).includes('First note'), 'a window named after its note');
  const beside = await native(first, window => window.getBounds()); const from = await native(main, window => window.getBounds());
  assert.deepEqual([beside.width, beside.height], [from.width, from.height]);
  await shot(first, 'note-window');
  fixture.check('A note opens in its own window, signed in, named after the note and without the main window’s jobs');

  const file = await fixture.app!.evaluate(({ Menu }) => Menu.getApplicationMenu()!.items[1].submenu!.items.map(item => [item.label, item.accelerator]));
  assert.deepEqual(file, [['New Window', 'CmdOrCtrl+N'], ['', null], ['Close Window', 'CmdOrCtrl+W']], 'The File menu, beside the app’s own');
  const home = await opened(() => fixture.app!.evaluate(({ Menu, BrowserWindow }) => {
    const item = Menu.getApplicationMenu()?.getMenuItemById('ri-new-window');
    if (!item?.enabled) throw new Error('No New Window command');
    item.click(item, BrowserWindow.getAllWindows()[0], {} as never);
  }));
  assert.equal(new URL(home.url()).pathname, '/');
  await home.locator('aside:visible').first().waitFor();
  await shot(home, 'new-window');
  fixture.check('New Window opens Home beside the others');

  // In the browser, the keys for Close Window close the tab, and the menu item still closes the window.
  await main.getByRole('button', { name: 'More', exact: true }).first().click();
  await main.getByRole('button', { name: 'Browser', exact: true }).click();
  const browser = main.locator('.ri-browser');
  const tabs = browser.getByRole('tab');
  await browser.getByRole('button', { name: 'New tab', exact: true }).click();
  await tabs.nth(1).waitFor();
  const closeWindow = async (keys: boolean) => {
    await browser.locator('.ri-browser-address').click();
    await fixture.app!.evaluate(({ Menu, BrowserWindow }, { id, keys }) => {
      const window = BrowserWindow.fromId(id)!;
      Menu.getApplicationMenu()!.getMenuItemById('ri-hide-window')!.click({ triggeredByAccelerator: keys }, window, window.webContents);
    }, { id: await nativeId(main), keys });
  };
  await closeWindow(true);
  await eventually(async () => await tabs.count() === 1, 'the tab closed');
  assert.equal(await native(main, window => window.isVisible()), true, 'The keys closed the window, not the tab');
  await closeWindow(false);
  await eventually(async () => !await native(main, window => window.isVisible()), 'Close Window closing the window');
  assert.equal(await tabs.count(), 1);
  await fixture.app!.evaluate(({ Menu }) => { const item = Menu.getApplicationMenu()!.getMenuItemById('ri-show-window')!; item.click(item, undefined, {} as never); });
  await eventually(() => native(main, window => window.isVisible()), 'the window back');
  fixture.check('In the browser, Close Window closes the window and its keys close the tab');

  await home.evaluate(href => { const link = document.createElement('a'); link.href = href; link.id = 'to-task'; link.textContent = 'Task'; link.style.cssText = 'position:fixed;z-index:9999;left:300px;top:200px'; document.body.append(link); }, `/task/${task.id}`);
  const taskWindow = await opened(() => home.locator('#to-task').click({ modifiers: [process.platform === 'darwin' ? 'Meta' : 'Control'] }));
  assert.equal(new URL(taskWindow.url()).pathname, `/task/${task.id}`);
  assert.equal(new URL(home.url()).pathname, '/', '⌘-click moved the window it was in');
  assert.equal(await count(), 4);
  await assert.rejects(main.evaluate(() => window.riDesktop!.openWindow!('https://example.com/')));
  await assert.rejects(main.evaluate(() => window.riDesktop!.openWindow!('/pair')));
  assert.equal(await count(), 4);
  fixture.check('⌘-click on a link opens it in a new window, and only Ri’s own pages open');

  // The same note in two windows.
  await fixture.navigate(`/note/${notes[0].id}`);
  await type(first, 'Written in the second window.');
  await main.getByText('Written in the second window.').first().waitFor();
  await type(main, 'And in the first.');
  await first.getByText('And in the first.').first().waitFor();
  await eventually(async () => ['Written in the second window.', 'And in the first.'].every(text => stored(notes[0].id).includes(text)), 'both windows’ text saved');
  fixture.check('Two windows on one note show each other’s text, and both are saved');

  // Closing one saves first, and closes only it.
  await close(taskWindow);
  await eventually(async () => await count() === 3, 'the task’s window closed');
  await type(first, 'Typed just before closing.');
  await close(first);
  await eventually(async () => await count() === 2, 'the note’s window closed');
  assert(stored(notes[0].id).includes('Typed just before closing.'), 'Closing a window lost what was typed in it');
  assert.deepEqual((await dialogs()).asked, []);
  await alive(main); await alive(home);
  assert.equal((await serviceStatus())?.runId, service!.runId);
  fixture.check('Closing a window saves what was just typed and leaves the others open');

  const second = await openFrom(main, `/note/${notes[1].id}`);
  await noteTitleField(second).waitFor();
  await blockSaves(second);
  await type(second, 'Written while saving fails.');
  await close(second);
  await eventually(async () => (await dialogs()).asked.length === 1, 'the question about unsaved text');
  const asked = (await dialogs()).asked[0];
  assert.deepEqual([asked.message, asked.buttons, asked.window], ['Some changes have not finished saving', ['Keep open', 'Close anyway'], await nativeId(second)]);
  assert.match(asked.detail, /Keep this window open/);
  await alive(second);
  assert.equal(await count(), 3);
  assert(!stored(notes[1].id).includes('while saving fails'));
  fixture.check('A window that cannot save asks first, and stays open with its text');

  // The same on Quit, which goes nowhere until every window has saved.
  await fixture.app!.evaluate(({ Menu, BrowserWindow }) => { const item = Menu.getApplicationMenu()!.getMenuItemById('ri-quit')!; item.click(item, BrowserWindow.getAllWindows()[0], {} as never); });
  await eventually(async () => (await dialogs()).asked.length === 2, 'the question about unsaved text on Quit');
  assert.deepEqual([(await dialogs()).asked[1].buttons, (await dialogs()).asked[1].window], [['Keep open', 'Quit anyway'], await nativeId(second)]);
  for (const page of [main, home, second]) await alive(page);
  assert.equal(await count(), 3);
  await allowSaves(second);
  fixture.check('Quit stops for the one window that cannot save, and every window carries on');

  // Quit with something typed in all of them a moment before.
  await fixture.navigate(`/note/${notes[0].id}`);
  await bounded(home.evaluate(href => { const link = document.createElement('a'); link.href = href; document.body.append(link); link.click(); link.remove(); }, `/note/${notes[2].id}`), 'moving a window', 10_000);
  await home.waitForURL(url => url.pathname === `/note/${notes[2].id}`); await hydrated(home); await noteTitleField(home).waitFor();
  // Hosted Macs can have only 684 pixels of usable height. Ask for a place
  // inside this display, and remember the bounds the window actually accepted.
  const placed = await fixture.app!.evaluate(({ BrowserWindow, screen }, id) => {
    const window = BrowserWindow.fromId(id)!;
    const area = screen.getDisplayMatching(window.getBounds()).workArea;
    const [minWidth, minHeight] = window.getMinimumSize();
    const width = Math.max(minWidth, Math.min(1000, area.width - 48));
    const height = Math.max(minHeight, Math.min(720, area.height - 48));
    window.setBounds({ x: area.x + Math.max(0, Math.min(60, area.width - width)), y: area.y + Math.max(0, Math.min(90, area.height - height)), width, height });
    return window.getBounds();
  }, await nativeId(home));
  const names = [await second.evaluate(() => window.riDesktop!.windowId), await home.evaluate(() => window.riDesktop!.windowId)].sort();
  await Promise.all([[main, 'Main at the last second.'], [second, 'Second at the last second.'], [home, 'Third at the last second.']].map(async ([page, text]) => {
    await body(page as Page).evaluate((element, text) => { (element as HTMLElement).focus(); getSelection()!.selectAllChildren(element); getSelection()!.collapseToEnd(); document.execCommand('insertText', false, ` ${text}`); }, text as string);
  }));
  await fixture.quit();
  assert(stored(notes[0].id).includes('Main at the last second.'), 'Quit lost the main window’s text');
  assert(stored(notes[1].id).includes('Written while saving fails.') && stored(notes[1].id).includes('Second at the last second.'), 'Quit lost the second window’s text');
  assert(stored(notes[2].id).includes('Third at the last second.'), 'Quit lost the third window’s text');
  fixture.check('Quit waits for every window to save what was typed a moment before');

  main = await fixture.launch([], { others: 2 });
  await controlDialogs();
  await eventually(async () => await count() === 3, 'the other windows back', 60_000);
  const others = await restored(2);
  const back = await Promise.all(others.map(async page => ({ page, path: new URL(page.url()).pathname, name: await page.evaluate(() => window.riDesktop!.windowId) })));
  assert.deepEqual(back.map(each => each.name).sort(), names);
  assert.equal(new URL(main.url()).pathname, `/note/${notes[0].id}`, 'The main window came back somewhere else');
  assert.deepEqual(back.map(each => each.path).sort(), [`/note/${notes[1].id}`, `/note/${notes[2].id}`].sort());
  const third = back.find(each => each.path.endsWith(notes[2].id))!.page;
  assert.deepEqual(await native(third, window => window.getBounds()), placed);
  await noteTitleField(third).waitFor();
  await third.getByText('Third at the last second.').first().waitFor();
  await shot(third, 'restored-window');
  fixture.check('Every window comes back after a restart, with its page, name, place and size');

  if (process.platform === 'darwin') {
    await close(main);
    await eventually(async () => !(await native(main, window => window.isVisible())), 'the main window put away');
    assert.equal(await native(third, window => window.isVisible()), true);
    await fixture.app!.evaluate(({ app }) => { app.emit('activate', {}, true); });
    await eventually(async () => native(main, window => window.isVisible()), 'the main window back from the Dock');
    fixture.check('Closing the main window keeps the others, and the Dock brings it back');
  }

  // A window that's closed stays closed.
  await close(third);
  await eventually(async () => await count() === 2, 'one of the restored windows closed');
  await fixture.quit();
  main = await fixture.launch([], { others: 1 });
  await eventually(async () => await count() === 2, 'only the window left open back', 60_000);
  await restored(1);
  await new Promise(resolve => setTimeout(resolve, 1_000));
  assert.equal(await count(), 2);
  fixture.check('A window closed before quitting does not come back');

  // The main window's page crashes, and the person quits from the question about it.
  const [left] = await restored(1);
  const leftNote = notes.find(each => new URL(left.url()).pathname.endsWith(each.id))!;
  await noteTitleField(left).waitFor();
  await controlDialogs();
  await fixture.app!.evaluate(() => { (globalThis as NativeFixture).riWindowDialogs.response = 1; });
  await type(left, 'Typed as the other window crashed.');
  const app = fixture.app!;
  await viewerExit(app, () => native(main, window => window.webContents.forcefullyCrashRenderer()), { label: 'Quit after a crash', report: fixture.report });
  fixture.app = undefined; fixture.page = undefined;
  assert(stored(leftNote.id).includes('Typed as the other window crashed.'), 'Quitting after a crash lost another window’s text');
  fixture.check('Quit after the main window crashes still saves the others');
}, { source, development }).catch(error => { console.error(error); process.exitCode = 1; });
