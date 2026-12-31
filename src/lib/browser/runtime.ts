/**
 * Browsers that are open, and whose tabs are whose.
 *
 * Actions are separate calls, but within one Ri server (or one CLI process)
 * they share this registry. The person and their agents share one browser
 * (`browserOf` says which), and each has a session in it: its own tabs and
 * downloads. One session never sees another's tabs. Within an agent's, each
 * chat works in a tab of its own (`ChatWork`), so its chats work at once, and
 * each screen looks at whichever tab the person picked there.
 *
 * The browser process itself is not owned here (see session.ts). We cache the
 * connection, track tabs, and transparently reconnect if it drops.
 */

import { randomUUID } from 'node:crypto';
import type { CDPSession, Dialog, FileChooser, Page, Request } from 'playwright-core';
import type { Attachment } from '@/db/types';
import { ActionError } from '@/lib/actions/types';
import { isBlankPage } from './address';
import { getDefaultProfile, getHeadlessDefault, getIdleCloseMs, listBrowserProfiles } from './config';
import type { AgentBrowser, OpenOptions } from './session';
import { browserClosed, openOrConnect, closeBrowser, forgetClosedIncognito, isBrowserOpen, isRunningHidden, tabsByUse } from './session';
import { NO_PASSKEYS, WITHOUT_PASSKEYS } from './passkeys';
import { HIDE_CAPTURE, runInPages } from './sound';
import type { Mark } from './read';
import type { SnapshotBaseline } from './snapshot';
import type { BrowserViewChooser } from './viewer-contract';
import { processState } from '@/lib/process-state';
import { assertMayShow } from './confine';
import { agentRunsIn, assertAgentMayRead, endAgentTurns, forgetTab, pageIsNew, personFilledIn, personFills, personHolds, personIsAt, personWasLast, tabControl, tabIsNow, takeAlong, usedByAnotherChat, type AgentTurn, type BrowserCaller, type TabRef } from './control';
import { ownAddresses } from './own-addresses';
import { watchDownloads, type BrowserDownloads, type DownloadOwner, type DownloadWatch } from './downloads';
import { looksOf, putOnLooks, setLooks } from './looks';
import { flushBrowserHistory, recordBrowserVisit } from './history';
import { browserOf, isTheirs, refuseDeleted } from './profiles';
import { INCOGNITO } from './agent-profile';
import { pageMoved, settleSignIns, shareSignIns } from './sign-ins/home';
import { HIDDEN_PAGE, type HiddenPage } from './sign-ins/jar';
import { SIGNS_OUT } from './sign-ins/model';
import { latest, readTabs, tabFinder, writeTabs, type KeptTab, type KeptTabs } from './tab-owners';
import { closePasswordBox, noticePasswordBox } from './site-password';
import { sweepUploads } from './uploads';

export interface DialogRecord {
  type: string;
  message: string;
}

export interface TabInfo {
  index: number;
  url: string;
  title: string;
  /** The one the chat asking is on. */
  active: boolean;
  /** Who else is using it. */
  inUse?: string;
}

/** What the live view wants to know as it happens. */
export interface SessionView {
  /** A page opened a box, a tab opened or closed, or a page changed. */
  changed: () => void;
  /** The page the person clicked to open this tab, when, and whether they asked for it behind. */
  clickedFrom: (tabId: string) => { page: Page; at: number; behind: boolean } | null;
  /** A chat went on in another tab. Screens that were following it do too. */
  chatMoved: (chat: string, from: Page | null, to: Page) => void;
  /** Whoever looks at `from` wants to see `to`. */
  moveOn: (from: Page, to: Page) => void;
  /** Whether a screen shows it. */
  shows: (page: Page) => boolean;
  /** An agent asked for the page at another size, and is about to use it. */
  refit: (page: Page) => Promise<void>;
  /** An agent is about to do something here. */
  pointed: (page: Page, at: { x: number; y: number; click: boolean }) => void;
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
  /** Tabs that were put away and are opening again, until their page is there. */
  onTheWay: Map<Page, Promise<unknown>>;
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

/** A call that's using a chat's tab. */
export interface Step {
  /** Its turn, which goes along to any tab the call goes on in. */
  turn?: AgentTurn;
  /** Tabs it opened, in order. */
  opened: Page[];
}

/** What one chat does here: the tab it's on, and what has to last between its calls. */
export interface ChatWork {
  chat: string;
  session: BrowserSession;
  page: Page;
  /** The tabs it opened. It only looks at any other, which is someone's. */
  own: WeakSet<Page>;
  /** When it last did anything. */
  at: number;
  /** What it's doing this moment. */
  step: Step | null;
  /** The last screenshot read's set-of-marks, for mark-based acting. */
  marks: Map<string, Mark>;
  /** The ones a step started, kept in Ri attachments, in order. */
  capturedDownloads: Attachment[];
  reportedDownloads: number;
  downloadsStarted: number;
  downloadsSettled: number;
  /** How the next dialog is handled while an act runs. Reset after each act. */
  dialogPolicy: 'accept' | 'dismiss';
  dialogPromptText?: string;
  dialogs: DialogRecord[];
}

/** One profile's tabs. */
export interface BrowserSession {
  id: string;
  browser: OpenBrowser;
  /** The connection to it. */
  agent: AgentBrowser;
  /** Its tabs, in the order they opened. */
  tabs: Set<Page>;
  /** The tab a screen opens on: the last one the person picked, or an agent used while nobody looked. */
  front: Page;
  /** Each chat's own, by its id. A call that isn't from a chat has one under no name. */
  works: Map<string, ChatWork>;
  /** The tab the person last picked, and beside which chat. Writing to it next means they want it to look. */
  shown?: { page: Page; at: number; chat: string | null };
  /** The tab each tab was opened from, to go back to when it closes. */
  openers: WeakMap<Page, Page>;
  /** Idempotency: applied act keys mapped to their recorded result. */
  appliedKeys: Map<string, unknown>;
  /** Everything downloaded from its tabs since it was opened. */
  downloads: BrowserDownloads;
  /** Pages' own boxes (an alert, a confirm) that wait for the person. */
  boxes: Map<Page, { id: string; dialog: Dialog }>;
  /** Files pages asked the person for. A phone can leave Ri while they're picked, and the page still waits. */
  choosers: Map<Page, { asked: FileChooser; shown: BrowserViewChooser }>;
  /** Where they let go of files that are still on their way, on a connection to that page of its own. */
  drop?: { batch: string; page: Page; cdp: CDPSession; element: string; x: number; y: number };
  /** The live view showing these tabs, if one is open. */
  view?: SessionView;
  /** Runs out when nobody has used it for a while. */
  idleTimer?: ReturnType<typeof setTimeout>;
  /** Nobody has used it since then, or since Ri started. */
  idle: boolean;
  /** Per tab, the last snapshot the agent saw, so an act can say what is new. */
  baselines: WeakMap<Page, SnapshotBaseline>;
  /** Each tab's icon as it was last seen, and the site it's of: the next one may have none. */
  icons: WeakMap<Page, { site: string; icon: string }>;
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
/** The same, once it's known whose the tab is. */
const tabRefs = processState('browser.tab-refs', () => new WeakMap<Page, TabRef>());
/** Pages that asked for a passkey, until they go somewhere else. */
const passkeyWanted = processState('browser.passkey-wanted', () => new WeakSet<Page>());
export const wantedPasskey = (page: Page): boolean => passkeyWanted.has(page);

/** Where an agent is about to do something, in the page's own pixels. */
export interface PointedAt { x: number; y: number; click: boolean }
/** Whoever wants to know when a chat does something in its tab, by the chat. */
const watching = processState('browser.watching-work', () => new Map<string, Set<(at?: PointedAt) => void>>());

/** An agent never closes its tabs, and a browser reopens the ones it had. Keep the latest. */
const REOPENED_TABS = 10;
/** A person misses one that's gone, and their main chat leaves some of its own among them. */
const THEIR_REOPENED_TABS = 30;
const mostTabs = (profile: string) => (isTheirs(profile) ? THEIR_REOPENED_TABS : REOPENED_TABS);
/** A tab that comes back should show its page by the time it's read, and a slow site doesn't hold anything up. */
const COME_BACK_MS = 3_000;
const SAVE_DELAY_MS = 300;
/** A page that's stuck may never say it closed. */
const CLOSE_MS = 5_000;
/** Closing Incognito forgets what's in it, so someone who only looked away for a while still finds it. */
const INCOGNITO_IDLE_MS = 60 * 60_000;
/** A chat that did nothing for this long has left its tab. */
const LEFT_MS = 10 * 60_000;
/** Chromium opens last time's tabs together, but a busy computer takes a while over them. */
const RETURNING_MS = 10_000;

function sessionKey(opts: OpenOptions & { session?: string }): string {
  // Whose tabs. `session` is a legacy alias. Default profile is `agent`.
  return opts.profile ?? opts.session ?? 'agent';
}

function downloadsOf(session: BrowserSession, page: Page | null): DownloadOwner {
  // Its chat can still be waiting for it a moment after the step that started it.
  const work = page && (stepIn(session, page) ?? [...session.works.values()].find((other) => other.page === page));
  return {
    downloads: session.downloads,
    mine: () => !work || personWasLast(tabOf(page!)),
    // One the person started is theirs. The next agent call has nothing to say about it.
    started: ({ mine }) => { if (work && !mine) work.downloadsStarted++; session.view?.downloading(); },
    ended: ({ mine, file }) => {
      if (work && !mine) { if (file) work.capturedDownloads.push(file); work.downloadsSettled++; }
      session.view?.downloading();
    },
    progress: () => session.view?.downloading(),
  };
}

/** The tab as control knows it. */
export function tabOf(page: Page): TabRef {
  const tab = tabRefs.get(page);
  if (!tab) throw new ActionError('conflict', 'That tab is still opening.', 'Try again in a moment.');
  return tab;
}

/** The chat whose step is running in this tab, or opened it. */
const stepIn = (session: BrowserSession, page: Page): ChatWork | null =>
  [...session.works.values()].find((work) => work.step && (work.page === page || work.step.opened.includes(page))) ?? null;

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
  let movedAt = 0;
  page.on('framenavigated', (frame) => {
    if (frame !== page.mainFrame()) return;
    movedAt = Date.now();
    const url = page.url();
    void whose.then((session) => { if (session) recordBrowserVisit(session.id, url, ''); });
    // The page that waits for a name and password is one that failed, too. Anything else has moved on from it.
    if (!url.startsWith(FAILED)) { browser.sentTo.delete(page); closePasswordBox(page); }
    passkeyWanted.delete(page);
    pageMoved(browser.profile, page);
    keepTabs(browser);
  });
  page.on('domcontentloaded', () => {
    const tab = tabRefs.get(page);
    // A page that takes long to load can be typed in before it's all there.
    if (tab && pageIsNew(tab, movedAt)) keepTabs(browser);
    void visit();
  });

  const asksForPage = (request: Request) => request.isNavigationRequest() && request.frame() === page.mainFrame();
  page.on('request', (request) => { if (asksForPage(request)) { browser.waiting.add(page); browser.sentTo.set(page, request.url()); } });
  page.on('response', (response) => {
    if (!asksForPage(response.request())) return;
    browser.waiting.delete(page);
    // One with a window shows its own box.
    if (browser.hidden && noticePasswordBox(page, response)) void whose.then((session) => session?.view?.changed());
  });
  page.on('console', (message) => {
    if (message.text() !== NO_PASSKEYS) return;
    passkeyWanted.add(page);
    void whose.then((session) => session?.view?.changed());
  });
  page.on('requestfailed', (request) => { if (asksForPage(request)) browser.waiting.delete(page); });
  // A file isn't somewhere to be. Asked for again, it would download again.
  page.on('download', (download) => { browser.sentTo.delete(page); void whose.then((session) => { if (session) browser.downloads?.from(download.url(), download.suggestedFilename(), downloadsOf(session, page)); }); });

  page.on('close', () => {
    const session = browser.owners.get(page);
    session?.tabs.delete(page);
    session?.boxes.delete(page);
    session?.choosers.delete(page);
    // One that's put away, or goes with the browser, comes back with what was asked there. A crash takes a moment to show.
    const tab = tabRefs.get(page);
    if (tab && session) setTimeout(() => { if (isOpen(session) && session.browser === browser && !isClosing(session.id)) forgetTab(tab); }, 0);
    session?.view?.changed();
    keepTabs(browser);
  });

  page.on('dialog', async (dialog) => {
    const type = dialog.type();
    const session = await whose;
    if (!session) return void dialog.dismiss().catch(() => {});
    const step = stepIn(session, page);
    step?.dialogs.push({ type, message: dialog.message() });
    try {
      // Never let a beforeunload block navigation.
      if (type === 'beforeunload') {
        await dialog.accept();
        return;
      }
      // Nobody's step caused it and the person has the page open: it's theirs to answer.
      if (session.view && !step) {
        session.boxes.set(page, { id: randomUUID(), dialog });
        session.view.changed();
        return;
      }
      if (step?.dialogPolicy === 'accept') await dialog.accept(step.dialogPromptText);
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
export async function answerDialog(session: BrowserSession, page: Page, accept: boolean, text?: string): Promise<void> {
  const dialog = session.boxes.get(page)?.dialog;
  session.boxes.delete(page);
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
  refuseDeleted(key);
  const pending = opening.get(key);
  if (pending && !pending.closed) return pending.work;
  const next = { closed: false, browser: browserOf(key) } as Opening;
  next.work = openUnlessClosed(key, opts, next).finally(() => { if (opening.get(key) === next) opening.delete(key); });
  opening.set(key, next);
  return next.work;
}

/** As Ri starts. Incognito can outlast the Ri that opened it, and then its hour begins again, or it would never close. */
export async function tendIncognito(): Promise<void> {
  if (await forgetClosedIncognito()) await getSession({ profile: INCOGNITO, headless: getHeadlessDefault() });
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

/** An agent was given another profile. Its tabs stay behind, for when it's back in that browser. */
export async function leaveOtherBrowser(id: string): Promise<void> {
  const session = sessions.get(id);
  const from = session?.browser.profile;
  if (!session || !from || from === browserOf(id)) return;
  endAgentTurns(id);
  // Not through `stopBrowser`, which waits for whoever is opening it, and that may be who's asking.
  await (closing.get(from) ?? (usedByOthers(from, id) ? closeTabs(session) : stopWhole(from, id)));
}

/**
 * Until December 2026 each agent had a browser of its own, and one can still be
 * running. Nobody uses it now.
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
    waiting: new WeakSet(), sentTo: new WeakMap(), onTheWay: new Map(), attached: new WeakSet(), untabbed: new WeakSet(), saving: Promise.resolve(),
  };
  browsers.set(profile, browser);
  for (const session of browser.sessions.values()) {
    session.browser = browser;
    session.agent = agent;
    session.tabs.clear();
    session.boxes.clear();
    session.choosers.clear();
    session.drop = undefined;
    session.shown = undefined;
    session.works.clear();
  }
  try {
    browser.downloads = await watchDownloads(agent.browser, profile, () => {
      const session = browser.sessions.get(profile) ?? [...browser.sessions.values()][0];
      return session ? downloadsOf(session, null) : null;
    });
    for (const session of browser.sessions.values()) session.downloads = browser.downloads.listFor(session.downloads.list);
    browser.hidden = (await isRunningHidden(profile)) ?? false;
    if (browser.hidden) await runInPages(agent.context, `${HIDE_CAPTURE};${WITHOUT_PASSKEYS}`);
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
      const kept = new Set(latest(pages, mostTabs(profile), (page) => page === main!.front));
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
  // Chromium can lose its session file in a crash and open only a new tab.
  // That placeholder must not replace the person's saved tabs.
  const startsEmpty = agent.launched && open.every(({ page, tab }) => !tab && isBlankPage(page.url()))
    && kept[profile]?.some(({ url }) => !isBlankPage(url));
  const placeholders = startsEmpty ? new Set(pages) : new Set<Page>();
  for (const page of placeholders) browser.untabbed.add(page);
  // The one its owner was on comes first, or else the one last in front.
  const lastUsed = ({ id, tab }: typeof open[number]) => { const at = used.indexOf(id ?? ''); return tab?.front ? -1 : at < 0 ? used.length : at; };
  const seen = new Set<BrowserSession>();
  for (const { page, id, tab } of [...open].sort((a, b) => lastUsed(a) - lastUsed(b))) {
    if (placeholders.has(page)) continue;
    const session = giveTab(browser, page, id, tab ?? { owner: profile });
    if (!session) continue;
    if (!seen.has(session)) session.front = page;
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
  if (placeholders.size) {
    await comeBack(browser, profile);
    await Promise.all([...placeholders].map((page) => page.close().catch(() => {})));
  }
  keepTabs(browser);
}

/**
 * A tab that was someone's already. Null for one that closes, and is kept for
 * when they're back: a browser that starts for one agent would open everyone's,
 * and one who has a browser of their own by now isn't in this one.
 */
function giveTab(browser: OpenBrowser, page: Page, tabId: string | null, was: Partial<KeptTab> & { owner: string }): BrowserSession | null {
  const { owner } = was;
  if (owner !== browser.profile && (browser.agent.launched || browserOf(owner) !== browser.profile)) { void page.close().catch(() => {}); return null; }
  const session = browser.sessions.get(owner) ?? newSession(browser, owner, page);
  own(session, page, tabId, was);
  browser.away.delete(owner);
  return session;
}

/** `was`: what it was the last time it was open. */
function own(session: BrowserSession, page: Page, tabId: string | null, was: Partial<KeptTab> = {}): void {
  // One that couldn't say who it is goes by a name of its own.
  const tab = { profile: session.id, id: tabId ?? `unnamed-${randomUUID()}` };
  tabRefs.set(page, tab);
  if (was.id) tabIsNow({ profile: session.id, id: was.id }, tab.id);
  // Only Ri started again, and the page is as it was.
  if (was.filled && was.id === tabId) personFills(tab);
  session.browser.owners.set(page, session);
  session.tabs.add(page);
  for (const chat of was.chats ?? []) {
    const work = newWork(session, chat, page);
    if (!was.borrowed?.includes(chat)) work.own.add(page);
    session.works.set(chat, work);
  }
}

function newSession(browser: OpenBrowser, id: string, page: Page): BrowserSession {
  let front = page;
  const session: BrowserSession = {
    id, browser, agent: browser.agent, tabs: new Set(),
    get front() { return front; },
    set front(page) {
      front = page;
      keepTabs(session.browser);
      comeForward(session, page);
    },
    works: new Map(), openers: new WeakMap(), appliedKeys: new Map(), boxes: new Map(), choosers: new Map(),
    downloads: browser.downloads!.listFor([]), idle: false, baselines: new WeakMap(), icons: new WeakMap(),
  };
  sessions.set(id, session);
  browser.sessions.set(id, session);
  touchSession(session);
  session.idle = true;
  return session;
}

/** One behind another in its window gets next to no time on a busy computer. */
function comeForward(session: BrowserSession, page: Page): void {
  if (session.browser.hidden) void page.bringToFront().catch(() => {});
}

const newWork = (session: BrowserSession, chat: string, page: Page): ChatWork => ({
  chat, session, page, own: new WeakSet(), at: 0, step: null, marks: new Map(),
  capturedDownloads: [], reportedDownloads: 0, downloadsStarted: 0, downloadsSettled: 0, dialogPolicy: 'dismiss', dialogs: [],
});

/** A profile's session, with the tabs it had when they were put away. It always has one. */
async function comeBack(browser: OpenBrowser, id: string): Promise<BrowserSession> {
  let session = browser.sessions.get(id);
  // Asking a site to sign out again would do it for everyone.
  const tabs = latest((browser.away.get(id) ?? []).filter(({ url }) => !isBlankPage(url) && !SIGNS_OUT.test(url)), mostTabs(id), ({ front }) => !!front);
  if (session && !tabs.length && openPages(session).length) return session;
  let front: Promise<unknown> | null = null;
  for (const [index, tab] of (tabs.length ? tabs : [null]).entries()) {
    const page = await makePage(browser, (made) => session ??= newSession(browser, id, made), tab ?? undefined);
    // The rest are still put away, whatever goes wrong before they're open.
    browser.away.set(id, tabs.slice(index + 1));
    if (!session) throw browserClosed();
    if (tab) browser.sentTo.set(page, tab.url);
    const shown = tab && page.goto(tab.url, { waitUntil: 'commit' }).catch(() => { /* its site is away, and the tab says so */ }).finally(() => browser.onTheWay.delete(page));
    if (shown) browser.onTheWay.set(page, shown);
    if (page !== session.front && !tab?.front && !session.front.isClosed()) continue;
    session.front = page;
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
async function makePage(browser: OpenBrowser, whose: (page: Page) => BrowserSession, was?: KeptTab): Promise<Page> {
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
    own(session, page, id, was);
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

/** A profile's tabs, if it has any open. */
export const openSessionOf = (id: string): BrowserSession | null => sessions.get(id) ?? null;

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
  // Several agents' pages can be on screen. It's from the one they clicked last.
  const clicked = [...(session ? [session] : browser.sessions.values())]
    .flatMap((looking) => { const click = tabId && looking.view?.clickedFrom(tabId); return click ? [{ ...click, session: looking }] : []; })
    .sort((a, b) => b.at - a.at).at(0);
  session ??= clicked?.session ?? null;
  if (!session) {
    const tab = { id: tabId, url: page.url() };
    session = giveTab(browser, page, tabId, browser.returning?.(tab) ?? browser.returning?.(tab, true) ?? { owner: browser.profile });
    if (!session) return null;
  } else own(session, page, tabId);
  keepTabs(browser);
  // What they open from a tab they have is theirs as well, in front or behind.
  const source = opener ?? clicked?.page;
  if (source && source !== page && tabRefs.has(source)) takeAlong(tabOf(source), tabOf(page));
  // A link that hides where it came from has no opener. Closing one they opened behind doesn't lead back to it.
  const from = clicked?.behind ? opener : source;
  if (!from || from === page) return session;
  session.openers.set(page, from);
  const work = stepIn(session, from);
  const step = work?.step;
  step?.opened.push(page);
  work?.own.add(page);
  // The person sees the agent has it from the start, and can take it over. When they have it already, the step hears that when it goes there.
  void step?.turn?.join(tabOf(page)).catch(() => {});
  // When it's what the person just did, such as a sign-in popup, it's what they want to see.
  if (clicked && !clicked.behind && clicked.page === from && !page.isClosed() && !step) {
    if (session.front === from) session.front = page;
    session.view?.moveOn(from, page);
  }
  return session;
}

// ─── Whose tabs, on disk ────────────────────────────────────────────────────

/** Note who has which tabs. Soon rather than now, since they come and go together. */
function keepTabs(browser: OpenBrowser): void {
  if (browser.saveTimer || browser.saved || browser.profile === INCOGNITO) return;
  browser.saveTimer = setTimeout(() => {
    browser.saveTimer = undefined;
    void saveTabs(browser).catch(() => console.warn('[browser] Whose tabs are whose could not be saved.'));
  }, SAVE_DELAY_MS);
  browser.saveTimer.unref?.();
}

async function tabsOf(session: BrowserSession): Promise<KeptTab[]> {
  const pages = openPages(session);
  const ids = await Promise.all(pages.map((page) => withTimeout(targetIdOf(session, page), LIVENESS_PING_MS).catch(() => '')));
  return pages.map((page, index) => {
    const works = [...session.works.values()].filter((work) => work.page === page);
    const chats = works.map(({ chat }) => chat), borrowed = works.filter(isBorrowed).map(({ chat }) => chat);
    return { id: ids[index], url: addressOf(session, page), ...(page === session.front ? { front: true } : {}), ...(chats.length ? { chats } : {}), ...(borrowed.length ? { borrowed } : {}), ...(ids[index] && personFilledIn(tabOf(page)) ? { filled: true } : {}) };
  });
}

function saveTabs(browser: OpenBrowser): Promise<void> {
  if (browser.saveTimer) clearTimeout(browser.saveTimer);
  browser.saveTimer = undefined;
  return browser.saving = browser.saving.catch(() => {}).then(async () => {
    if (browser.saved || browser.profile === INCOGNITO) return;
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

/** The tab to show in place of one that closed: where it was opened from, the next one, or else a new one. */
export async function nextPage(session: BrowserSession, closed: Page): Promise<Page> {
  const open = openPages(session);
  return openerOf(session, closed) ?? (session.front !== closed && open.includes(session.front) ? session.front : open[0]) ?? (await newTab(session));
}

/** The tab a screen opens on. There always is one. */
export async function frontPage(session: BrowserSession): Promise<Page> {
  if (session.front.isClosed()) session.front = await nextPage(session, session.front);
  return session.front;
}

// ─── A chat's own tab ───────────────────────────────────────────────────────

/**
 * What a call is about.
 * - `refs`: something on the page the chat last read, so only that very tab will do.
 * - `here`: the page it's on.
 * - `look`: what's there now. The page it's on, unless the person picked another and then wrote to it.
 * - `visit`: an address. Its own tab, or a new one rather than over someone's page: one it didn't open, or that the person filled something in on.
 */
export type CallIsFor = 'refs' | 'here' | 'look' | 'visit';

/** The chat's work while a step of its own goes on. It can look meanwhile, there and nowhere else. One left behind on a stuck page doesn't count. */
export function workGoingOn(session: BrowserSession, chat: string | null): ChatWork | null {
  const work = session.works.get(chat ?? '');
  return work?.step && !work.step.turn?.over.aborted && !work.page.isClosed() ? work : null;
}

/**
 * The chat's work, on the tab this call is about. A step that's waiting or
 * running counts on where the chat is, so this is only for a call whose turn it
 * is (`inChatLine`). A refused one leaves the chat where it was.
 */
export async function workFor(session: BrowserSession, caller: BrowserCaller, call: CallIsFor): Promise<ChatWork> {
  const { chat } = caller;
  const name = chat ?? '';
  const work = session.works.get(name);
  // The browser only waits for the tab in front when it comes back, and this chat's can be another. It would look empty until it's there.
  const arrives = work && call !== 'visit' ? session.browser.onTheWay.get(work.page) : undefined;
  if (arrives) await withTimeout(arrives, COME_BACK_MS).catch(() => {});
  const closed = !!work?.page.isClosed();
  if (closed && call === 'refs') throw tabClosed();
  const lookAt = (page: Page) => { assertAgentMayRead(tabOf(page), caller); return lend(session, name, page); };
  const { shown } = session;
  if (call === 'look' && shown && !shown.page.isClosed() && shown.page !== work?.page && (!shown.chat || shown.chat === chat) && shown.at > (work?.at ?? 0) && (caller.lastMessageAt?.() ?? 0) > shown.at) {
    const looking = lookAt(shown.page);
    // They're asking about that page, so it stays up, though the chat opened it once.
    looking.own.delete(shown.page);
    return looking;
  }
  if (work && !closed && call !== 'visit') return work;
  if (call !== 'visit') {
    const back = work && openerOf(session, work.page);
    if (back) return lookAt(back);
    const front = await frontPage(session);
    // One that had a tab of its own doesn't end up in another chat's.
    return work && isSomeones(session, front) ? moveTo(session, name, await newTab(session)) : lookAt(front);
  }
  const stays = !!work && staysUp(work);
  if (work && !closed && !stays && !isShared(session, work)) return moveTo(session, name, work.page);
  const spare = [session.front, ...openPages(session)].find((page) => !page.isClosed() && isSpare(session, page));
  // It goes on seeing pages the way it asked to.
  const looks = stays ? looksOf(work.page) : undefined;
  const next = moveTo(session, name, spare ?? (await newChatTab(session)));
  if (looks) await setLooks(session, next.page, looks);
  return next;
}

/** Whether it only looks at the page it's on. An empty tab is anyone's. */
const isBorrowed = ({ session, page, own }: ChatWork) => !own.has(page) && !isBlankPage(addressOf(session, page));

/** Whether another page never loads over the one it's on. When the person has it, the call waits for them instead. */
export const staysUp = (work: ChatWork) => isBorrowed(work) || (personFilledIn(tabOf(work.page)) && !personHolds(tabOf(work.page)));

/** The person put something in this page. Kept with the tab, since Ri can start again while the page stays as it is. */
export function filledIn({ browser }: BrowserSession, page: Page): void {
  const noted = personFilledIn(tabOf(page));
  personFills(tabOf(page));
  if (!noted) keepTabs(browser);
}

/** They gave it back, and what they filled in is the agent's to go on from. */
export const handedBack = ({ browser }: BrowserSession): void => keepTabs(browser);

const isSomeones = (session: BrowserSession, page: Page) => [...session.works.values()].some((work) => work.page === page);

const isShared = (session: BrowserSession, work: ChatWork) => [...session.works.values()].some((other) => other !== work && other.page === work.page);

/** An empty tab that nobody is doing anything in. */
const isSpare = (session: BrowserSession, page: Page) =>
  isBlankPage(addressOf(session, page)) && !session.openers.has(page) && !personIsAt(tabOf(page)) && !isSomeones(session, page);

/**
 * Chats leave their tabs open, and those add up. The one used longest ago makes
 * room, unless someone is looking at it. Never one that may hold what a person
 * wrote: a tab they opened, or were the last to use.
 */
async function newChatTab(session: BrowserSession): Promise<Page> {
  const open = openPages(session);
  const left = [...session.works.values()]
    .filter((work) => open.includes(work.page) && !work.step && !staysUp(work) && !personWasLast(tabOf(work.page)) && !tabControl(tabOf(work.page)).requestId && Date.now() - work.at > LEFT_MS && !session.view?.shows(work.page) && work.page !== session.front && !isShared(session, work) && !personIsAt(tabOf(work.page)))
    .sort((a, b) => a.at - b.at);
  for (const work of left.slice(0, Math.max(0, open.length + 1 - mostTabs(session.id)))) await withTimeout(work.page.close(), CLOSE_MS).catch(() => {});
  return newTab(session);
}

/** Put a chat on a tab that's its own from here on. */
export function moveTo(session: BrowserSession, chat: string | null, page: Page): ChatWork {
  const work = lend(session, chat, page);
  work.own.add(page);
  return work;
}

/**
 * Put a chat on a tab, whoever's it is. It has the next address it opens in a
 * tab of its own, unless it opened this one. Screens that were following it
 * come along.
 */
export function lend(session: BrowserSession, chat: string | null, page: Page): ChatWork {
  const name = chat ?? '';
  const work = session.works.get(name) ?? newWork(session, name, page);
  const from = session.works.has(name) && work.page !== page ? work.page : null;
  const moved = !session.works.has(name) || from !== null;
  session.works.set(name, work);
  work.page = page;
  if (!moved) return work;
  work.marks.clear();
  comeForward(session, page);
  keepTabs(session.browser);
  tellWatchers(name);
  if (session.view) session.view.chatMoved(name, from, page);
  else session.front = page;
  return work;
}

export const tabClosed = () => new ActionError('conflict', 'The tab you were using was closed, so nothing was done.', 'Read the page again to see which one is open now.');

/** The chat's tab, to do something in. What it's about to do was meant for that one alone. */
export function pageNow(work: ChatWork): Page {
  if (work.page.isClosed()) throw tabClosed();
  assertMayShow(work.page.url(), ownAddresses());
  return work.page;
}

/** The same, to see what a step did. A window that closed by itself leads back to the tab it was opened from. */
export async function pageAfter(work: ChatWork, details?: unknown): Promise<Page> {
  if (work.page.isClosed()) {
    const back = openerOf(work.session, work.page);
    if (!back) throw new ActionError('conflict', 'The tab closed, so there\'s nothing to show.', 'What you did last may have closed it. Read the page to go on in another one.', details);
    await goOnIn(work, back);
  }
  assertMayShow(work.page.url(), ownAddresses());
  return work.page;
}

/** The step goes on in another tab, unless the person has that one. */
export async function goOnIn(work: ChatWork, page: Page): Promise<void> {
  await work.step?.turn?.join(tabOf(page));
  lend(work.session, work.chat, page);
}

/** The step goes on in a new tab of the chat's own, and the page it was on stays as it is. */
export async function leaveItUp(work: ChatWork): Promise<void> {
  const looks = looksOf(work.page);
  const page = await newTab(work.session);
  await goOnIn(work, page);
  work.own.add(page);
  if (looks) await setLooks(work.session, page, looks);
}

/** A chat's step: what its tab opens, asks or downloads meanwhile is the step's. */
export async function inStep<T>(work: ChatWork, step: () => Promise<T>, turn?: AgentTurn): Promise<T> {
  // Part of the one it's in. One left behind on a page that's stuck may still be there, and this isn't part of that.
  if (work.step && (!turn || turn === work.step.turn)) return step();
  const mine: Step = { turn, opened: [] };
  work.step = mine;
  tellWatchers(work.chat);
  try {
    await putOnLooks(work.page).catch(() => { /* the step says what's wrong with the page */ });
    return await step();
  }
  finally {
    if (work.step === mine) {
      work.step = null;
      work.at = Date.now();
      // Whoever opens the Browser next sees what was done last.
      if (!work.session.view && !work.page.isClosed() && work.session.front !== work.page) work.session.front = work.page;
    }
  }
}

const tellWatchers = (chat: string, at?: PointedAt) => { for (const changed of watching.get(chat) ?? []) changed(at); };

/** Whether anyone would see where the agent is on a page. */
export const isWatched = (work: ChatWork, page: Page) => !!work.session.view?.shows(page) || watching.has(work.chat);

/** Show them. */
export function pointAt(work: ChatWork, page: Page, at: PointedAt): void {
  if (work.session.view?.shows(page)) work.session.view.pointed(page, at);
  tellWatchers(work.chat, at);
}

/** Hear each time a chat takes a step, goes to another tab, or points at something. */
export function watchWork(chat: string, changed: (at?: PointedAt) => void): () => void {
  const others = watching.get(chat) ?? new Set();
  watching.set(chat, others.add(changed));
  return () => { others.delete(changed); if (!others.size && watching.get(chat) === others) watching.delete(chat); };
}

/** Whether there's something to go back to there: a chat's tab, or a page anyone left open. Never opens it to find out. */
export function hasTabsOpen(id: string): boolean {
  const session = sessions.get(id);
  return !!session && ([...session.works.keys()].some(Boolean) || openPages(session).some((page) => !isBlankPage(addressOf(session, page))));
}

/** Where a chat works now, in whichever browser it last did. */
export function workOf(chat: string): ChatWork | null {
  const all = [...sessions.values()].flatMap((session) => session.works.get(chat) ?? []);
  return all.sort((a, b) => Number(!!b.step) - Number(!!a.step) || b.at - a.at)[0] ?? null;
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
  const configured = getIdleCloseMs();
  const idleMs = configured > 0 && session.id === INCOGNITO ? Math.max(configured, INCOGNITO_IDLE_MS) : configured;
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
  if (agentRunsIn(session.id) || opening.has(session.id)) return touchSession(session);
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
    if (alive && profile !== INCOGNITO && others.every((page) => page.isClosed())) await writeTabs(profile, readTabs(profile).tabs, true).catch(() => {});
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

/** Ones the person has to themselves are listed without saying what's in them. */
export async function listTabs(session: BrowserSession, chat: string | null = null): Promise<TabInfo[]> {
  const pages = openPages(session);
  const mine = session.works.get(chat ?? '')?.page ?? session.front;
  return Promise.all(
    pages.map(async (p, index) => {
      const tab = tabOf(p);
      if (personHolds(tab)) return { index, url: '', title: '', active: p === mine, inUse: 'a person' };
      return {
        index,
        url: p.url(),
        // A busy page can take forever to answer, and it's only a name.
        title: await withTimeout(p.title(), LIVENESS_PING_MS).catch(() => ''),
        active: p === mine,
        ...(usedByAnotherChat(tab, chat) ? { inUse: 'another chat' } : {}),
      };
    }),
  );
}

/** A chat closes one. If it was on it, it goes back to where that was opened from, or has none until its next call. */
export async function closeTab(session: BrowserSession, page: Page, chat: string | null): Promise<void> {
  const back = openerOf(session, page);
  // Closing the last one can close the browser.
  if (openPages(session).length < 2) await newTab(session);
  await page.close();
  if (back && session.works.get(chat ?? '')?.page === page) lend(session, chat, back);
}

export function tabAt(session: BrowserSession, index: number): Page {
  const page = openPages(session)[index];
  if (!page) throw new ActionError('invalid_params', `No open tab at index ${index}.`);
  return page;
}

// ─── Downloads + marks ──────────────────────────────────────────────────────

/** Downloads captured since the last time this was called for the chat. */
export function drainNewDownloads(work: ChatWork): Attachment[] {
  const fresh = work.capturedDownloads.slice(work.reportedDownloads);
  work.reportedDownloads = work.capturedDownloads.length;
  return fresh;
}

/**
 * Wait until every download that had started as of `targetStarted` has finished
 * saving, bounded by a timeout. Used by act after an interaction that kicked
 * off a download, so the download shows up in that action's result.
 */
export async function settleDownloads(
  work: ChatWork,
  targetStarted: number,
  timeoutMs = 15_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (work.downloadsSettled < targetStarted && Date.now() < deadline) {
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
export function setMarks(work: ChatWork, marks: Mark[]): void {
  work.marks = new Map(marks.map((m) => [m.mark, m]));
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
