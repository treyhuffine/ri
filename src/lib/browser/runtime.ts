/**
 * In-process session registry for the agent browser.
 *
 * Actions are separate calls, but within one Ri server (or one CLI process)
 * they share this module singleton. A session caches the CDP connection and the
 * per-session state that has to survive between calls: the active tab,
 * idempotency results, the last set-of-marks map, captured downloads, dialog
 * policy, and an idle-close timer.
 *
 * The browser process itself is not owned here (see session.ts). We cache the
 * connection, track tabs, and transparently reconnect if it drops.
 */

import { randomUUID } from 'node:crypto';
import type { CDPSession, Dialog, FileChooser, Page, Request } from 'playwright-core';
import type { Attachment } from '@/db/types';
import { ActionError } from '@/lib/actions/types';
import { getIdleCloseMs } from './config';
import type { AgentBrowser, OpenOptions } from './session';
import { browserClosed, openOrConnect, closeBrowser, frontTabId, isRunningHidden } from './session';
import { closeCaptureToPages } from './sound';
import type { Mark } from './read';
import type { SnapshotBaseline } from './snapshot';
import type { BrowserViewChooser } from './viewer-contract';
import { processState } from '@/lib/process-state';
import { agentIsRunning, personWasLast } from './control';
import { watchDownloads, type BrowserDownloads } from './downloads';
import { flushBrowserHistory, recordBrowserVisit } from './history';
import { pageMoved, settleSignIns, shareSignIns } from './sign-ins/home';
import { HIDDEN_PAGE, type HiddenPage } from './sign-ins/jar';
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
  /** The page whose click by the person opened this tab, unless they asked for it behind. */
  clickedFrom: (tabId: string) => Page | null;
  /** A download got further. */
  downloading: () => void;
}

export interface BrowserSession {
  id: string;
  profile?: string;
  agent: AgentBrowser;
  /** It has no window on the Home. */
  hidden: boolean;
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
  /** Everything downloaded here since it was opened. */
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
  /** Where sites are visited unseen, to read or place a sign-in (`sign-ins/home.ts`). Never a tab. */
  hiddenPage?: HiddenPage;
  /** That page, in browsers where Playwright sees it. */
  untabbed: WeakSet<Page>;
  /** The live view showing this browser, if one is open. */
  view?: SessionView;
  dialogs: DialogRecord[];
  dialogsSeen: number;
  /** Auto-close-on-idle timer. */
  idleTimer?: ReturnType<typeof setTimeout>;
  /** Tabs whose site has been asked for a page and hasn't answered. They can't answer Ri meanwhile either. */
  waiting: WeakSet<Page>;
  /** Pages we have already wired download + dialog handlers onto. */
  attached: WeakSet<Page>;
  /** Per tab, the last snapshot the agent saw, so an act can say what is new. */
  baselines: WeakMap<Page, SnapshotBaseline>;
}

interface Opening {
  work: Promise<BrowserSession>;
  /** The browser was closed before this got anywhere. */
  closed: boolean;
}

// One per process: agents drive the browser over MCP, and the app reads its tabs over tRPC.
const sessions = processState('browser.sessions', () => new Map<string, BrowserSession>());
/** Connections being made, so a view and an agent never start the same browser twice. */
const opening = processState('browser.opening', () => new Map<string, Opening>());
/** Browsers being closed, so nothing starts one while it's stopped. */
const closing = processState('browser.closing', () => new Map<string, Promise<{ closed: boolean }>>());
const targetIds = processState('browser.target-ids', () => new WeakMap<Page, Promise<string>>());

/** An agent never closes its tabs, and a browser reopens the ones it had. Keep the latest. */
const REOPENED_TABS = 10;

function sessionKey(opts: OpenOptions & { session?: string }): string {
  // A profile is the browser identity (its own cookie jar). It is the primary
  // key; `session` is a legacy alias. Default profile is `agent`.
  return opts.profile ?? opts.session ?? 'agent';
}

/** Downloads belong to the browser, whichever tab they came from. */
function followDownloads(session: BrowserSession): Promise<BrowserDownloads> {
  return watchDownloads(session.agent.browser, session.id, {
    mine: () => personWasLast(session.id),
    // One the person started is theirs. The next agent call has nothing to say about it.
    started: ({ mine }) => { if (!mine) session.downloadsStarted++; session.view?.downloading(); },
    ended: ({ mine, file }) => {
      if (!mine) { if (file) session.capturedDownloads.push(file); session.downloadsSettled++; }
      session.view?.downloading();
    },
    progress: () => session.view?.downloading(),
  }, session.downloads.list);
}

/**
 * Wire dialog handlers onto a page. Attached to every tab (current and future
 * via the context 'page' event) so they work no matter which tab is active.
 * Idempotent per page.
 */
function attachPageHandlers(session: BrowserSession, page: Page): void {
  if (session.attached.has(page)) return;
  session.attached.add(page);

  const visit = async () => {
    const url = page.url();
    recordBrowserVisit(session.id, url, '');
    const title = await titleOf(session, page).catch(() => '');
    if (title && page.url() === url) recordBrowserVisit(session.id, url, title);
  };
  page.on('framenavigated', (frame) => {
    if (frame !== page.mainFrame()) return;
    recordBrowserVisit(session.id, page.url(), '');
    pageMoved(session, page);
  });
  page.on('domcontentloaded', () => void visit());

  const asksForPage = (request: Request) => request.isNavigationRequest() && request.frame() === page.mainFrame();
  page.on('request', (request) => { if (asksForPage(request)) session.waiting.add(page); });
  page.on('response', (response) => { if (asksForPage(response.request())) session.waiting.delete(page); });
  page.on('requestfailed', (request) => { if (asksForPage(request)) session.waiting.delete(page); });

  page.on('close', () => session.view?.changed());

  page.on('dialog', async (dialog) => {
    const type = dialog.type();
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

/** How long a cached session's CDP channel gets to answer before we treat it as
 * dead and reconnect. Only ever paid in full on a wedged/half-dead transport. */
const LIVENESS_PING_MS = 2_000;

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

async function isLive(session: BrowserSession): Promise<boolean> {
  if (!session.agent.browser.isConnected()) return false;
  const hasOpenTab =
    !session.activePage.isClosed() || openPages(session).some((p) => !p.isClosed());
  if (!hasOpenTab) return false;
  // isConnected() only reflects what the transport object believes; it lags a
  // browser that has died or wedged. Confirm the CDP channel actually answers
  // under a short deadline before handing the cached session back, otherwise the
  // next read/act call gets dispatched into a half-dead transport and hangs.
  return respondsWithin(session.agent.context.cookies(), LIVENESS_PING_MS);
}

/** Answer a box the person left open, before anything else can use the page. */
export async function answerDialog(session: BrowserSession, accept: boolean, text?: string): Promise<void> {
  const dialog = session.pendingDialog?.dialog;
  session.pendingDialog = undefined;
  if (dialog) await (accept ? dialog.accept(text) : dialog.dismiss()).catch(() => { /* the page went away with it */ });
}

/** Read without Playwright, which counts as a click to the page: it could open a tab every time one loads. */
async function titleOf(session: BrowserSession, page: Page): Promise<string> {
  const cdp = await session.agent.context.newCDPSession(page);
  try { return String((await cdp.send('Runtime.evaluate', { expression: 'document.title', returnByValue: true })).result.value ?? ''); }
  finally { void cdp.detach().catch(() => {}); }
}

/** DevTools' id for a tab. It names the tab for as long as it's open, across reconnects. */
export function targetIdOf(session: BrowserSession, page: Page): Promise<string> {
  let id = targetIds.get(page);
  if (!id) {
    id = (async () => {
      const cdp = await session.agent.context.newCDPSession(page);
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
  const next = { closed: false } as Opening;
  next.work = openUnlessClosed(key, opts, next).finally(() => { if (opening.get(key) === next) opening.delete(key); });
  opening.set(key, next);
  return next.work;
}

/** Closing it is why anything goes wrong from then on, so that's what whoever asked is told. */
async function openUnlessClosed(key: string, opts: OpenOptions, own: Opening): Promise<BrowserSession> {
  try {
    const session = await openSession(key, { ...opts, closed: () => own.closed });
    if (!own.closed) return session;
  } catch (error) {
    if (!own.closed) throw error;
  }
  throw browserClosed();
}

async function openSession(key: string, opts: OpenOptions): Promise<BrowserSession> {
  // What's closing it would stop a new one too, so that comes after.
  await closing.get(key)?.catch(() => {});
  const existing = sessions.get(key);
  if (existing && (await isLive(existing))) {
    touchSession(existing);
    return existing;
  }

  const agent = await openOrConnect({ ...opts, profile: key });
  const session: BrowserSession =
    existing ??
    ({
      id: key,
      profile: key,
      agent,
      hidden: false,
      activePage: agent.page,
      agentPages: new Map(),
      openers: new WeakMap<Page, Page>(),
      appliedKeys: new Map(),
      marks: new Map(),
      downloads: { list: [], cancel: async () => {}, clear: () => {} },
      capturedDownloads: [],
      reportedDownloads: 0,
      downloadsStarted: 0,
      downloadsSettled: 0,
      dialogPolicy: 'dismiss',
      dialogs: [],
      dialogsSeen: 0,
      waiting: new WeakSet<Page>(),
      attached: new WeakSet<Page>(),
      untabbed: new WeakSet<Page>(),
      baselines: new WeakMap<Page, SnapshotBaseline>(),
    } satisfies BrowserSession);

  // On reconnect, rebind to the fresh browser.
  session.agent = agent;
  session.attached = new WeakSet<Page>();
  session.pendingDialog = undefined;
  session.chooser = undefined;
  session.drop = undefined;
  session.hiddenPage = undefined;
  session.agentPages.clear();
  sessions.set(key, session);
  try {
    session.downloads = await followDownloads(session);
    session.hidden = (await isRunningHidden(key)) ?? false;
    if (session.hidden) await closeCaptureToPages(agent.context);
    if (agent.launched) {
      // What was sent to pages long gone.
      void sweepUploads().catch(() => {});
      const old = openPages(session).slice(0, -REOPENED_TABS);
      await Promise.all(old.map((page) => page.close().catch(() => {})));
    }
    session.activePage = (await frontPage(session)) ?? openPages(session)[0] ?? agent.page;

    for (const p of openPages(session)) attachPageHandlers(session, p);
    agent.context.on('page', (p) => {
      if (session.agent !== agent) return;
      if (p.url() === HIDDEN_PAGE) { session.untabbed.add(p); return; }
      attachPageHandlers(session, p);
      void opened(session, p).finally(() => session.view?.changed());
    });
  } finally {
    // Listened to first, so a tab that waits is known to.
    agent.askAgain();
  }

  touchSession(session);
  // Before anyone uses it, so a page they signed in to elsewhere opens signed in.
  await shareSignIns(session, agent.launched).catch((error) => console.warn('[browser] Sign-ins could not be shared:', error instanceof Error ? error.message : error));
  return session;
}

/** The browser, if it's open. Nothing is opened to find out. */
export const sessionIfOpen = (id: string): BrowserSession | undefined => sessions.get(id);

/** Every tab, in the order the browser has them. */
export function openPages(session: BrowserSession): Page[] {
  return session.agent.context.pages().filter((page) => !session.untabbed.has(page) && page.url() !== HIDDEN_PAGE);
}

/** A tab a page opened. When that's what the person just did, such as a sign-in popup, it's what they want to see. */
async function opened(session: BrowserSession, page: Page): Promise<void> {
  const tabId = await targetIdOf(session, page).catch(() => null);
  const from = (tabId && session.view?.clickedFrom(tabId)) || null;
  // A link that hides where it came from has no opener.
  const opener = (await page.opener().catch(() => null)) ?? from;
  if (!opener || opener === page) return;
  session.openers.set(page, opener);
  if (opener === from && session.activePage === from && !page.isClosed() && !agentIsRunning(session.id)) session.activePage = page;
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

async function frontPage(session: BrowserSession): Promise<Page | undefined> {
  const front = await frontTabId(session.id);
  if (!front) return undefined;
  const pages = openPages(session);
  const ids = await Promise.all(pages.map((page) => withTimeout(targetIdOf(session, page), LIVENESS_PING_MS).catch(() => null)));
  return pages[ids.indexOf(front)];
}

/** The live active tab, opening one if every tab was closed. */
export async function getActivePage(session: BrowserSession): Promise<Page> {
  if (!session.activePage.isClosed()) return session.activePage;
  const live = openerOf(session, session.activePage) ?? openPages(session).find((p) => !p.isClosed());
  session.activePage = live ?? (await session.agent.context.newPage());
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

/** Reset the idle-close timer. Called on every session use. */
export function touchSession(session: BrowserSession): void {
  if (session.idleTimer) clearTimeout(session.idleTimer);
  session.idleTimer = undefined;
  // Someone is looking at it.
  if (session.view) return;
  const idleMs = getIdleCloseMs();
  if (idleMs <= 0) {
    session.idleTimer = undefined;
    return;
  }
  session.idleTimer = setTimeout(() => {
    void closeIdle(session);
  }, idleMs);
  // Never let the idle timer hold the process open.
  session.idleTimer.unref?.();
}

async function closeIdle(session: BrowserSession): Promise<void> {
  // Someone is using it, or about to.
  if (agentIsRunning(session.id) || opening.has(session.id)) return touchSession(session);
  await stopBrowser(session.id).catch(() => { /* best-effort */ });
}

/**
 * Close a browser cleanly enough that its tabs come back next time. Whoever was
 * still opening it is told it was closed. Whoever wants it from now on waits
 * until it's gone, then gets a new one.
 */
export function stopBrowser(id: string): Promise<{ closed: boolean }> {
  const pending = closing.get(id);
  if (pending) return pending;
  const before = opening.get(id);
  if (before) before.closed = true;
  const work = (async () => {
    await Promise.all([flushBrowserHistory(id), settleSignIns(id)]);
    const result = await closeBrowser(id);
    await before?.work.catch(() => {});
    forgetSession(id);
    return result;
  })().finally(() => closing.delete(id));
  closing.set(id, work);
  return work;
}

export function isClosing(id: string): boolean {
  return closing.has(id);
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
  const page = await session.agent.context.newPage();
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

/** Forget a session after its browser is closed. */
export function forgetSession(id = 'agent'): void {
  const session = sessions.get(id);
  if (session?.idleTimer) clearTimeout(session.idleTimer);
  sessions.delete(id);
  session?.view?.changed();
}
