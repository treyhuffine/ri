/**
 * Browsers that are open, and whose tabs are whose.
 *
 * Actions are separate calls, but within one Ri server (or one CLI process)
 * they share this registry. The person and their agents share one browser
 * (`browserOf` says which), and each has a session in it: its own tabs, with
 * the one it's on, its downloads and what has to survive between calls. One
 * session never sees another's tabs.
 *
 * The browser process itself is not owned here (see session.ts). We cache the
 * connection, track tabs, and transparently reconnect if it drops.
 */

import { randomUUID } from 'node:crypto';
import type { CDPSession, Dialog, FileChooser, Page, Request } from 'playwright-core';
import type { Attachment } from '@/db/types';
import { ActionError } from '@/lib/actions/types';
import { isBlankPage } from './address';
import { getDefaultProfile, getIdleCloseMs, listBrowserProfiles } from './config';
import type { AgentBrowser, OpenOptions } from './session';
import { browserClosed, openOrConnect, closeBrowser, isBrowserOpen, isRunningHidden, tabsByUse } from './session';
import { closeCaptureToPages } from './sound';
import type { Mark } from './read';
import type { SnapshotBaseline } from './snapshot';
import type { BrowserViewChooser } from './viewer-contract';
import { processState } from '@/lib/process-state';
import { agentIsRunning, endAgentTurns, personWasLast } from './control';
import { watchDownloads, type BrowserDownloads, type DownloadOwner, type DownloadWatch } from './downloads';
import { flushBrowserHistory, recordBrowserVisit } from './history';
import { browserOf } from './profiles';
import { pageMoved, settleSignIns, shareSignIns } from './sign-ins/home';
import { HIDDEN_PAGE, type HiddenPage } from './sign-ins/jar';
import { SIGNS_OUT } from './sign-ins/model';
import { latest, readTabs, tabFinder, writeTabs, type KeptTab, type KeptTabs } from './tab-owners';
import { sweepUploads } from './uploads';

export interface DialogRecord {
  type: string;
  message: string;
}

export interface TabInfo {
  index: number;
  url: string;
  title: string;
  active: boolean;
}

/** What the live view wants to know as it happens. */
export interface SessionView {
  /** A page opened a box, a tab opened or closed, or a page changed. */
  changed: () => void;
  /** The page the person clicked to open this tab, and whether they asked for it behind. */
  clickedFrom: (tabId: string) => { page: Page; behind: boolean } | null;
  /** A download got further. */
  downloading: () => void;
  /** Its tabs were put away, with the browser still open for others. */
  ended: () => void;
}

/** A browser that's open, for everyone with tabs in it. */
export interface OpenBrowser {
  /** The profile it runs on. A tab nobody is known to have opened is this one's. */
  profile: string;
  agent: AgentBrowser;
  /** Speaks to the browser rather than a page. */
  cdp: CDPSession;
  /** It has no window on the Home. */
  hidden: boolean;
  sessions: Map<string, BrowserSession>;
  /** Tabs that were put away, by whose they are, for when they're back. */
  away: Map<string, KeptTab[]>;
  /** Whose a tab is that Chromium brings back a moment after it started. */
  returning: ReturnType<typeof tabFinder> | null;
  owners: WeakMap<Page, BrowserSession>;
  /** Tabs that just opened, until it's known whose they are. */
  finding: Set<Promise<unknown>>;
  /** Tabs Ri has asked for, until the browser says which they are. */
  making: Set<Promise<string>>;
  /** Whose the ones Ri opened are, by DevTools id. Null for one that closed right away. */
  made: Map<string, Promise<BrowserSession | null>>;
  downloads: DownloadWatch | null;
  /** Tabs whose site has been asked for a page and hasn't answered. They can't answer Ri meanwhile either. */
  waiting: WeakSet<Page>;
  /** Where a tab was sent, until it gets there. */
  sentTo: WeakMap<Page, string>;
  /** Pages we have already wired download + dialog handlers onto. */
  attached: WeakSet<Page>;
  /** Where sites are visited unseen, to read or place a sign-in (`sign-ins/home.ts`). Never a tab. */
  hiddenPage?: HiddenPage;
  /** That page, in browsers where Playwright sees it. */
  untabbed: WeakSet<Page>;
  saveTimer?: ReturnType<typeof setTimeout>;
  saving: Promise<void>;
  /** It's closing and everyone's tabs are noted. What closes from here on comes back with it. */
  saved?: boolean;
}

/** One profile's tabs, and what has to survive between its calls. */
export interface BrowserSession {
  id: string;
  browser: OpenBrowser;
  /** The connection to it. */
  agent: AgentBrowser;
  /** Its tabs, in the order they opened. */
  tabs: Set<Page>;
  /** The tab reads and acts operate on. */
  activePage: Page;
  /** The tab each chat last saw. The person can look at another meanwhile, and its refs are still for this one. */
  agentPages: Map<string, Page>;
  /** The tab each tab was opened from, to go back to when it closes. */
  openers: WeakMap<Page, Page>;
  /** Idempotency: applied act keys mapped to their recorded result. */
  appliedKeys: Map<string, unknown>;
  /** The last screenshot read's set-of-marks, for mark-based acting. */
  marks: Map<string, Mark>;
  /** Everything downloaded from its tabs since it was opened. */
  downloads: BrowserDownloads;
  /** The ones an agent's step started, kept in Ri attachments, in order. */
  capturedDownloads: Attachment[];
  reportedDownloads: number;
  downloadsStarted: number;
  downloadsSettled: number;
  /** How the next dialog is handled while an act runs. Reset after each act. */
  dialogPolicy: 'accept' | 'dismiss';
  dialogPromptText?: string;
  /** A page's own box (an alert, a confirm) the person has open in the Browser view. */
  pendingDialog?: { id: string; dialog: Dialog };
  /** Files a page asked the person for. A phone can leave Ri while they're picked, and the page still waits. */
  chooser?: { page: Page; asked: FileChooser; shown: BrowserViewChooser };
  /** Where they let go of files that are still on their way, on a connection to that page of its own. */
  drop?: { batch: string; cdp: CDPSession; element: string; x: number; y: number };
  /** The live view showing these tabs, if one is open. */
  view?: SessionView;
  dialogs: DialogRecord[];
  dialogsSeen: number;
  /** Runs out when nobody has used it for a while. */
  idleTimer?: ReturnType<typeof setTimeout>;
  /** Nobody has used it since then, or since Ri started. */
  idle: boolean;
  /** Per tab, the last snapshot the agent saw, so an act can say what is new. */
  baselines: WeakMap<Page, SnapshotBaseline>;
}

interface Opening {
  work: Promise<BrowserSession>;
  /** The profile of the browser it opens in. */
  browser: string;
  /** It was closed before this got anywhere. */
  closed: boolean;
}

// One per process: agents drive the browser over MCP, and the app reads its tabs over tRPC.
const sessions = processState('browser.sessions', () => new Map<string, BrowserSession>());
const browsers = processState('browser.open', () => new Map<string, OpenBrowser>());
/** Sessions being opened, so a view and an agent never open the same one twice. */
const opening = processState('browser.opening', () => new Map<string, Opening>());
/** Connections being made, so two of them never start the same browser twice. */
const connecting = processState('browser.connecting', () => new Map<string, Promise<OpenBrowser>>());
/** Browsers being closed, so nothing starts one while it's stopped. */
const closing = processState('browser.closing', () => new Map<string, Promise<{ closed: boolean }>>());
/** Sessions being put away, in a browser that stays. */
const leaving = processState('browser.leaving', () => new Map<string, Promise<{ closed: boolean }>>());
const targetIds = processState('browser.target-ids', () => new WeakMap<Page, Promise<string>>());

/** An agent never closes its tabs, and a browser reopens the ones it had. Keep the latest. */
const REOPENED_TABS = 10;
/** A person misses one that's gone, and their main chat leaves some of its own among them. */
const THEIR_REOPENED_TABS = 30;
const mostTabs = (profile: string) => (profile === getDefaultProfile() ? THEIR_REOPENED_TABS : REOPENED_TABS);
/** A tab that comes back should show its page by the time it's read, and a slow site doesn't hold anything up. */
const COME_BACK_MS = 3_000;
const SAVE_DELAY_MS = 300;
/** A page that's stuck may never say it closed. */
const CLOSE_MS = 5_000;
/** Chromium opens last time's tabs together, but a busy computer takes a while over them. */
const RETURNING_MS = 10_000;

function sessionKey(opts: OpenOptions & { session?: string }): string {
  // Whose tabs. `session` is a legacy alias. Default profile is `agent`.
  return opts.profile ?? opts.session ?? 'agent';
}

const downloadsOf = (session: BrowserSession): DownloadOwner => ({
  downloads: session.downloads,
  mine: () => personWasLast(session.id),
  // One the person started is theirs. The next agent call has nothing to say about it.
  started: ({ mine }) => { if (!mine) session.downloadsStarted++; session.view?.downloading(); },
  ended: ({ mine, file }) => {
    if (!mine) { if (file) session.capturedDownloads.push(file); session.downloadsSettled++; }
    session.view?.downloading();
  },
  progress: () => session.view?.downloading(),
});

/**
 * Wire dialog handlers onto a page. Attached to every tab (current and future
 * via the context 'page' event) so they work no matter which tab is active.
 * Idempotent per page. `whose` settles once it's known whose tab this is, or
 * that it's closing.
 */
function attachPageHandlers(browser: OpenBrowser, page: Page, whose: Promise<BrowserSession | null>): void {
  if (browser.attached.has(page)) return;
  browser.attached.add(page);

  const visit = async () => {
    const url = page.url();
    const session = await whose;
    if (!session) return;
    recordBrowserVisit(session.id, url, '');
    const title = await titleOf(browser, page).catch(() => '');
    if (title && page.url() === url) recordBrowserVisit(session.id, url, title);
  };
  page.on('framenavigated', (frame) => {
    if (frame !== page.mainFrame()) return;
    const url = page.url();
    void whose.then((session) => { if (session) recordBrowserVisit(session.id, url, ''); });
    if (!url.startsWith(FAILED)) browser.sentTo.delete(page);
    pageMoved(browser.profile, page);
    keepTabs(browser);
  });
  page.on('domcontentloaded', () => void visit());

  const asksForPage = (request: Request) => request.isNavigationRequest() && request.frame() === page.mainFrame();
  page.on('request', (request) => { if (asksForPage(request)) { browser.waiting.add(page); browser.sentTo.set(page, request.url()); } });
  page.on('response', (response) => { if (asksForPage(response.request())) browser.waiting.delete(page); });
  page.on('requestfailed', (request) => { if (asksForPage(request)) browser.waiting.delete(page); });
  // A file isn't somewhere to be. Asked for again, it would download again.
  page.on('download', (download) => { browser.sentTo.delete(page); void whose.then((session) => { if (session) browser.downloads?.from(download.url(), download.suggestedFilename(), downloadsOf(session)); }); });

  page.on('close', () => {
    const session = browser.owners.get(page);
    session?.tabs.delete(page);
    session?.view?.changed();
    keepTabs(browser);
  });

  page.on('dialog', async (dialog) => {
    const type = dialog.type();
    const session = await whose;
    if (!session) return void dialog.dismiss().catch(() => {});
    session.dialogs.push({ type, message: dialog.message() });
    session.dialogsSeen++;
    try {
      // Never let a beforeunload block navigation.
      if (type === 'beforeunload') {
        await dialog.accept();
        return;
      }
      // Nobody's step caused it and the person has the page open: it's theirs to answer.
      if (session.view && !agentIsRunning(session.id)) {
        session.pendingDialog = { id: randomUUID(), dialog };
        session.view.changed();
        return;
      }
      if (session.dialogPolicy === 'accept') await dialog.accept(session.dialogPromptText);
      else await dialog.dismiss();
    } catch {
      // dialog already handled / page gone
    }
  });
}

/** How long a page gets to answer something nothing depends on. */
const LIVENESS_PING_MS = 2_000;
/** How long the whole browser gets before it's taken for dead and connected to
 * again, which cuts off everyone in it. A busy computer can take seconds. */
const DEAD_MS = 8_000;

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<T>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`timed out after ${ms}ms`)), ms);
    timer.unref?.();
  });
  return Promise.race([p, timeout]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

/**
 * True if `probe` resolves within `ms`; false if it rejects or does not settle
 * in time. A late rejection is swallowed so it never surfaces as unhandled.
 * Exported for tests.
 */
export async function respondsWithin(probe: Promise<unknown>, ms: number): Promise<boolean> {
  probe.catch(() => {});
  try {
    await withTimeout(probe, ms);
    return true;
  } catch {
    return false;
  }
}

async function isLive({ agent }: OpenBrowser): Promise<boolean> {
  if (!agent.browser.isConnected()) return false;
  // isConnected() only reflects what the transport object believes; it lags a
  // browser that has died or wedged. Confirm the CDP channel actually answers
  // under a short deadline before handing the cached connection back, otherwise the
  // next read/act call gets dispatched into a half-dead transport and hangs.
  return respondsWithin(agent.context.cookies(), DEAD_MS);
}

/** Answer a box the person left open, before anything else can use the page. */
export async function answerDialog(session: BrowserSession, accept: boolean, text?: string): Promise<void> {
  const dialog = session.pendingDialog?.dialog;
  session.pendingDialog = undefined;
  if (dialog) await (accept ? dialog.accept(text) : dialog.dismiss()).catch(() => { /* the page went away with it */ });
}

/** Read without Playwright, which counts as a click to the page: it could open a tab every time one loads. */
async function titleOf({ agent }: OpenBrowser, page: Page): Promise<string> {
  const cdp = await agent.context.newCDPSession(page);
  try { return String((await cdp.send('Runtime.evaluate', { expression: 'document.title', returnByValue: true })).result.value ?? ''); }
  finally { void cdp.detach().catch(() => {}); }
}

/** DevTools' id for a tab. It names the tab for as long as it's open, across reconnects. */
export function targetIdOf({ agent }: { agent: AgentBrowser }, page: Page): Promise<string> {
  let id = targetIds.get(page);
  if (!id) {
    id = (async () => {
      const cdp = await agent.context.newCDPSession(page);
      try { return (await cdp.send('Target.getTargetInfo')).targetInfo.targetId; }
      // The browser answers that at once. Letting go waits for the page, which takes seconds for a new tab behind on a busy computer.
      finally { void cdp.detach().catch(() => {}); }
    })();
    id.catch(() => targetIds.delete(page));
    targetIds.set(page, id);
  }
  return id;
}

/** Get or create a live session, reconnecting if the browser was closed. */
export async function getSession(
  opts: OpenOptions & { session?: string } = {},
): Promise<BrowserSession> {
  const key = sessionKey(opts);
  const pending = opening.get(key);
  if (pending && !pending.closed) return pending.work;
  const next = { closed: false, browser: browserOf(key) } as Opening;
  next.work = openUnlessClosed(key, opts, next).finally(() => { if (opening.get(key) === next) opening.delete(key); });
  opening.set(key, next);
  return next.work;
}

/** Closing it is why anything goes wrong from then on, so that's what whoever asked is told. */
async function openUnlessClosed(key: string, opts: OpenOptions, own: Opening): Promise<BrowserSession> {
  try {
    const session = await openSession(key, own.browser, opts);
    if (!own.closed) return session;
  } catch (error) {
    if (!own.closed) throw error;
  }
  throw browserClosed();
}

async function openSession(key: string, profile: string, opts: OpenOptions): Promise<BrowserSession> {
  // What's closing it would stop a new one too, so that comes after.
  await Promise.all([leaving.get(key), closing.get(profile)].map((work) => work?.catch(() => {})));
  await leaveOtherBrowser(key);

  let work = connecting.get(profile);
  if (!work) {
    // One that nobody waits for any more isn't started.
    const closed = () => [...opening.values()].every((other) => other.browser !== profile || other.closed);
    work = openBrowser({ ...opts, profile, closed }).finally(() => connecting.delete(profile));
    connecting.set(profile, work);
  }
  const browser = await work;
  const session = await comeBack(browser, key);
  touchSession(session);
  return session;
}

/** An agent was given sign-ins of its own, or the person's again. Its tabs stay behind, for when it's back in that browser. */
export async function leaveOtherBrowser(id: string): Promise<void> {
  const session = sessions.get(id);
  const from = session?.browser.profile;
  if (!session || !from || from === browserOf(id)) return;
  endAgentTurns(id);
  // Not through `stopBrowser`, which waits for whoever is opening it, and that may be who's asking.
  await (closing.get(from) ?? (usedByOthers(from, id) ? closeTabs(session) : stopWhole(from, id)));
}

/**
 * An agent that shares the person's browser had one of its own before it did,
 * and that can still be running. Nobody uses it now, and its sign-ins stay for
 * if they give it its own again.
 */
async function closeUnused(): Promise<void> {
  for (const { name } of listBrowserProfiles()) {
    if (browserOf(name) !== name && (await isBrowserOpen(name))) await stopWhole(name);
  }
}

/** Connect to the browser on a profile, starting it if it isn't running, and give everyone their tabs. */
async function openBrowser(opts: OpenOptions & { profile: string }): Promise<OpenBrowser> {
  const { profile } = opts;
  const known = browsers.get(profile);
  if (known && (await isLive(known))) return known;
  if (known) {
    if (known.saveTimer) clearTimeout(known.saveTimer);
    await known.saving.catch(() => {});
    // It may only have been slow. Left connected, it would go on hearing about tabs that aren't its any more.
    await withTimeout(known.agent.browser.close(), LIVENESS_PING_MS).catch(() => {});
  }

  const agent = await openOrConnect(opts);
  // Made again on a reconnect, since every page in it is a new one. Its sessions carry on.
  const browser: OpenBrowser = {
    profile, agent, cdp: await agent.browser.newBrowserCDPSession(), hidden: false, sessions: known?.sessions ?? new Map(), away: new Map(), returning: null, owners: new WeakMap(),
    finding: new Set(), making: new Set(), made: new Map(), downloads: null,
    waiting: new WeakSet(), sentTo: new WeakMap(), attached: new WeakSet(), untabbed: new WeakSet(), saving: Promise.resolve(),
  };
  browsers.set(profile, browser);
  for (const session of browser.sessions.values()) {
    session.browser = browser;
    session.agent = agent;
    session.tabs.clear();
    session.pendingDialog = undefined;
    session.chooser = undefined;
    session.drop = undefined;
    session.agentPages.clear();
  }
  try {
    browser.downloads = await watchDownloads(agent.browser, profile, () => {
      const session = browser.sessions.get(profile) ?? [...browser.sessions.values()][0];
      return session ? downloadsOf(session) : null;
    });
    for (const session of browser.sessions.values()) session.downloads = browser.downloads.listFor(session.downloads.list);
    browser.hidden = (await isRunningHidden(profile)) ?? false;
    if (browser.hidden) await closeCaptureToPages(agent.context);
    agent.context.on('page', (page) => {
      if (browsers.get(profile) !== browser) return;
      if (page.url() === HIDDEN_PAGE) { browser.untabbed.add(page); return; }
      const whose = opened(browser, page);
      attachPageHandlers(browser, page, whose);
      browser.finding.add(whose);
      void whose.then((session) => session?.view?.changed()).finally(() => browser.finding.delete(whose));
    });
    await giveTabs(browser);
    if (agent.launched) {
      // What was sent to pages long gone.
      void sweepUploads().catch(() => {});
      const main = browser.sessions.get(profile);
      const pages = main ? openPages(main) : [];
      const kept = new Set(latest(pages, mostTabs(profile), (page) => page === main!.activePage));
      await Promise.all(pages.filter((page) => !kept.has(page)).map((page) => page.close().catch(() => {})));
    }
  } finally {
    // Listened to first, so a tab that waits is known to.
    agent.askAgain();
  }
  // Before anyone uses it, so a page they signed in to elsewhere opens signed in.
  await shareSignIns(browser, agent.launched).catch((error) => console.warn('[browser] Sign-ins could not be shared:', error instanceof Error ? error.message : error));
  if (profile === getDefaultProfile()) void closeUnused().catch(() => {});
  return browser;
}

/** Every tab that's open already goes to whoever had it. */
async function giveTabs(browser: OpenBrowser): Promise<void> {
  const { agent, profile } = browser;
  const { tabs: kept, alone } = readTabs(profile);
  const pages = allPages(browser);
  const [ids, used] = await Promise.all([
    Promise.all(pages.map((page) => withTimeout(targetIdOf(browser, page), LIVENESS_PING_MS).catch(() => null))),
    tabsByUse(profile),
  ]);
  // A page can come back at another address, such as its sign-in, where someone else had a tab.
  const find = tabFinder(alone && agent.launched ? { [profile]: kept[profile] ?? [] } : kept, agent.launched, profile);
  const open = pages.map((page, index) => ({ page, id: ids[index], tab: find({ id: ids[index], url: page.url() }) }));
  if (agent.launched) {
    for (const each of open) each.tab ??= find({ id: each.id, url: each.page.url() }, true);
    browser.returning = find;
    setTimeout(() => { browser.returning = null; }, RETURNING_MS).unref?.();
  }
  for (const { page, tab } of open) if (tab) browser.sentTo.set(page, tab.url);
  browser.away = new Map(Object.entries(kept));
  // The one its owner was on comes first, or else the one last in front.
  const lastUsed = ({ id, tab }: typeof open[number]) => { const at = used.indexOf(id ?? ''); return tab?.front ? -1 : at < 0 ? used.length : at; };
  const seen = new Set<BrowserSession>();
  for (const { page, tab } of [...open].sort((a, b) => lastUsed(a) - lastUsed(b))) {
    const session = giveTab(browser, page, tab?.owner ?? profile);
    if (!session) continue;
    if (!seen.has(session)) session.activePage = page;
    seen.add(session);
    attachPageHandlers(browser, page, Promise.resolve(session));
  }
  // The browser lists them any which way, and they were in an order.
  const order = Object.values(kept).flat().map(({ id }) => id);
  const place = ({ tab }: typeof open[number]) => (tab ? order.indexOf(tab.id) : order.length);
  for (const { page } of [...open].sort((a, b) => place(a) - place(b))) {
    const tabs = browser.owners.get(page)?.tabs;
    if (tabs?.delete(page)) tabs.add(page);
  }
  // A new one opens on its maker's own page, with a photo and offers. It would show on the way to the first site.
  if (agent.launched && browser.hidden) {
    const starts = pages.filter((page) => isBlankPage(page.url()) && !page.url().startsWith('about:'));
    await Promise.all(starts.map((page) => withTimeout(page.goto('about:blank', { waitUntil: 'commit' }), LIVENESS_PING_MS).catch(() => {})));
  }
  keepTabs(browser);
}

/**
 * A tab that was someone's already. Null for one that closes, and is kept for
 * when they're back: a browser that starts for one agent would open everyone's,
 * and one who has a browser of their own by now isn't in this one.
 */
function giveTab(browser: OpenBrowser, page: Page, id: string): BrowserSession | null {
  if (id !== browser.profile && (browser.agent.launched || browserOf(id) !== browser.profile)) { void page.close().catch(() => {}); return null; }
  const session = browser.sessions.get(id) ?? newSession(browser, id, page);
  own(session, page);
  browser.away.delete(id);
  return session;
}

function own(session: BrowserSession, page: Page): void {
  session.browser.owners.set(page, session);
  session.tabs.add(page);
}

function newSession(browser: OpenBrowser, id: string, activePage: Page): BrowserSession {
  let front = activePage;
  const session: BrowserSession = {
    id, browser, agent: browser.agent, tabs: new Set(),
    get activePage() { return front; },
    set activePage(page) {
      front = page;
      keepTabs(session.browser);
      // One behind another in its window gets next to no time on a busy computer.
      if (session.browser.hidden) void page.bringToFront().catch(() => {});
    },
    agentPages: new Map(), openers: new WeakMap(), appliedKeys: new Map(), marks: new Map(),
    downloads: browser.downloads!.listFor([]), capturedDownloads: [], reportedDownloads: 0, downloadsStarted: 0, downloadsSettled: 0,
    dialogPolicy: 'dismiss', dialogs: [], dialogsSeen: 0, idle: false, baselines: new WeakMap(),
  };
  sessions.set(id, session);
  browser.sessions.set(id, session);
  touchSession(session);
  session.idle = true;
  return session;
}

/** A profile's session, with the tabs it had when they were put away. It always has one. */
async function comeBack(browser: OpenBrowser, id: string): Promise<BrowserSession> {
  let session = browser.sessions.get(id);
  // Asking a site to sign out again would do it for everyone.
  const tabs = latest((browser.away.get(id) ?? []).filter(({ url }) => !isBlankPage(url) && !SIGNS_OUT.test(url)), mostTabs(id), ({ front }) => !!front);
  if (session && !tabs.length && openPages(session).length) return session;
  let front: Promise<unknown> | null = null;
  for (const [index, tab] of (tabs.length ? tabs : [null]).entries()) {
    const page = await makePage(browser, (made) => session ??= newSession(browser, id, made));
    // The rest are still put away, whatever goes wrong before they're open.
    browser.away.set(id, tabs.slice(index + 1));
    if (!session) throw browserClosed();
    if (tab) browser.sentTo.set(page, tab.url);
    const shown = tab && page.goto(tab.url, { waitUntil: 'commit' }).catch(() => { /* its site is away, and the tab says so */ });
    if (page !== session.activePage && !tab?.front && !session.activePage.isClosed()) continue;
    session.activePage = page;
    front = shown;
  }
  browser.away.delete(id);
  keepTabs(browser);
  if (front) await withTimeout(front, COME_BACK_MS).catch(() => {});
  return session!;
}

/**
 * A tab in a window of its own, for whoever `whose` says. Several use the
 * browser at once, and only the tab in front of its window runs at full speed.
 * A browser the person can see has one window, and it opens behind what they're
 * doing there.
 */
async function makePage(browser: OpenBrowser, whose: (page: Page) => BrowserSession): Promise<Page> {
  let give!: (session: BrowserSession | null) => void;
  const owner = new Promise<BrowserSession | null>((resolve) => { give = resolve; });
  const asked = browser.cdp.send('Target.createTarget', { url: 'about:blank', newWindow: browser.hidden, background: !browser.hidden }).then(({ targetId }) => {
    browser.made.set(targetId, owner);
    return targetId;
  });
  browser.making.add(asked);
  // Someone else's tab can close before it says which it is.
  const made = browser.agent.context.waitForEvent('page', { predicate: async (page) => await targetIdOf(browser, page).catch(() => null) === await asked });
  made.catch(() => {});
  try {
    const id = await asked.finally(() => browser.making.delete(asked));
    const page = await made;
    const session = whose(page);
    own(session, page);
    give(session);
    page.once('close', () => browser.made.delete(id));
    return page;
  } catch (error) {
    void asked.then((targetId) => browser.cdp.send('Target.closeTarget', { targetId })).catch(() => { /* it's gone already */ });
    throw error;
  } finally {
    // Whoever waits to hear whose it is isn't left waiting.
    give(null);
  }
}

/** A blank tab of its own. */
export async function newTab(session: BrowserSession): Promise<Page> {
  if (sessions.get(session.id) !== session) throw browserClosed();
  const page = await makePage(session.browser, () => session);
  keepTabs(session.browser);
  return page;
}

const allPages = (browser: OpenBrowser): Page[] => browser.agent.context.pages().filter((page) => !browser.untabbed.has(page) && page.url() !== HIDDEN_PAGE);

/** Its tabs that are open, in order. */
export const openPages = (session: BrowserSession): Page[] => [...session.tabs].filter((page) => !page.isClosed());

/** The page Chromium shows in place of one that didn't load. */
const FAILED = 'chrome-error:';

/** Where a tab is, or was sent when its site hasn't answered. */
export function addressOf({ browser }: BrowserSession, page: Page): string {
  const url = page.url();
  return isBlankPage(url) || url.startsWith(FAILED) ? browser.sentTo.get(page) ?? url : url;
}

/** Whether it still has tabs, in a browser that's still there. */
export const isOpen = (session: BrowserSession): boolean => sessions.get(session.id) === session && session.agent.browser.isConnected();

/** Its tabs, once it's known whose the ones that just opened are. */
export async function settledPages(session: BrowserSession): Promise<Page[]> {
  await withTimeout(Promise.all(session.browser.finding), LIVENESS_PING_MS).catch(() => {});
  return openPages(session);
}

/** Whose a new tab is: whoever's page opened it, whoever Ri is opening it for, or the person who asked for it with a click. Null for one that closes. */
async function opened(browser: OpenBrowser, page: Page): Promise<BrowserSession | null> {
  const [opener, tabId] = await Promise.all([page.opener().catch(() => null), targetIdOf(browser, page).catch(() => null)]);
  let session = (opener && browser.owners.get(opener)) ?? null;
  if (!session) {
    await Promise.allSettled([...browser.making]);
    const made = browser.made.get(tabId ?? '');
    if (made) return made;
  }
  let clicked: ReturnType<SessionView['clickedFrom']> = null;
  for (const looking of session ? [session] : browser.sessions.values()) {
    clicked = (tabId && looking.view?.clickedFrom(tabId)) || null;
    if (clicked) { session = looking; break; }
  }
  if (!session) {
    const tab = { id: tabId, url: page.url() };
    const owner = (browser.returning?.(tab) ?? browser.returning?.(tab, true))?.owner ?? browser.profile;
    session = giveTab(browser, page, owner);
    if (!session) return null;
  }
  own(session, page);
  keepTabs(browser);
  // A link that hides where it came from has no opener.
  const from = opener ?? (clicked?.behind ? null : clicked?.page);
  if (!from || from === page) return session;
  session.openers.set(page, from);
  // When it's what the person just did, such as a sign-in popup, it's what they want to see.
  if (clicked && !clicked.behind && clicked.page === from && session.activePage === from && !page.isClosed() && !agentIsRunning(session.id)) session.activePage = page;
  return session;
}

// ─── Whose tabs, on disk ────────────────────────────────────────────────────

/** Note who has which tabs. Soon rather than now, since they come and go together. */
function keepTabs(browser: OpenBrowser): void {
  if (browser.saveTimer || browser.saved) return;
  browser.saveTimer = setTimeout(() => {
    browser.saveTimer = undefined;
    void saveTabs(browser).catch(() => console.warn('[browser] Whose tabs are whose could not be saved.'));
  }, SAVE_DELAY_MS);
  browser.saveTimer.unref?.();
}

async function tabsOf(session: BrowserSession): Promise<KeptTab[]> {
  const pages = openPages(session);
  const ids = await Promise.all(pages.map((page) => withTimeout(targetIdOf(session, page), LIVENESS_PING_MS).catch(() => '')));
  return pages.map((page, index) => ({ id: ids[index], url: addressOf(session, page), ...(page === session.activePage ? { front: true } : {}) }));
}

function saveTabs(browser: OpenBrowser): Promise<void> {
  if (browser.saveTimer) clearTimeout(browser.saveTimer);
  browser.saveTimer = undefined;
  return browser.saving = browser.saving.catch(() => {}).then(async () => {
    if (browser.saved) return;
    const tabs: KeptTabs = Object.fromEntries(browser.away);
    for (const [id, open] of await Promise.all([...browser.sessions].map(async ([id, session]) => [id, await tabsOf(session)] as const))) if (open.length) tabs[id] = [...(browser.away.get(id) ?? []), ...open];
    // One that went away took its pages with it, and they come back with it.
    if (browser.agent.browser.isConnected() && browsers.get(browser.profile) === browser) await writeTabs(browser.profile, tabs);
  });
}

/** Where closing a tab leads: the one it was opened from, when that's still open. */
export function openerOf(session: BrowserSession, page: Page): Page | undefined {
  let opener = session.openers.get(page);
  for (const seen = new Set([page]); opener?.isClosed() && !seen.has(opener);) {
    seen.add(opener);
    opener = session.openers.get(opener);
  }
  return opener?.isClosed() ? undefined : opener;
}

/** The live active tab, opening one if every tab was closed. */
export async function getActivePage(session: BrowserSession): Promise<Page> {
  if (!session.activePage.isClosed()) return session.activePage;
  const live = openerOf(session, session.activePage) ?? openPages(session).find((p) => !p.isClosed());
  session.activePage = live ?? (await newTab(session));
  return session.activePage;
}

/** Remember the tab a chat has now seen, so its next step lands there. */
export function sawTab(session: BrowserSession, chat: string | null): void {
  session.agentPages.set(chat ?? '', session.activePage);
}

/**
 * Back to the tab a chat was on, if the person moved to another. `acting`
 * needs that very tab: refs are numbered per page, so on another one they'd
 * name something else.
 */
export async function returnToTab(session: BrowserSession, chat: string | null, acting: boolean): Promise<void> {
  const page = session.agentPages.get(chat ?? '');
  if (!page || page === session.activePage) return;
  if (!page.isClosed()) {
    session.activePage = page;
    session.view?.changed();
    return;
  }
  session.agentPages.delete(chat ?? '');
  if (acting) throw new ActionError('conflict', 'The tab you were using was closed, so nothing was done.', 'Read the page again to see which one is open now.');
}

/** Someone uses it. Called on every session use. */
export function touchSession(session: BrowserSession): void {
  if (session.idleTimer) clearTimeout(session.idleTimer);
  session.idleTimer = undefined;
  // Its tabs were put away, and there's another by its name.
  if (sessions.get(session.id) !== session) return;
  session.idle = false;
  // Someone is looking at it.
  if (session.view) return;
  const idleMs = getIdleCloseMs();
  if (idleMs <= 0) return;
  session.idleTimer = setTimeout(() => void closeIdle(session), idleMs);
  // Never let the idle timer hold the process open.
  session.idleTimer.unref?.();
}

/**
 * Nobody has used it for a while. The browser goes with the last one in it.
 * Until then an agent's tabs are put away, since they add up. The person's own
 * stay: Chromium brings those back as they were, and an address wouldn't.
 */
async function closeIdle(session: BrowserSession): Promise<void> {
  // Someone is using it, or about to.
  if (agentIsRunning(session.id) || opening.has(session.id)) return touchSession(session);
  session.idle = true;
  const { browser, id } = session;
  if (!usedByOthers(browser.profile, id)) await stopWhole(browser.profile).catch(() => { /* best-effort */ });
  else if (id !== browser.profile) await putAway(id).catch(() => { /* best-effort */ });
}

/** Whether anyone else is using that browser. */
export function usedByOthers(profile: string, id: string): boolean {
  return [...browsers.get(profile)?.sessions.values() ?? []].some((other) => other.id !== id && !other.idle)
    || [...opening].some(([key, other]) => key !== id && other.browser === profile && !other.closed);
}

/** Close a profile's tabs in a browser that others go on using. They open again when it's back. */
async function closeTabs(session: BrowserSession): Promise<{ closed: boolean }> {
  const { browser, id } = session;
  const pages = openPages(session);
  const [tabs] = await Promise.all([tabsOf(session), flushBrowserHistory(id).catch(() => {})]);
  if (sessions.get(id) !== session) return { closed: false };
  // It has none in a browser that started again since, and they're still put away.
  if (tabs.length) browser.away.set(id, [...(browser.away.get(id) ?? []), ...tabs]);
  dropSession(session);
  session.view?.ended();
  await withTimeout(Promise.all(pages.map((page) => page.close().catch(() => {}))), CLOSE_MS).catch(() => {});
  await saveTabs(browser).catch(() => {});
  return { closed: true };
}

/** The same, once whoever is still opening them has been told. Whoever wants them from now on waits until they're put away. */
function putAway(id: string): Promise<{ closed: boolean }> {
  const pending = leaving.get(id);
  if (pending) return pending;
  const before = opening.get(id);
  if (before) before.closed = true;
  const work = (async () => {
    await before?.work.catch(() => {});
    const session = sessions.get(id);
    return session ? closeTabs(session) : { closed: false };
  })().finally(() => leaving.delete(id));
  leaving.set(id, work);
  return work;
}

/**
 * Close a profile's tabs, and the browser with them unless others are using it
 * too. Either way they come back next time. Whoever was still opening it is
 * told it was closed. Whoever wants it from now on waits until it's gone, then
 * gets a new one. `whole`: the browser goes whoever uses it.
 */
export function stopBrowser(id: string, { whole = false } = {}): Promise<{ closed: boolean }> {
  const profile = sessions.get(id)?.browser.profile ?? browserOf(id);
  const pending = closing.get(profile) ?? (whole ? undefined : leaving.get(id));
  if (pending) return pending;
  return whole || !usedByOthers(profile, id) ? stopWhole(profile, id) : putAway(id);
}

/** `by`: who asked. Its own step goes on, and everyone else's ends here. */
function stopWhole(profile: string, by = profile): Promise<{ closed: boolean }> {
  const pending = closing.get(profile);
  if (pending) return pending;
  const before = [...opening.values()].filter((other) => other.browser === profile);
  for (const other of before) other.closed = true;
  const work = (async () => {
    const browser = browsers.get(profile);
    const open = [...browser?.sessions.values() ?? []];
    for (const { id } of open) if (id !== by) endAgentTurns(id);
    await Promise.all([...open.map(({ id }) => flushBrowserHistory(id)), browser && saveTabs(browser), settleSignIns(profile)].map((settling) => settling?.catch(() => {})));
    if (browser) browser.saved = true;
    // Chromium brings back what's open now, and only the person's own come back that way.
    const others = open.filter(({ id }) => id !== profile).flatMap(openPages);
    // One that crashed took everyone's pages with it, and brings everyone's back.
    const alive = browser?.agent.browser.isConnected();
    if (others.length < (browser ? allPages(browser).length : 0)) await withTimeout(Promise.all(others.map((page) => page.close().catch(() => {}))), LIVENESS_PING_MS).catch(() => {});
    if (alive && others.every((page) => page.isClosed())) await writeTabs(profile, readTabs(profile).tabs, true).catch(() => {});
    const result = await closeBrowser(profile);
    await Promise.all(before.map((other) => other.work.catch(() => {})));
    forgetBrowser(profile);
    return result;
  })().finally(() => closing.delete(profile));
  closing.set(profile, work);
  return work;
}

export function isClosing(id: string): boolean {
  return leaving.has(id) || closing.has(sessions.get(id)?.browser.profile ?? browserOf(id));
}

// ─── Tabs ───────────────────────────────────────────────────────────────────

export async function listTabs(session: BrowserSession): Promise<TabInfo[]> {
  const pages = openPages(session);
  return Promise.all(
    pages.map(async (p, index) => ({
      index,
      url: p.url(),
      // A busy page can take forever to answer, and it's only a name.
      title: await withTimeout(p.title(), LIVENESS_PING_MS).catch(() => ''),
      active: p === session.activePage,
    })),
  );
}

export function selectTab(session: BrowserSession, index: number): void {
  const page = openPages(session)[index];
  if (!page || page.isClosed()) {
    throw new ActionError('invalid_params', `No open tab at index ${index}.`);
  }
  session.activePage = page;
}

export async function closeTab(session: BrowserSession, index: number): Promise<void> {
  const pages = openPages(session);
  const page = pages[index];
  if (!page) throw new ActionError('invalid_params', `No open tab at index ${index}.`);
  const wasActive = page === session.activePage;
  await page.close();
  if (wasActive) await getActivePage(session);
}

/** Open a new blank tab and make it active. Navigation is the caller's job. */
export async function openTab(session: BrowserSession): Promise<Page> {
  const page = await newTab(session);
  session.activePage = page;
  return page;
}

// ─── Downloads + marks ──────────────────────────────────────────────────────

/** Downloads captured since the last time this was called for the session. */
export function drainNewDownloads(session: BrowserSession): Attachment[] {
  const fresh = session.capturedDownloads.slice(session.reportedDownloads);
  session.reportedDownloads = session.capturedDownloads.length;
  return fresh;
}

/**
 * Wait until every download that had started as of `targetStarted` has finished
 * saving, bounded by a timeout. Used by act after an interaction that kicked
 * off a download, so the download shows up in that action's result.
 */
export async function settleDownloads(
  session: BrowserSession,
  targetStarted: number,
  timeoutMs = 15_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (session.downloadsSettled < targetStarted && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 100));
  }
}

/** Remember the snapshot the agent just saw of a tab. */
export function rememberBaseline(session: BrowserSession, page: Page, baseline: SnapshotBaseline): void {
  session.baselines.set(page, baseline);
}

/** The last snapshot the agent saw of a tab, if any. */
export function baselineFor(session: BrowserSession, page: Page): SnapshotBaseline | undefined {
  return session.baselines.get(page);
}

/** Replace the stored set-of-marks after a screenshot read. */
export function setMarks(session: BrowserSession, marks: Mark[]): void {
  session.marks = new Map(marks.map((m) => [m.mark, m]));
}

/** Forget a session after its tabs are closed, or everyone's with the browser it runs on. */
export function forgetSession(id = 'agent'): void {
  if (browsers.has(id)) return forgetBrowser(id);
  const session = sessions.get(id);
  if (session) dropSession(session);
}

/** Only its own. The person's has the name of the browser everyone is in. */
function dropSession(session: BrowserSession): void {
  if (session.idleTimer) clearTimeout(session.idleTimer);
  if (sessions.get(session.id) === session) sessions.delete(session.id);
  if (session.browser.sessions.get(session.id) === session) session.browser.sessions.delete(session.id);
}

function forgetBrowser(profile: string): void {
  const browser = browsers.get(profile);
  if (!browser) return;
  browsers.delete(profile);
  if (browser.saveTimer) clearTimeout(browser.saveTimer);
  for (const session of [...browser.sessions.values()]) { dropSession(session); session.view?.changed(); }
}
