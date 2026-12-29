/**
 * The person's own browser in the desktop app: real pages in the window, on
 * this computer (docs/shared-home-browser.md, "Pages in the desktop app").
 *
 * Ri's page draws the tabs and the address and says where the page goes. This
 * owns the pages. They run in a session of their own, sandboxed, with no Ri
 * bridge and no way to reach Ri's page or its sign-in.
 *
 * Each of their profiles has one of these to itself (browser-panes.ts).
 *
 * Agents' browsers aren't here. Those run on the Home and are watched as a
 * picture, since they have to go on when this computer sleeps.
 */
import { app, clipboard, desktopCapturer, dialog, Menu, session, shell, systemPreferences, View, WebContentsView, type BrowserWindow, type BrowserWindowConstructorOptions, type Input, type NavigationEntry, type Session, type WebContents } from 'electron';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { browserAddress, searchAddress } from '../src/lib/browser/address';
import { INCOGNITO } from '../src/lib/browser/agent-profile';
import { describeItem, FIND_ITEMS } from '../src/lib/browser/page-items';
import { NO_PASSKEYS, WITHOUT_PASSKEYS } from '../src/lib/browser/passkeys';
import type { BrowserViewCommand, BrowserViewDownload } from '../src/lib/browser/viewer-contract';
import { desktopBrowserActionSchema, type DesktopBrowserAsk, type DesktopBrowserEvent, type DesktopBrowserState } from '../src/lib/client/desktop-browser';
import { appLink, pageFailure } from './browser-failure';
import { freeName, markFromWeb } from './browser-files';
import { browserKey, type BrowserKey } from './browser-keys';
import { pageMenu } from './browser-menu';

const MAX_TABS = 100;
/** Kept per tab, so Back still works after a restart. */
const MAX_ENTRIES = 25;
const MAX_PAGE_STATE = 64 * 1024;
const MAX_ICON_BYTES = 64 * 1024;
const MAX_DOWNLOADS = 30;
/** A page that takes longer than this to say whether it holds something isn't asked again. */
const ASKED_MS = 1_000;
/**
 * Whether a page has something unsaved, asked the way a browser asks as it
 * closes one, without closing it. Like Chrome, only a page they've used counts.
 */
const HOLDS_CHANGES = `(() => {
  if (!navigator.userActivation?.hasBeenActive) return false;
  const event = document.createEvent('BeforeUnloadEvent');
  event.initEvent('beforeunload', false, true);
  dispatchEvent(event);
  return event.defaultPrevented || !!event.returnValue;
})()`;
/** How long a click lets a page open something, as in Chrome. */
const CLICKED_MS = 5_000;
const ZOOMS = [0.5, 0.67, 0.75, 0.9, 1, 1.1, 1.25, 1.5, 2];

interface Saved { url: string; title: string; icon: string | null; entries: NavigationEntry[]; index: number }

interface Tab {
  id: string;
  /** Made when the tab is first shown, so forty restored tabs cost nothing. A new tab has none. */
  view: WebContentsView | null;
  url: string;
  title: string;
  icon: string | null;
  /** From last time, until the page is made. */
  saved: Saved | null;
  opener: Tab | null;
  loading: boolean;
  /** It has been somewhere, unlike a tab a link opened only to download something. */
  reached: boolean;
  page: DesktopBrowserState['page'];
  failure: DesktopBrowserState['failure'];
  /** Taken as it closes, for Reopen. Afterwards there's no page left to ask. */
  last: Saved | null;
  clickedAt: number;
  /** They cleared where they've been while on this page, so a new name for it isn't a visit. */
  cleared: boolean;
  /** What this page was told it can't have. Forgotten when it goes, unlike a yes. */
  refused: Set<string>;
  /** This page asked for a passkey. */
  passkey: boolean;
  fullscreen: boolean;
}

type Answer = { allow: boolean; username?: string; password?: string };

export interface BrowserPaneOptions {
  /** One they made, or Incognito, which leaves nothing on the disk. Null is their own. */
  profile: string | null;
  window: () => BrowserWindow | undefined;
  /** Where this computer keeps the tabs and what each site was allowed, one file per Home. */
  directory: string;
  downloads: () => string;
  tell: (event: DesktopBrowserEvent) => void;
  /** The person pressed ⌘F in a page. */
  find: () => void;
  /** Another page is in front, or none. A search of the last one is over. */
  moved: () => void;
  /** A page was reached, or named itself. `from` is the one it left, when it went somewhere. */
  visited: (url: string, title: string, from: string | null) => void;
  /** Where they've been is about to be cleared, so what the Home hasn't heard yet goes first. */
  forget: () => Promise<void>;
  /** A page came back to Ri, as a site does after letting Ri use an account there. */
  returned: (url: string) => void;
}

export type BrowserPane = ReturnType<typeof createBrowserPane>;

export function createBrowserPane(options: BrowserPaneOptions) {
  let home: string | null = null;
  let ses: Session | null = null;
  let tabs: Tab[] = [];
  let active: Tab | null = null;
  let closed: Saved[] = [];
  /** What each site was given: `camera`, `microphone`, `clipboard`. */
  let allowed: Record<string, string[]> = {};
  let downloads: Array<{ shown: BrowserViewDownload; file: string; stop: () => void }> = [];
  let asks: Array<{ ask: DesktopBrowserAsk; tab: Tab; answer: (answer: Answer) => void }> = [];
  let muted = false;
  /** Ri's page is recording, so it needs to know where the pointer is. */
  let followPointer = false;
  let pointedAt = 0;
  /** The one Browser view on screen, and where its page goes. */
  let place: { view: string; rect: { x: number; y: number; width: number; height: number }; covered: boolean; engaged: boolean } | null = null;
  let holder: View | null = null;
  /** A link from another app opened, and the Browser hasn't come up for it yet. */
  let arrived = false;
  /** Once the page for it can be seen, the keyboard goes there. */
  let focusNext = false;
  /** No page is made yet, because this browser may not have its sign-ins (`holdPages`). */
  let held = false;
  let telling: ReturnType<typeof setTimeout> | null = null;
  let saving: ReturnType<typeof setTimeout> | null = null;

  const incognito = options.profile === INCOGNITO;
  const file = () => path.join(options.directory, `${home}.json`);
  /** A page that closed itself leaves a view without one. */
  const alive = (view: WebContentsView | null | undefined): WebContents | null => {
    const contents = view?.webContents as WebContents | undefined;
    return contents && !contents.isDestroyed() ? contents : null;
  };
  const contentsOf = (tab: Tab | null) => alive(tab?.view);
  const windowNow = () => { const window = options.window(); return window && !window.isDestroyed() ? window : null; };
  /** Nothing in it yet. One with a page and no address isn't new: a page can write another, or open a file it made. */
  const isNew = (tab: Tab) => !tab.view && !tab.saved;

  // ── What Ri's page shows ────────────────────────────────────────────────

  function state(): DesktopBrowserState {
    const contents = contentsOf(active);
    return {
      tabs: tabs.map(tab => ({ id: tab.id, url: tab.url, title: tab.title, icon: tab.icon, blank: isNew(tab) })),
      activeTabId: active?.id ?? null,
      canGoBack: contents?.navigationHistory.canGoBack() ?? false,
      canGoForward: contents?.navigationHistory.canGoForward() ?? false,
      loading: active ? active.loading || (held && !!active.saved) : false,
      page: active?.page ?? 'ready',
      failure: active?.failure ?? null,
      ask: asks.find(({ tab }) => tab === active)?.ask ?? null,
      passkey: active?.passkey ?? false,
      downloads: downloads.map(({ shown }) => ({ ...shown })),
      playing: tabs.some(tab => contentsOf(tab)?.isCurrentlyAudible()),
      muted,
      allowed: active ? allowed[originOf(active.url)] ?? [] : [],
      zoom: contents ? Math.round(contents.getZoomFactor() * 100) / 100 : 1,
    };
  }

  function changed(): void {
    telling ??= setTimeout(() => { telling = null; if (home) options.tell({ type: 'state', state: state() }); }, 16);
    saving ??= setTimeout(save, 1_000);
  }

  function remember(tab: Tab): Saved | null {
    if (!tab.view) return tab.saved ?? (tab.url ? { url: tab.url, title: tab.title, icon: tab.icon, entries: [], index: 0 } : null);
    const contents = contentsOf(tab);
    if (!contents || !tab.url) return null;
    const all = contents.navigationHistory.getAllEntries();
    const at = contents.navigationHistory.getActiveIndex();
    const from = Math.max(0, Math.min(at - MAX_ENTRIES + 5, all.length - MAX_ENTRIES));
    const entries = all.slice(from, from + MAX_ENTRIES).map(entry => (entry.pageState && entry.pageState.length > MAX_PAGE_STATE ? { url: entry.url, title: entry.title } : entry));
    return { url: tab.url, title: tab.title, icon: tab.icon, entries, index: Math.max(0, at - from) };
  }

  function save(): void {
    if (saving) clearTimeout(saving);
    saving = null;
    if (!home || incognito) return;
    const kept = tabs.flatMap(tab => { const saved = remember(tab); return saved ? [{ tab, saved }] : []; });
    try {
      fs.mkdirSync(options.directory, { recursive: true, mode: 0o700 });
      fs.writeFileSync(`${file()}.tmp`, JSON.stringify({ version: 1, tabs: kept.map(({ saved }) => saved), active: kept.findIndex(({ tab }) => tab === active), allowed, muted }), { mode: 0o600 });
      fs.renameSync(`${file()}.tmp`, file());
    } catch (error) { console.warn('[desktop] Could not save the open tabs:', error instanceof Error ? error.message : error); }
  }

  function restore(): void {
    if (!incognito) try {
      const saved = JSON.parse(fs.readFileSync(file(), 'utf8')) as { tabs?: Saved[]; active?: number; allowed?: typeof allowed; muted?: boolean };
      allowed = saved.allowed && typeof saved.allowed === 'object' ? saved.allowed : {};
      muted = saved.muted === true;
      tabs = (Array.isArray(saved.tabs) ? saved.tabs : []).slice(0, MAX_TABS).filter(tab => webPage(tab?.url) ?? localPage(tab?.url)).map(tab => ({ ...blank(), url: tab.url, title: String(tab.title ?? ''), icon: tab.icon ?? null, saved: tab }));
      active = tabs[saved.active ?? 0] ?? null;
    } catch { /* the first time */ }
    if (!tabs.length) tabs = [blank()];
    active ??= tabs.at(-1)!;
  }

  // ── Tabs ────────────────────────────────────────────────────────────────

  function blank(opener: Tab | null = null): Tab {
    return { id: randomUUID(), view: null, url: '', title: '', icon: null, saved: null, opener, loading: false, reached: false, page: 'ready', failure: null, last: null, clickedAt: 0, cleared: false, refused: new Set(), passkey: false, fullscreen: false };
  }

  function add(tab: Tab, front: boolean): Tab {
    const after = tab.opener ? tabs.indexOf(tab.opener) + 1 : tabs.length;
    // Links opened from one page line up after it, in the order they were opened.
    let at = after;
    while (tab.opener && tabs[at]?.opener === tab.opener) at++;
    tabs.splice(at, 0, tab);
    if (front) show(tab); else changed();
    return tab;
  }

  function show(tab: Tab, focus = true): void {
    if (active !== tab) options.moved();
    active = tab;
    wake(tab);
    layout();
    if (focus) focusPage();
    changed();
  }

  /** Make a tab's page, when it has one to show. */
  function wake(tab: Tab): WebContents | null {
    if (held || tab.view || !tab.saved) return contentsOf(tab);
    const { saved } = tab;
    tab.saved = null;
    const contents = attach(tab, new WebContentsView({ webPreferences: preferences() }));
    if (saved.entries.length) void contents.navigationHistory.restore({ entries: saved.entries, index: Math.min(saved.index, saved.entries.length - 1) }).catch(() => {});
    else load(tab, saved.url);
    return contents;
  }

  function preferences() {
    return { session: ses!, nodeIntegration: false, contextIsolation: true, sandbox: true, webviewTag: false, plugins: true, autoplayPolicy: 'document-user-activation-required' as const };
  }

  function load(tab: Tab, url: string, how?: Electron.LoadURLOptions): void {
    if (held) {
      Object.assign(tab, { url, title: '', icon: null, saved: { url, title: '', icon: null, entries: [], index: 0 } });
      return changed();
    }
    const contents = contentsOf(tab) ?? attach(tab, new WebContentsView({ webPreferences: preferences() }));
    tab.url = url;
    tab.failure = null;
    // did-fail-load says why it didn't.
    void contents.loadURL(url, how).catch(() => {});
  }

  function remove(tab: Tab, forgotten = false): void {
    const at = tabs.indexOf(tab);
    if (at < 0) return;
    const saved = forgotten ? null : tab.last ?? remember(tab);
    if (saved) closed = [saved, ...closed].slice(0, 10);
    tabs.splice(at, 1);
    for (const other of tabs) if (other.opener === tab) other.opener = null;
    for (const waiting of asks.filter(ask => ask.tab === tab)) settle(waiting.ask.id, { allow: false });
    const { view } = tab;
    tab.view = null;
    if (view) {
      if (holder) holder.removeChildView(view);
      alive(view)?.close();
    }
    if (active === tab) {
      active = null;
      if (!tabs.length) { tabs.push(blank()); if (incognito) forgetEverything(); }
      show(tab.opener && tabs.includes(tab.opener) ? tab.opener : tabs[Math.min(at, tabs.length - 1)]);
    } else changed();
  }

  /** The last tab closed, which is how someone says they're done in Incognito. The next page starts from nothing. */
  function forgetEverything(): void {
    closed = []; allowed = {};
    downloads = downloads.filter(({ shown }) => shown.state === 'running');
    hold(Promise.all([ses!.clearStorageData(), ses!.clearCache(), ses!.clearAuthCache()]).then(() => {}));
  }

  /** Make no page until this is over. */
  function hold(until: Promise<void>): void {
    const holding = home;
    if (!holding || held || tabs.some(({ view }) => view)) return;
    held = true;
    void until.catch(() => {}).then(() => {
      if (home !== holding) return;
      held = false;
      if (active && (place || arrived)) wake(active);
      layout();
      changed();
    });
  }

  /** Ask the page first, since it may hold something unsaved (`will-prevent-unload`). */
  function close(tab: Tab): void {
    const contents = contentsOf(tab);
    tab.last = remember(tab);
    if (contents && tab.page === 'ready') contents.close({ waitForBeforeUnload: true });
    else remove(tab);
  }

  function open(address: string, front = true, opener: Tab | null = null): Tab | null {
    if (tabs.length >= MAX_TABS) return null;
    const tab = add(blank(opener), false);
    load(tab, address);
    if (front) show(tab);
    return tab;
  }

  // ── One page ────────────────────────────────────────────────────────────

  function attach(tab: Tab, view: WebContentsView): WebContents {
    const { webContents: contents } = view;
    tab.view = view;
    view.setBackgroundColor('#ffffff');
    view.setVisible(false);
    if (place) ensureHolder();
    holder?.addChildView(view);
    contents.setAudioMuted(muted);
    let last: string | null = null;
    const here = (event: 'url' | 'title') => {
      const url = contents.getURL();
      const from = event === 'url' ? last : null;
      if (event === 'url') { last = webPage(url); tab.reached = true; tab.cleared = false; }
      if (event === 'url') tab.url = webPage(url) ?? localPage(url) ?? (tab.failure ? tab.url : '');
      const title = contents.getTitle();
      // Chromium gives an untitled page its address as a title.
      tab.title = title && !url.endsWith(title) ? title : '';
      if (webPage(url) && !tab.failure && !tab.cleared) options.visited(url, tab.title, from);
      changed();
    };
    contents.on('did-start-loading', () => { tab.loading = true; changed(); });
    contents.on('did-stop-loading', () => { tab.loading = false; changed(); layout(); });
    contents.on('did-start-navigation', ({ isMainFrame, isSameDocument }) => {
      if (!isMainFrame || isSameDocument) return;
      tab.failure = null;
      tab.page = 'ready';
      tab.refused.clear();
      tab.passkey = false;
      for (const waiting of asks.filter(ask => ask.tab === tab)) settle(waiting.ask.id, { allow: false });
      changed();
      layout();
    });
    contents.on('did-navigate', () => { tab.icon = null; here('url'); layout(); });
    contents.on('did-navigate-in-page', (_event, _url, mainFrame) => { if (mainFrame) here('url'); });
    contents.on('page-title-updated', () => here('title'));
    contents.on('page-favicon-updated', (_event, icons) => { void icon(tab, icons); });
    contents.on('did-fail-load', (_event, code, _description, url, mainFrame) => {
      // -3: it was stopped, or became a download.
      if (!mainFrame || code === -3) return;
      tab.failure = pageFailure(code, url);
      tab.title = '';
      tab.icon = null;
      tab.url = webPage(url) ?? localPage(url) ?? tab.url;
      changed();
      layout();
    });
    // Windows asks for one by itself.
    if (process.platform !== 'win32') contents.on('frame-created', (_event, { frame }) => { frame?.on('dom-ready', () => { void frame.executeJavaScript(WITHOUT_PASSKEYS).catch(() => {}); }); });
    contents.on('console-message', ({ message }) => { if (message === NO_PASSKEYS) { tab.passkey = true; changed(); } });
    contents.on('unresponsive', () => { tab.page = 'busy'; changed(); });
    contents.on('responsive', () => { tab.page = 'ready'; changed(); });
    contents.on('render-process-gone', (_event, { reason }) => { if (reason !== 'clean-exit') { tab.page = 'crashed'; tab.loading = false; changed(); layout(); } });
    contents.on('audio-state-changed', changed);
    contents.on('input-event', (_event, { type }) => { if (['mouseDown', 'mouseUp', 'rawKeyDown', 'keyDown', 'touchEnd', 'gestureTap'].includes(type)) tab.clickedAt = Date.now(); });
    contents.on('before-mouse-event', (_event, { type, x, y }) => {
      if (!followPointer || tab !== active || (type !== 'mouseDown' && type !== 'mouseMove')) return;
      const click = type === 'mouseDown';
      if (!click && Date.now() - pointedAt < 30) return;
      pointedAt = Date.now();
      options.tell({ type: 'pointer', x, y, click });
    });
    contents.on('before-input-event', (event, input) => press(event, input, true));
    contents.on('context-menu', (_event, params) => {
      const window = windowNow();
      if (!window) return;
      Menu.buildFromTemplate(pageMenu(params, {
        canGoBack: contents.navigationHistory.canGoBack(), canGoForward: contents.navigationHistory.canGoForward(), platform: process.platform,
        back: () => contents.navigationHistory.goBack(), forward: () => contents.navigationHistory.goForward(), reload: () => contents.reload(),
        open: url => { open(url, false, tab); }, search: text => { open(searchAddress(text), true, tab); },
        copy: text => clipboard.writeText(text), save: url => contents.downloadURL(url), copyImage: () => contents.copyImageAt(params.x, params.y),
        replace: word => contents.replaceMisspelling(word), learn: word => { contents.session.addWordToSpellCheckerDictionary(word); },
        look: () => contents.showDefinitionForSelection(), print: () => contents.print(), inspect: () => contents.inspectElement(params.x, params.y),
      })).popup({ window });
    });
    contents.on('will-prevent-unload', event => {
      const window = windowNow();
      const leave = window && dialog.showMessageBoxSync(window, { type: 'question', message: 'Leave this page?', detail: 'It has changes that may not be saved.', buttons: ['Leave', 'Stay'], defaultId: 1, cancelId: 1 }) === 0;
      if (leave) event.preventDefault();
    });
    contents.on('login', (event, _details, { realm, host }, callback) => {
      event.preventDefault();
      ask(tab, { kind: 'password', site: host, realm }, ({ allow, username, password }) => { if (allow) callback(username ?? '', password ?? ''); else callback(); });
    });
    contents.on('enter-html-full-screen', () => { tab.fullscreen = true; layout(); });
    contents.on('leave-html-full-screen', () => { tab.fullscreen = false; layout(); });
    // A page saved on this computer can link to the one beside it. Nothing on the web can.
    const refused = (url: string) => blocked(url) && !(localPage(url) && localPage(contents.getURL()));
    contents.on('will-navigate', event => { if (refused(event.url)) event.preventDefault(); if (toRi(event.url)) options.returned(event.url); });
    contents.on('will-redirect', event => { if (refused(event.url)) event.preventDefault(); if (toRi(event.url)) options.returned(event.url); });
    contents.on('destroyed', () => remove(tab));
    contents.setWindowOpenHandler(({ url, disposition, referrer, postBody }) => {
      const clicked = Date.now() - tab.clickedAt < CLICKED_MS;
      // Chrome's popup blocker isn't in Electron. A page opens one thing for each click.
      if (!clicked || tabs.length >= MAX_TABS) return { action: 'deny' };
      tab.clickedAt = 0;
      if (appLink(url)) { openApp(tab, url); return { action: 'deny' }; }
      if (refused(url)) return { action: 'deny' };
      return {
        action: 'allow',
        outlivesOpener: true,
        // Made from what Chromium hands over, so a sign-in window can still answer the page that opened it.
        createWindow: (made: BrowserWindowConstructorOptions) => {
          const child = add(blank(tab), false);
          // A ⌘-click or the middle button hands over nothing, only where to go.
          if (!('webContents' in made) || !made.webContents) load(child, url, { httpReferrer: referrer, ...(postBody ? { postData: postBody.data as Electron.UploadRawData[], extraHeaders: `Content-Type: ${postBody.contentType}${postBody.boundary ? `; boundary=${postBody.boundary}` : ''}` } : {}) });
          else attach(child, new WebContentsView({ ...made, webPreferences: { ...made.webPreferences, ...preferences() } } as Electron.WebContentsViewConstructorOptions));
          if (disposition !== 'background-tab') show(child);
          return contentsOf(child)!;
        },
      };
    });
    return contents;
  }

  async function icon(tab: Tab, icons: string[]): Promise<void> {
    const url = icons.find(icon => /^(https?|data):/i.test(icon));
    if (!url || !ses) return;
    try {
      const response = await ses.fetch(url, { signal: AbortSignal.timeout(10_000) });
      const type = response.headers.get('content-type')?.split(';')[0] ?? '';
      const data = Buffer.from(await response.arrayBuffer());
      if (!response.ok || !type.startsWith('image/') || data.length > MAX_ICON_BYTES) return;
      tab.icon = `data:${type};base64,${data.toString('base64')}`;
      changed();
    } catch { /* it keeps the plain one */ }
  }

  // ── What a page asks for ────────────────────────────────────────────────

  function ask(tab: Tab, what: DesktopBrowserAsk extends infer A ? A extends DesktopBrowserAsk ? Omit<A, 'id'> : never : never, answer: (answer: Answer) => void): void {
    asks.push({ ask: { ...what, id: randomUUID() } as DesktopBrowserAsk, tab, answer });
    changed();
  }

  function settle(id: string, answer: Answer): void {
    const waiting = asks.find(({ ask }) => ask.id === id);
    asks = asks.filter(ask => ask !== waiting);
    waiting?.answer(answer);
    changed();
  }

  function openApp(tab: Tab, url: string, from = tab.url): void {
    if (toRi(url)) return options.returned(url);
    const scheme = appLink(url);
    if (!scheme) return;
    ask(tab, { kind: 'app', site: hostOf(from), app: app.getApplicationNameForProtocol(url).replace(/\.(app|exe)$/i, '') || scheme }, ({ allow }) => { if (allow) void shell.openExternal(url).catch(() => {}); });
  }

  const tabOf = (contents: WebContents | null) => tabs.find(tab => contents && contentsOf(tab) === contents);

  function configure(browsing: Session): void {
    // Sites that turn away an app's own browser turn away Electron by name.
    browsing.setUserAgent(browsing.getUserAgent().split(' ').filter(part => !/^(Electron|Ri|ri-app)\//i.test(part) && !part.startsWith(`${app.getName().split(' ')[0]}/`)).join(' '));
    // What needs no asking. Alerts from sites stay off, since Ri has its own.
    const free = new Set(['fullscreen', 'automatic-fullscreen', 'pointerLock', 'keyboardLock', 'clipboard-sanitized-write', 'storage-access', 'top-level-storage-access', 'persistent-storage', 'screen-wake-lock', 'mediaKeySystem', 'background-sync', 'speaker-selection', 'sensors']);
    const asked = (permission: string, media: readonly string[] = []) => (permission === 'media' ? media.map(kind => (kind === 'video' ? 'camera' : 'microphone')) : permission === 'clipboard-read' ? ['clipboard'] : []);
    browsing.setPermissionCheckHandler((_contents, permission, origin, details) => {
      if (free.has(permission)) return true;
      const wants = asked(permission, details.mediaType && details.mediaType !== 'unknown' ? [details.mediaType] : ['audio', 'video']);
      return wants.length > 0 && wants.every(want => allowed[originOf(origin)]?.includes(want));
    });
    browsing.setPermissionRequestHandler((contents, permission, callback, details) => {
      if (free.has(permission)) return callback(true);
      const tab = tabOf(contents);
      if (!tab) return callback(false);
      if (permission === 'openExternal') { callback(false); openApp(tab, (details as Electron.OpenExternalPermissionRequest).externalURL ?? '', details.requestingUrl); return; }
      if (permission === 'display-capture') return callback(true);
      const wants = asked(permission, (details as Electron.MediaAccessPermissionRequest).mediaTypes);
      if (!wants.length) return callback(false);
      const origin = originOf(details.requestingUrl);
      const decide = async (allow: boolean) => {
        // This computer has its own say over the camera and microphone, once for all of Ri.
        if (allow && process.platform === 'darwin') for (const want of wants) if (want !== 'clipboard' && !await systemPreferences.askForMediaAccess(want as 'camera' | 'microphone')) allow = false;
        callback(allow);
      };
      if (wants.every(want => allowed[origin]?.includes(want))) return void decide(true);
      if (wants.some(want => tab.refused.has(want))) return callback(false);
      ask(tab, { kind: 'permission', site: hostOf(origin), wants: wants.length > 1 ? 'camera and microphone' : wants[0] as 'camera' }, ({ allow }) => {
        if (allow) allowed[origin] = [...new Set([...allowed[origin] ?? [], ...wants])];
        else for (const want of wants) tab.refused.add(want);
        void decide(allow);
      });
    });
    browsing.setDisplayMediaRequestHandler((_request, callback) => { void pickScreen().then(video => callback(video ? { video } : {}), () => callback({})); }, { useSystemPicker: true });
    browsing.on('will-download', (_event, item, contents) => {
      const from = tabOf(contents);
      const taken = (candidate: string) => fs.existsSync(candidate) || downloads.some(({ file, shown }) => shown.state === 'running' && file === candidate);
      const file = freeName(options.downloads(), item.getFilename(), taken);
      item.setSavePath(file);
      const download: BrowserViewDownload = { id: randomUUID(), name: path.basename(file), site: hostOf(from?.url || item.getURL()), state: 'running', received: 0, total: item.getTotalBytes(), fileName: null, mimeType: item.getMimeType() || null, mine: true };
      downloads = [{ shown: download, file, stop: () => item.cancel() }, ...downloads].slice(0, MAX_DOWNLOADS);
      item.on('updated', () => { download.received = item.getReceivedBytes(); download.total = item.getTotalBytes(); changed(); });
      item.once('done', (_done, how) => {
        const finish = () => { download.received = item.getReceivedBytes(); download.total ||= download.received; download.state = how === 'completed' ? 'done' : how === 'cancelled' ? 'canceled' : 'failed'; changed(); };
        // Marked before it can be opened from the list.
        if (how === 'completed') void markFromWeb(file).finally(finish); else finish();
      });
      changed();
      // A link that opened a tab only to download something leaves it empty.
      const empty = () => !!from?.opener && !from.reached && !from.clickedAt;
      if (empty()) setTimeout(() => { if (empty()) remove(from!, true); }, 0);
    });
  }

  /** Which window or screen to share, where the system has no picker of its own. */
  async function pickScreen(): Promise<Electron.DesktopCapturerSource | null> {
    const window = windowNow();
    const sources = await desktopCapturer.getSources({ types: ['screen', 'window'], thumbnailSize: { width: 0, height: 0 } });
    if (!window || !sources.length) return null;
    return new Promise(resolve => {
      let picked: Electron.DesktopCapturerSource | null = null;
      Menu.buildFromTemplate([{ label: 'Share with this page', enabled: false }, ...sources.map(source => ({ label: source.name, click: () => { picked = source; } }))])
        .popup({ window, callback: () => setTimeout(() => resolve(picked), 0) });
    });
  }

  // ── Where the page is, and the keyboard ─────────────────────────────────

  const showing = () => !!place && !place.covered && !!active?.view && !active.failure && active.page !== 'crashed';

  function ensureHolder(): void {
    const window = windowNow();
    if (holder || !window || window.isDestroyed()) return;
    holder = new View();
    holder.setVisible(false);
    // Under Ri's own native views, such as Find and the settings page.
    window.contentView.addChildView(holder, 0);
    for (const tab of tabs) if (tab.view) holder.addChildView(tab.view);
    window.on('resize', layout);
    window.webContents.on('before-input-event', (event, input) => { if (place?.engaged) press(event, input, false); });
    // Once the new page is there. Until then the old one is still up, and can still say where this goes.
    const gone = () => { place = null; layout(); };
    window.webContents.on('did-navigate', gone);
    // Nothing came instead of it: the Home is away. -3 is a load that was stopped, which leaves the page there.
    window.webContents.on('did-fail-load', (_event, code, _description, _url, mainFrame) => { if (mainFrame && code !== -3) gone(); });
  }

  function layout(): void {
    const window = windowNow();
    if (!window || window.isDestroyed()) return;
    if (place) ensureHolder();
    if (!holder) return;
    const visible = showing();
    if (visible) {
      const content = window.getContentBounds();
      const zoom = window.webContents.getZoomFactor();
      const { x, y, width, height } = place!.rect;
      const left = Math.round(x * zoom);
      const top = Math.round(y * zoom);
      const bounds = active!.fullscreen ? { x: 0, y: 0, width: content.width, height: content.height }
        : { x: left, y: top, width: Math.max(0, Math.round((x + width) * zoom) - left), height: Math.max(0, Math.round((y + height) * zoom) - top) };
      holder.setBounds(bounds);
      for (const tab of tabs) if (tab === active) tab.view?.setBounds({ x: 0, y: 0, width: bounds.width, height: bounds.height });
    }
    for (const tab of tabs) tab.view?.setVisible(visible && tab === active);
    holder.setVisible(visible);
    if (visible && focusNext) { focusNext = false; focusPage(); }
  }

  function focusPage(): void {
    if (showing() && windowNow()?.isFocused()) contentsOf(active)?.focus();
  }

  function press(event: { preventDefault: () => void }, input: Input, inPage: boolean): void {
    const key = browserKey(input, process.platform);
    if (!key || (key === 'ri' && !inPage)) return;
    event.preventDefault();
    act(key, input);
  }

  function act(key: BrowserKey, input?: Input): void {
    const window = windowNow();
    const contents = contentsOf(active);
    const at = active ? tabs.indexOf(active) : 0;
    const zoom = (step: number) => {
      if (!contents) return;
      const now = ZOOMS.reduce((best, zoom, index) => (Math.abs(zoom - contents.getZoomFactor()) < Math.abs(ZOOMS[best] - contents.getZoomFactor()) ? index : best), 0);
      contents.setZoomFactor(step ? ZOOMS[Math.min(ZOOMS.length - 1, Math.max(0, now + step))] : 1);
      changed();
    };
    if (typeof key === 'object') { const tab = key.tab === 9 ? tabs.at(-1) : tabs[key.tab - 1]; if (tab) show(tab); return; }
    switch (key) {
      case 'address': window?.webContents.focus(); options.tell({ type: 'address' }); return;
      case 'new-tab': add(blank(), true); window?.webContents.focus(); options.tell({ type: 'address' }); return;
      case 'close-tab': if (active) close(active); return;
      case 'reopen-tab': { const saved = closed.shift(); if (saved) add({ ...blank(), url: saved.url, title: saved.title, icon: saved.icon, saved }, true); return; }
      case 'next-tab': show(tabs[(at + 1) % tabs.length]); return;
      case 'previous-tab': show(tabs[(at + tabs.length - 1) % tabs.length]); return;
      case 'back': contents?.navigationHistory.goBack(); return;
      case 'forward': contents?.navigationHistory.goForward(); return;
      case 'reload': reload(); return;
      case 'find': options.find(); return;
      case 'print': contents?.print(); return;
      case 'zoom-in': zoom(1); return;
      case 'zoom-out': zoom(-1); return;
      case 'zoom-reset': zoom(0); return;
      case 'ri': {
        if (!window || !input) return;
        window.webContents.focus();
        const modifiers = (['shift', 'control', 'alt', 'meta'] as const).filter(name => input[name]);
        for (const type of ['keyDown', 'keyUp'] as const) window.webContents.sendInputEvent({ type, keyCode: input.key, modifiers });
      }
    }
  }

  function reload(): void {
    if (!active) return;
    const contents = contentsOf(active);
    if (!contents) return;
    active.failure = null;
    active.page = 'ready';
    contents.reload();
    changed();
    layout();
  }

  function run(command: BrowserViewCommand): boolean {
    const contents = contentsOf(active);
    switch (command.kind) {
      case 'go': { const url = browserAddress(command.address); if (active) load(active, url); layout(); focusPage(); return true; }
      case 'back': act('back'); focusPage(); return true;
      case 'forward': act('forward'); focusPage(); return true;
      case 'reload': reload(); focusPage(); return true;
      case 'stop': contents?.stop(); return true;
      case 'new-tab': return command.address ? !!open(browserAddress(command.address)) : tabs.length < MAX_TABS && !!add(blank(), true);
      case 'select-tab': { const tab = tabs.find(({ id }) => id === command.tabId); if (tab) show(tab); return !!tab; }
      case 'close-tab': { const tab = tabs.find(({ id }) => id === command.tabId); if (tab) close(tab); return !!tab; }
      case 'cancel-download': downloads.find(({ shown }) => shown.id === command.id)?.stop(); return true;
      case 'clear-history': case 'clear-downloads': downloads = downloads.filter(({ shown }) => shown.state === 'running'); changed(); return true;
      default: return false;
    }
  }

  const nameOf = (homeId: string) => folderOf(homeId) + (options.profile ? `-${options.profile}` : '');

  function bringUp(): void {
    arrived = focusNext = true;
    options.tell({ type: 'show' });
  }

  async function picture(width?: number): Promise<string | null> {
    const contents = contentsOf(active);
    if (!contents || !showing()) return null;
    const image = await Promise.race([contents.capturePage().catch(() => null), new Promise<null>(resolve => setTimeout(resolve, 400, null))]);
    if (!image || image.isEmpty()) return null;
    return `data:image/jpeg;base64,${(width && image.getSize().width > width ? image.resize({ width, quality: 'good' }) : image).toJPEG(88).toString('base64')}`;
  }

  /** Ask the page in front something. Null when it can't say, or takes too long to. */
  async function askPage(expression: string): Promise<unknown> {
    const contents = contentsOf(active);
    if (!contents || contents.isCrashed()) return null;
    return Promise.race([contents.executeJavaScript(expression).catch(() => null), new Promise<null>(resolve => setTimeout(resolve, 2 * ASKED_MS, null))]);
  }

  return {
    /** Whether connecting to this Home keeps the pages that are open. */
    keepsPages: (homeId: string) => !home || home === nameOf(homeId),
    /** Start on a Home's own set of tabs and sign-ins. The same Home again changes nothing. */
    connect(homeId: string): { id: string; session: Session } {
      const next = nameOf(homeId);
      if (next === home) return { id: home, session: ses! };
      // The new Home's page can be up already, and only says where this goes once.
      const here = place;
      this.close();
      place = here;
      home = next;
      ses = session.fromPartition(incognito ? `ri-browser-${home}` : partitionOf(home));
      const first = !ses.listenerCount('will-download');
      if (first) configure(ses);
      restore();
      changed();
      return { id: home, session: ses };
    },
    /** Until it has its sign-ins. A site would answer a page without them by starting a new one. */
    holdPages: hold,
    /** What Ri's page asked for, already known to come from Ri's page. */
    async handle(raw: unknown): Promise<unknown> {
      const action = desktopBrowserActionSchema.parse(raw);
      // Ri's page can be up before the connection is. What it says about its own layout holds, and `connect` tells it the rest.
      if (!home && action.type === 'open') return null;
      if (!home && action.type !== 'place' && action.type !== 'take-link') throw new Error('The browser opens once Ri is connected.');
      switch (action.type) {
        case 'open': if (active) wake(active); layout(); return state();
        case 'place':
          if (action.rect) place = { view: action.view, rect: action.rect, covered: action.covered, engaged: action.engaged };
          else if (place?.view === action.view) place = null;
          if (place && active) wake(active);
          layout();
          return true;
        case 'run':
          if (action.command.kind === 'clear-history') { for (const tab of tabs) tab.cleared = true; await options.forget(); }
          try { return run(action.command); }
          catch (error) { return { error: error instanceof Error ? error.message : 'That didn\'t work.' }; }
        case 'take-link': { const took = arrived; arrived = false; return took; }
        case 'picture': return picture(action.width);
        case 'follow-pointer': followPointer = action.on; return true;
        case 'items': return askPage(FIND_ITEMS);
        case 'find': options.find(); return null;
        case 'describe': return askPage(describeItem(action.index));
        case 'focus': focusPage(); return true;
        case 'zoom': contentsOf(active)?.setZoomFactor(action.zoom); changed(); return true;
        case 'mute': muted = action.muted; for (const tab of tabs) contentsOf(tab)?.setAudioMuted(muted); changed(); return true;
        case 'forget-site': if (active) delete allowed[originOf(active.url)]; changed(); return true;
        case 'answer': settle(action.ask, action); focusPage(); return true;
        case 'download': {
          const download = downloads.find(({ shown }) => shown.id === action.id && shown.state === 'done');
          if (!download || !fs.existsSync(download.file)) return { error: 'It isn\'t in your downloads folder any more.' };
          if (action.show) { shell.showItemInFolder(download.file); return true; }
          const error = await shell.openPath(download.file);
          return error ? { error: 'Nothing on this computer opens it.' } : true;
        }
      }
    },
    /** Open what another app asked for in a new tab, or in the empty one in front. False until there's a Home. */
    openLink(url: string): boolean {
      if (!home || !(webPage(url) ?? localPage(url))) return false;
      const empty = active && isNew(active) ? active : null;
      const tab = empty ?? add(blank(), false);
      load(tab, url);
      show(tab);
      bringUp();
      return true;
    },
    /** Pages holding something that isn't saved, asked before Ri quits. */
    async unsaved(): Promise<Array<{ id: string; title: string }>> {
      const asked = await Promise.all(tabs.map(async tab => {
        const contents = contentsOf(tab);
        if (!contents || tab.page !== 'ready') return [];
        const late = new Promise<false>(resolve => setTimeout(resolve, ASKED_MS, false));
        const answers = contents.mainFrame.framesInSubtree.map(frame => Promise.race([frame.executeJavaScript(HOLDS_CHANGES).catch(() => false), late]));
        return (await Promise.all(answers)).includes(true) ? [{ id: tab.id, title: tab.title || hostOf(tab.url) }] : [];
      }));
      return asked.flat();
    },
    has: (id: string) => tabs.some(tab => tab.id === id),
    /** Take them to one of their tabs, wherever they are in Ri. */
    bringUp(id: string): void {
      const tab = tabs.find(tab => tab.id === id);
      if (!tab) return;
      show(tab);
      bringUp();
    },
    /** Where every page that's open is. */
    open: () => tabs.flatMap(tab => (contentsOf(tab) && webPage(tab.url) ? [tab.url] : [])),
    /** The Browser hasn't come up for a link yet. */
    linkWaits: () => arrived,
    /** The page in front, while someone can see it. */
    front: () => (showing() ? active?.url || null : null),
    /** The page Find and the menus act on, while the person is in the browser. */
    page: () => (showing() && (place!.engaged || contentsOf(active)?.isFocused()) ? contentsOf(active) : null),
    /** Where that page is in the window, for the find bar. */
    bounds: () => (holder && showing() ? holder.getBounds() : null),
    /** The keyboard is in the browser, in a page or in its bar. */
    engaged: () => !!place && (place.engaged || !!contentsOf(active)?.isFocused()),
    act: (key: BrowserKey) => act(key),
    /** What's still coming in, which quitting would stop. */
    downloading: () => downloads.filter(({ shown }) => shown.state === 'running').map(({ shown }) => shown.name),
    /** Before quitting, so half a file isn't left looking like a whole one. */
    stopDownloads(): void { for (const { shown, stop } of downloads) if (shown.state === 'running') stop(); },
    close(): void {
      if (!home) return;
      save();
      for (const waiting of asks) waiting.answer({ allow: false });
      asks = [];
      const open = tabs;
      tabs = []; active = null; closed = []; allowed = {}; downloads = [];
      if (telling) clearTimeout(telling);
      if (saving) clearTimeout(saving);
      telling = saving = null;
      for (const { view } of open) {
        if (!view) continue;
        holder?.removeChildView(view);
        alive(view)?.close();
      }
      home = null; ses = null; place = null; held = false;
      layout();
    },
  };
}

/** What this computer calls a Home, in the names of its files and sessions. */
export const folderOf = (homeId: string) => createHash('sha256').update(homeId).digest('hex').slice(0, 24);
export const partitionOf = (name: string) => `persist:ri-browser-${name}`;

function webPage(url: unknown): string | null {
  if (typeof url !== 'string') return null;
  try { const { protocol } = new URL(url); return protocol === 'http:' || protocol === 'https:' ? url : null; } catch { return null; }
}
/** A web page saved on this computer, which only the person or the system can open. */
function localPage(url: unknown): string | null {
  return typeof url === 'string' && /^file:\/\/\//i.test(url) ? url : null;
}
/** The one address of Ri's own. Ri checks it's an answer to something it asked for (oauth-client.ts). */
const toRi = (url: string) => /^ri:\/\//i.test(url);
/** Chromium keeps the web out of files and its own pages. This is so a redirect or a script can't try. */
const blocked = (url: string) => !/^(https?|about|blob|data|mailto):/i.test(url) && !appLink(url);
/** A file a page made, `blob:https://…`, belongs to that page's site. */
const hostOf = (url: string) => { try { const { host, origin } = new URL(url); return (host || new URL(origin).host).replace(/^www\./, ''); } catch { return ''; } };
const originOf = (url: string) => { try { return new URL(url).origin; } catch { return ''; } };
