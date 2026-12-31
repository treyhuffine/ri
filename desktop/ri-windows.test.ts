import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { BrowserWindow as ElectronWindow } from 'electron';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const electron = await vi.hoisted(async () => {
  const { EventEmitter } = await import('node:events');
  const area = { x: 0, y: 0, width: 1920, height: 1080 };
  let pages = 0;
  class BrowserWindow extends EventEmitter {
    static made: BrowserWindow[] = [];
    destroyed = false;
    loads: string[] = [];
    /** Set to have the next load fail, as one does when the address turns out to be a download. */
    refuse?: Error;
    webContents = Object.assign(new EventEmitter(), { id: pages += 1, send: vi.fn(), isDestroyed: () => this.destroyed, setWindowOpenHandler: vi.fn(), getURL: () => this.loads.at(-1) ?? '' });
    constructor(public options: { x: number; y: number; width: number; height: number }) { super(); BrowserWindow.made.push(this); }
    async loadURL(url: string) {
      if (this.refuse) throw this.refuse;
      this.loads.push(url);
      this.webContents.emit('did-navigate', {}, url);
    }
    isDestroyed() { return this.destroyed; }
    isVisible() { return true; }
    getNormalBounds() { const { x, y, width, height } = this.options; return { x, y, width, height }; }
    destroy() { this.destroyed = true; this.emit('closed'); }
    show() {}
    showInactive() {}
    moveTop() {}
  }
  return { BrowserWindow, dialog: {}, shell: { openExternal: vi.fn(async () => {}) }, screen: { getAllDisplays: () => [{ workArea: area }], getPrimaryDisplay: () => ({ workArea: area }) } };
});
vi.mock('electron', () => electron);
const { createRiWindows, savedMainPath, savedWindows, windowPath } = await import('./ri-windows');
const { connectViewerLinks, wantsWindow } = await import('./viewer-links');

const origin = 'https://localhost:42242';
const home = { id: 'home-1', origin, token: 'one' };
const bounds = { x: 40, y: 60, width: 900, height: 700 };
const note = { id: 'a1b2c3d4', path: '/note/abc', bounds };

let folder: string;
let file: string;
beforeEach(() => {
  electron.BrowserWindow.made = [];
  folder = fs.mkdtempSync(path.join(os.tmpdir(), 'ri-windows-'));
  file = path.join(folder, 'windows.json');
});
afterEach(() => fs.rmSync(folder, { recursive: true, force: true }));

/** The app's windows, over the file the last run left. */
function windows() {
  const go = new Map<ElectronWindow, (url: string) => void>();
  const all = createRiWindows({ file, preload: 'preload.cjs', session: {} as never, background: () => '#fff', main: () => undefined,
    ask: async () => null, confirm: async () => true, connect: (window, move) => { go.set(window, move); } });
  return Object.assign(all, { go });
}
const remembered = () => JSON.parse(fs.readFileSync(file, 'utf8')) as { home: string; windows: typeof note[] };

it('remembers where a window is without what its address carries', () => {
  expect(windowPath(`${origin}/note/abc?panel=chat`, origin)).toBe('/note/abc?panel=chat');
  expect(windowPath(`${origin}/#token=secret`, origin)).toBe('/');
  // Not a place to come back to: the sign-in page, a file, another site, or nothing at all.
  for (const url of [`${origin}/pair`, `${origin}/api/attachments/a.pdf`, 'https://example.com/note/abc', 'about:blank', '']) expect(windowPath(url, origin)).toBeNull();
});

it('reopens only what this Home left open, and nothing that does not read as that', () => {
  expect(savedWindows({ home: 'home-1', windows: [note] }, 'home-1')).toEqual([note]);
  expect(savedWindows({ home: 'home-2', windows: [note] }, 'home-1')).toEqual([]);
  expect(savedWindows({ home: 'home-1', windows: [
    { ...note, id: 'main' }, { ...note, id: '../../x' }, { ...note, path: 'https://example.com' }, { ...note, path: '//example.com' }, { ...note, path: 4 }, null, 'window', note,
  ] }, 'home-1')).toEqual([note]);
  for (const raw of [undefined, null, [], 'windows', { home: 'home-1' }, { home: 'home-1', windows: {} }]) expect(savedWindows(raw, 'home-1')).toEqual([]);
});

it('brings the main window back to the page it was on, for the same Home', () => {
  const at = (path: unknown, home = 'home-1') => savedMainPath({ ...bounds, home, path }, 'home-1');
  expect(at('/note/abc?panel=chat')).toBe('/note/abc?panel=chat');
  // Settings open over a page aren't a place of their own.
  expect(at('/?settings=general')).toBe('/');
  expect(at('/?session=abc&settings=plugins&plugin=github')).toBe('/?session=abc');
  expect(at('/agents?view=one&settings=general')).toBe('/agents?view=one');
  expect(at('/note/abc', 'home-2')).toBeNull();
  for (const path of ['https://example.com', '//example.com', 4, undefined]) expect(at(path)).toBeNull();
  // As an earlier version saved it: only where the window was.
  expect(savedMainPath(bounds, 'home-1')).toBeNull();
  expect(savedMainPath(undefined, 'home-1')).toBeNull();
});

it('brings back what was open when the app quit, where it was and under the same name', () => {
  const before = windows();
  before.connected(home);
  before.restore();
  before.open('/note/abc');
  const [{ id }] = remembered().windows;
  before.leave();
  expect(remembered().windows).toHaveLength(1);

  electron.BrowserWindow.made = [];
  const after = windows();
  after.connected(home);
  after.restore();
  expect(electron.BrowserWindow.made.map(({ loads }) => loads)).toEqual([[`${origin}/note/abc`]]);
  expect(after.of(electron.BrowserWindow.made[0].webContents.id)?.id).toBe(id);
});

it('keeps the last windows while the app waits in the menu bar after a login', () => {
  fs.writeFileSync(file, JSON.stringify({ home: 'home-1', windows: [note] }));
  const all = windows();
  all.connected(home);
  expect(remembered().windows).toEqual([note]);
  // From the Dock, before the main window was ever shown. The last ones come back with it.
  all.open('/task/t1');
  expect(remembered().windows.map(({ path }) => path)).toEqual(['/note/abc', '/task/t1']);
  // Showing the main window later brings back nothing twice, and quitting without it keeps both.
  all.restore();
  expect(all.windows()).toHaveLength(2);
  all.leave();
  expect(remembered().windows).toHaveLength(2);

  // Quitting from the menu bar without ever showing it loses nothing either.
  fs.writeFileSync(file, JSON.stringify({ home: 'home-1', windows: [note] }));
  const hidden = windows();
  hidden.connected(home);
  hidden.leave();
  expect(remembered().windows).toEqual([note]);
});

it('brings them back once, not after every reconnect', () => {
  fs.writeFileSync(file, JSON.stringify({ home: 'home-1', windows: [note] }));
  const all = windows();
  all.connected(home);
  all.restore();
  electron.BrowserWindow.made[0].destroy();
  all.connected({ ...home, token: 'two' });
  all.restore();
  expect(all.windows()).toHaveLength(0);
  expect(remembered().windows).toEqual([]);
});

it('starts clean on another Home', () => {
  fs.writeFileSync(file, JSON.stringify({ home: 'home-1', windows: [note] }));
  const all = windows();
  all.connected(home);
  all.restore();
  all.connected({ id: 'home-2', origin: 'https://other.example', token: 'two' });
  all.restore();
  expect(all.windows()).toHaveLength(0);
  all.open('/task/t1');
  expect(remembered()).toMatchObject({ home: 'home-2', windows: [{ path: '/task/t1' }] });
});

it('lets a window take input again when the address it left for was a download', async () => {
  const all = windows();
  all.connected(home);
  all.restore();
  all.open('/note/abc');
  const [window] = electron.BrowserWindow.made;
  window.refuse = Object.assign(new Error('ERR_ABORTED'), { code: 'ERR_ABORTED' });
  all.go.get(window as unknown as ElectronWindow)!(`${origin}/api/attachments/a.zip`);
  await vi.waitFor(() => expect(window.webContents.send).toHaveBeenCalledWith('desktop:resume'));
  expect(remembered().windows[0].path).toBe('/note/abc');
});

it('opens a window for ⌘-click and shift-click, and not for a link that only wants a tab', () => {
  expect(['background-tab', 'new-window'].every(each => wantsWindow(each as never))).toBe(true);
  expect(['foreground-tab', 'default', 'other'].some(each => wantsWindow(each as never))).toBe(false);
});

it('opens a file in this window when ⌘-click has no page to open', () => {
  const go = vi.fn();
  const openWindow = vi.fn((url: string) => !url.includes('/api/'));
  const window = new electron.BrowserWindow(bounds);
  connectViewerLinks(window as unknown as ElectronWindow, { origin: () => origin, go, openWindow });
  const click = window.webContents.setWindowOpenHandler.mock.calls[0][0] as (details: { url: string; disposition: string }) => unknown;

  click({ url: `${origin}/note/abc`, disposition: 'background-tab' });
  expect(go).not.toHaveBeenCalled();
  click({ url: `${origin}/api/attachments/a.pdf`, disposition: 'background-tab' });
  expect(go).toHaveBeenCalledExactlyOnceWith(`${origin}/api/attachments/a.pdf`);
  click({ url: 'https://example.com/', disposition: 'background-tab' });
  expect(electron.shell.openExternal).toHaveBeenCalledExactlyOnceWith('https://example.com/');
});
