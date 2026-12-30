/**
 * Ri's other windows (docs/multi-window.md). The main window (desktop/main.ts)
 * keeps the jobs there can be only one of: quick capture, notifications,
 * updates, the person's own browser and setup. These are plain views of the same
 * Ri beside it: the same session, so already signed in, and the same page.
 *
 * Closing one saves first and closes only it. Quitting and updating ask every
 * one of them to save, and they reopen where they were: the same address, place
 * and size, and the same name, which is how the page finds its own tabs and
 * panels again (`windowId`, src/lib/client/window-state.ts).
 */

import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import { BrowserWindow, dialog, screen } from 'electron';
import { APP_NAME } from '../src/constants/app';
import type { CloseHold } from './close-guard';
import { sameOrigin } from './trust';
import { cascadedBounds, initialWindowBounds, MIN_WINDOW_SIZE, type Area } from './window-bounds';

/** The main window's name, to its page and in what the page remembers. */
export const MAIN_WINDOW = 'main';

interface SavedWindow { id: string; path: string; bounds: Area }
/** The Home the windows show, whose addresses these are. */
export interface WindowHome { id: string; origin: string; token: string }
interface OpenWindow {
  id: string;
  window: BrowserWindow;
  path: string;
  /** Its page says when it's safe to close. One still loading, or a plain file, has nothing to save. */
  saves: boolean;
  closing: boolean;
}

/** What the last run left open, for this Home. Anything that doesn't read as that is no windows. */
export function savedWindows(raw: unknown, homeId: string): SavedWindow[] {
  const saved = raw as { home?: unknown; windows?: unknown } | null;
  if (!saved || typeof saved !== 'object' || saved.home !== homeId || !Array.isArray(saved.windows)) return [];
  return saved.windows.filter((entry): entry is SavedWindow => !!entry && typeof entry === 'object'
    && typeof entry.id === 'string' && /^[\w-]{1,40}$/.test(entry.id) && entry.id !== MAIN_WINDOW
    && typeof entry.path === 'string' && entry.path.startsWith('/') && !entry.path.startsWith('//'));
}

/** The address to come back to. Never the fragment, which can carry the pairing
 * token, nor the sign-in page, which only stands in for the one it's covering. */
export function windowPath(url: string, origin: string): string | null {
  if (!sameOrigin(url, origin)) return null;
  const { pathname, search } = new URL(url);
  return pathname.startsWith('/api/') || pathname === '/pair' ? null : pathname + search;
}

/** Where the main window comes back to: what it showed when the app last quit,
 * for this Home. Settings open over a page aren't a place, so the page under them is. */
export function savedMainPath(raw: unknown, homeId: string): string | null {
  const saved = raw as { home?: unknown; path?: unknown } | null;
  if (!saved || typeof saved !== 'object' || saved.home !== homeId || typeof saved.path !== 'string') return null;
  if (!saved.path.startsWith('/') || saved.path.startsWith('//')) return null;
  const url = new URL(saved.path, 'https://ri.invalid');
  // What Settings adds to the address of the page it's over (settings-modal.tsx).
  if (url.searchParams.has('settings')) for (const added of ['settings', 'plugin']) url.searchParams.delete(added);
  return url.pathname + url.search;
}

export interface RiWindowsOptions {
  /** Where the open windows are remembered. */
  file: string;
  preload: string;
  session: Electron.Session;
  icon?: Electron.NativeImage;
  background(): string;
  /** The window a new one opens beside, and the one it's behind after a restart. */
  main(): BrowserWindow | undefined;
  /** Asks a window's page to save. Null once nothing would be lost. */
  ask(page: Electron.WebContents): Promise<CloseHold | null>;
  /** What the person says about a window that couldn't save. True goes ahead anyway. */
  confirm(window: BrowserWindow, hold: CloseHold, intent: 'quit' | 'continue' | 'close'): Promise<boolean>;
  /** Links and permissions, the same as the main window's. `go` moves the window, saving first. */
  connect(window: BrowserWindow, go: (url: string) => void): void;
}

export function createRiWindows(options: RiWindowsOptions) {
  const open = new Map<string, OpenWindow>();
  let home: WindowHome | undefined;
  /** Set once the app is leaving, so windows closing with it are still remembered. */
  let leaving = false;
  /** The last run's windows are back. Until then the file still holds them, so nothing writes over it. */
  let restored = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const alive = () => [...open.values()].filter(({ window }) => !window.isDestroyed());

  function save() {
    clearTimeout(timer);
    if (leaving || !home || !restored) return;
    const windows: SavedWindow[] = alive().map(({ id, path, window }) => ({ id, path, bounds: window.getNormalBounds() }));
    try {
      fs.writeFileSync(`${options.file}.tmp`, JSON.stringify({ home: home.id, windows }), { mode: 0o600 });
      fs.renameSync(`${options.file}.tmp`, options.file);
    } catch (error) { console.warn('[desktop] Could not remember the open windows:', error instanceof Error ? error.message : error); }
  }
  const saveSoon = () => { clearTimeout(timer); timer = setTimeout(save, 500); };

  /** Loads an address the page has already agreed to leave for. */
  async function load(window: BrowserWindow, url: string) {
    const contents = window.webContents;
    const approved = (event: Electron.Event) => event.preventDefault();
    contents.once('will-prevent-unload', approved);
    try { await window.loadURL(url); }
    catch (error) {
      if (window.isDestroyed()) return;
      // The page got ready to leave and is still here, as it is when the address was a download.
      contents.send('desktop:resume');
      if ((error as { code?: string }).code !== 'ERR_ABORTED') console.warn('[desktop] A window could not load:', error instanceof Error ? error.message.replace(/#.*$/, '') : 'Failed');
    } finally { if (!contents.isDestroyed()) contents.removeListener('will-prevent-unload', approved); }
  }

  const ask = ({ window, saves }: OpenWindow) => saves ? options.ask(window.webContents) : Promise.resolve(null);

  /** Saves, asking the person about what couldn't be. True means the page may go. */
  async function settled(entry: OpenWindow, intent: 'continue' | 'close'): Promise<boolean> {
    const { window } = entry;
    const hold = await ask(entry);
    if (window.isDestroyed()) return false;
    if (!hold || await options.confirm(window, hold, intent)) return !window.isDestroyed();
    if (!window.isDestroyed()) window.webContents.send('desktop:resume');
    return false;
  }

  async function close(entry: OpenWindow) {
    if (entry.closing) return;
    entry.closing = true;
    try { if (await settled(entry, 'close')) entry.window.destroy(); }
    finally { entry.closing = false; }
  }

  function create(id: string, path: string, bounds: Area, focus: boolean): OpenWindow {
    const window = new BrowserWindow({
      ...bounds, show: false, minWidth: MIN_WINDOW_SIZE.width, minHeight: MIN_WINDOW_SIZE.height, title: APP_NAME,
      ...(options.icon ? { icon: options.icon } : {}),
      ...(process.platform === 'darwin' ? { titleBarStyle: 'hiddenInset' as const, trafficLightPosition: { x: 12, y: 12 } } : {}),
      backgroundColor: options.background(),
      webPreferences: { preload: options.preload, session: options.session, nodeIntegration: false, contextIsolation: true, sandbox: true, webviewTag: false },
    });
    const entry: OpenWindow = { id, window, path, saves: false, closing: false };
    open.set(id, entry);
    const moved = (url: string) => {
      const next = home && windowPath(url, home.origin);
      if (next && next !== entry.path) { entry.path = next; saveSoon(); }
    };
    window.on('move', saveSoon);
    window.on('resize', saveSoon);
    window.webContents.on('did-navigate', (_event, url) => { entry.saves = false; moved(url); });
    window.webContents.on('did-navigate-in-page', (_event, url, mainFrame) => { if (mainFrame) moved(url); });
    window.on('close', event => { if (!leaving) { event.preventDefault(); void close(entry); } });
    window.on('closed', () => { if (open.delete(id)) save(); });
    window.webContents.on('render-process-gone', async (_event, details) => {
      if (leaving || details.reason === 'clean-exit' || window.isDestroyed()) return;
      const { response } = await dialog.showMessageBox(window, { type: 'error', message: 'This window stopped responding',
        detail: 'Your other windows and your agents keep going. Reload it to recover drafts kept on this computer.', buttons: ['Reload', 'Close Window'], defaultId: 0 });
      if (window.isDestroyed()) return;
      if (response === 0 && home) void load(window, home.origin + entry.path); else window.destroy();
    });
    options.connect(window, url => { void settled(entry, 'continue').then(ok => { if (ok) return load(window, url); }); });
    if (focus) window.show(); else window.showInactive();
    void load(window, home!.origin + path);
    return entry;
  }

  /** The question goes with the window it's about, in front even if it was put away. */
  function answer(window: BrowserWindow, hold: CloseHold, intent: 'quit' | 'continue') {
    if (window.isMinimized()) window.restore();
    window.show();
    return options.confirm(window, hold, intent);
  }

  function areas() { return screen.getAllDisplays().map(display => display.workArea); }

  return {
    /** A window on one of Ri's own addresses, Home without one. False for anywhere else, or with no Ri to show. */
    open(href = '/', from?: BrowserWindow): boolean {
      if (!home || leaving) return false;
      const path = (() => { try { return windowPath(new URL(href, home.origin).href, home.origin); } catch { return null; } })();
      if (!path) return false;
      // Asked for before the main window was ever shown, as from the Dock after a login: the last run's come back first.
      this.restore();
      const beside = from && !from.isDestroyed() ? from : options.main();
      const primary = screen.getPrimaryDisplay().workArea;
      create(randomUUID().slice(0, 8), path, beside && !beside.isDestroyed() ? cascadedBounds(beside.getNormalBounds(), areas(), primary) : initialWindowBounds(null, areas(), primary), true);
      save();
      return true;
    },
    /** The Home the app just connected to, its session already signed in. Windows of
     * another one close, and the rest load again for a new address or sign-in,
     * which `settle` had them save for. */
    connected(next: WindowHome) {
      const before = home;
      home = next;
      if (!before || (before.origin === next.origin && before.token === next.token)) return;
      if (before.id !== next.id) {
        restored = false;
        for (const { window } of alive()) window.destroy();
        return;
      }
      for (const { window, path } of alive()) void load(window, next.origin + path);
    },
    /** The windows the last run left, behind the main one. Once for each Home. */
    restore() {
      if (!home || leaving || restored) return;
      restored = true;
      let raw: unknown;
      try { raw = JSON.parse(fs.readFileSync(options.file, 'utf8')); } catch { return; /* none yet */ }
      const saved = savedWindows(raw, home.id);
      const primary = screen.getPrimaryDisplay().workArea;
      for (const { id, path, bounds } of saved) if (!open.has(id)) create(id, path, initialWindowBounds(bounds, areas(), primary), false);
      const main = options.main();
      if (saved.length && main && !main.isDestroyed() && main.isVisible()) main.moveTop();
    },
    /** Every window saves, and the person answers for any that couldn't. True means all of them may go. */
    async settle(intent: 'quit' | 'continue'): Promise<boolean> {
      const holds = await Promise.all(alive().map(async entry => ({ window: entry.window, hold: await ask(entry) })));
      for (const { window, hold } of holds) if (hold && !window.isDestroyed() && !await answer(window, hold, intent)) return false;
      return true;
    },
    /** The pages carry on after a quit or update that didn't happen. */
    resume() { for (const { window } of alive()) window.webContents.send('desktop:resume'); },
    /** The app is leaving. The windows go, and what was open is what comes back. */
    leave() {
      save();
      leaving = true;
      for (const { window } of alive()) window.destroy();
    },
    /** A page that says when it's safe to close is up. */
    saves(pageId: number) { for (const entry of alive()) if (entry.window.webContents.id === pageId) entry.saves = true; },
    /** The window a page belongs to. */
    of(pageId: number): { id: string; window: BrowserWindow } | undefined {
      return alive().find(({ window }) => window.webContents.id === pageId);
    },
    windows(): BrowserWindow[] { return alive().map(({ window }) => window); },
  };
}
export type RiWindows = ReturnType<typeof createRiWindows>;
