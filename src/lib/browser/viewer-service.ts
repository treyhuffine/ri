/**
 * The live Browser view: one room per browser, however many screens show it.
 *
 * It holds its own DevTools connection to the tab in front and never waits on
 * the page. A site can be slow, frozen or showing a box, and the view keeps
 * its tabs, its address bar and its way out. Only the browser itself closing
 * ends a room.
 */
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import type { CDPSession, FileChooser, Page } from 'playwright-core';
import { ActionError } from '@/lib/actions/types';
import { perfScope } from '@/lib/perf/recorder';
import { processState } from '@/lib/process-state';
import { browserAddress, isBlankPage } from './address';
import { getHeadlessDefault, isBrowserEnabled, requireBrowser } from './config';
import { agentIsRunning, answerBrowserRequest, askPerson, browserControl, dismissBrowserRequest, handBackBrowser, personInput, personWasLast, takeBrowser, watchBrowserControl } from './control';
import { agentName, readBrowserRequest } from './hand-back';
import { clearBrowserHistory, listBrowserHistory, type BrowserHistoryEntry } from './history';
import { browserFor, browserIdentity, listBrowserIdentities, type BrowserIdentity } from './profiles';
import { answerDialog, getActivePage, getSession, isClosing, openerOf, openPages, targetIdOf, touchSession, type BrowserSession, type SessionView } from './runtime';
import { isBrowserOpen } from './session';
import { signedInSite, isLent, lendSignIn, takeBackSignIn } from './sign-ins/home';
import { ensureRecord } from './sign-ins/record';
import { listenToPage, type PageSound, type SoundPackets } from './sound';
import { addUpload, discardUpload, uploadedFiles } from './uploads';
import { readPageIcon } from './viewer-icon';
import { keyEvent, modifiersFor, opensBehind } from './viewer-keys';
import type { BrowserRequestView } from './request-events';
import { CHOOSE_FROM_LIST, findList, findUnder, PLACE_IN, PLACE_NOW, READ_LIST, READ_SELECTION, READ_SPOTS } from './viewer-page';
import { isPictureOf } from './picture-size';
import type {
  BrowserViewCapture, BrowserViewCommand, BrowserViewEvent, BrowserViewFrame, BrowserViewInput, BrowserViewList, BrowserViewPicture,
  BrowserViewPoint, BrowserViewSize, BrowserViewSpot, BrowserViewState, BrowserViewTarget,
} from './viewer-contract';

const TICK_MS = 1_000;
/** Sends of 60 ms each, so three seconds. */
const MOST_HEARD = 50;
/** A page that hasn't answered for this long is stuck, not just working. */
const BUSY_MS = 4_000;
/** A page that isn't changing sends no picture of its own accord. */
const FIRST_PICTURE_MS = 350;
/** How long anything waits for the page to take the input before it. */
const TAKEN_MS = 500;
/** A page may open a tab this long after a click on it, as browsers have it. */
const CLICKED_MS = 5_000;
/** Long enough for the page to be at its size again. */
const RETAKE_MS = 200;
/** A page that sent nothing for this long is at rest. Longer than a caret takes to blink. */
const QUIET_MS = 700;
/** How far apart looking again gets, on a page that never looks the same twice or sends no picture at all. */
const MOST_QUIET_MS = 8_000;
/** The person's clicks wait for a sharp picture, so it can't take long. */
const SHOT_MS = 2_500;
/** The window can change size a few times in a row, and each loses the one being taken. */
const SHOTS = 5;
/** A sharp picture waits this long for an agent's step to end. */
const AGENT_STEP_MS = 30_000;
/** Wide enough that sites lay out for a desktop, so an agent can work at the person's size. */
const DESKTOP = { width: 1000, height: 600 };
const HOME_IS_MAC = os.platform() === 'darwin';

interface Viewer {
  id: string;
  keyId: string;
  mac: boolean;
  size: BrowserViewSize;
  room: Room;
  authorize: () => void;
  wake: () => void;
  state: BrowserViewState | null;
  frame: BrowserViewFrame | null;
  /** What to play here, oldest first. `none`: this device can't. */
  sound: 'on' | 'muted' | 'none';
  heard: SoundPackets[];
  /** Pictures sent and not yet drawn, with when they left. */
  sent: Map<number, number>;
  roundTrip: number;
  failure?: Error;
}

/** The tab in front, and the view's own connection to it. */
interface Front {
  page: Page;
  tabId: string;
  cdp: CDPSession;
  /** The size it was given, or null while it has the browser's own. */
  size: BrowserViewSize | null;
  loading: boolean;
  crashed: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  last: BrowserViewFrame | null;
  asked: number | null;
  timer: ReturnType<typeof setTimeout> | null;
  /** When to look again, until what's on the screen is how the page is. */
  again: { timer: ReturnType<typeof setTimeout>; at: number } | null;
  /** The next picture is from looking again. */
  checking: boolean;
  /** The sharp picture being taken. */
  shot: Promise<Shot | null> | null;
  /** Give up on it, since the window changed size. Chromium may still be taking it, until `taking` ends. */
  cut: () => void;
  wasCut: boolean;
  taking: Promise<unknown>;
  /** The last click, until the page has taken it. */
  click: Promise<unknown> | null;
  /** The last input sent, answered once the page has taken it. */
  sent: Promise<unknown>;
  /** What the person did that has to wait for either, in order. */
  held: Held[];
  /** The dropdown whose choices they're looking at. */
  list: { id: string; element: string } | null;
  stopChoosing: () => void;
}

interface Held { event: BrowserViewInput; mac: boolean }

interface Shot { data: string; width: number; height: number; spots: BrowserViewSpot[] }

interface Room {
  identity: BrowserIdentity;
  session: BrowserSession;
  /** Speaks to the browser rather than a page. */
  browserCdp: CDPSession;
  view: SessionView;
  viewers: Set<Viewer>;
  /** Whose screen the page is sized for: the last one used. */
  driver: Viewer | null;
  front: Front | null;
  tabs: Array<{ id: string; page: Page }>;
  titles: Map<string, { title: string; url: string }>;
  icons: Map<string, string | null>;
  iconOf: Map<string, string>;
  published: string;
  state: BrowserViewState | null;
  frameId: number;
  buttons: number;
  /** When the person last clicked or pressed a key on the page in front. Zero once it goes somewhere else. */
  clickedAt: number;
  /** Tabs that click opened, and the page it was on. Noted at once: a slow site's tab is ready much later. */
  opened: Map<string, Page>;
  /** The pages being listened to. Null for one that can't be. */
  sounds: Map<Page, PageSound | null>;
  keys: Map<string, Extract<BrowserViewInput, { kind: 'key' }> & { mac: boolean }>;
  timer: ReturnType<typeof setInterval> | null;
  stopWatching: () => void;
  syncing: Promise<void> | null;
  stale: boolean;
  closed: boolean;
}

const rooms = processState('browser.view-rooms', () => new Map<string, Promise<Room>>());
const viewers = processState('browser.viewers', () => new Map<string, Viewer>());

async function within<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([work, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(`No answer in ${ms}ms`)), ms); })]);
  } finally { clearTimeout(timer); }
}

/** Tell the page something. Rarely worth waiting for: a stuck page answers late or never. */
function tell(front: Front, method: Parameters<CDPSession['send']>[0], params?: object): Promise<unknown> {
  return (front.cdp.send as (method: string, params?: object) => Promise<unknown>)(method, params).catch(() => { /* the tab went away */ });
}

// ── The room ────────────────────────────────────────────────────────────────

async function openRoom(identity: BrowserIdentity): Promise<Room> {
  const session = await getSession({ profile: identity.profile, headless: getHeadlessDefault() });
  const { browser } = session.agent;
  const room: Room = {
    identity, session, browserCdp: await browser.newBrowserCDPSession(), view: { changed: () => void sync(room), clickedFrom: tabId => room.opened.get(tabId) ?? null, downloading: () => publish(room) }, viewers: new Set(), driver: null, front: null, tabs: [],
    titles: new Map(), icons: new Map(), iconOf: new Map(), published: '', state: null, frameId: 0, buttons: 0, clickedAt: 0, opened: new Map(), sounds: new Map(), keys: new Map(),
    timer: null, stopWatching: () => {}, syncing: null, stale: false, closed: false,
  };
  session.view = room.view;
  touchSession(session);
  room.stopWatching = watchBrowserControl(identity.profile, { changed: room.view.changed, prepare: () => letAgentUse(room) });
  browser.once('disconnected', () => void lost(room));
  room.browserCdp.on('Target.targetCreated', ({ targetInfo: { targetId, type } }) => {
    if (type === 'page' && room.front && Date.now() - room.clickedAt < CLICKED_MS && personWasLast(identity.profile)) room.opened.set(targetId, room.front.page);
  });
  room.browserCdp.on('Target.targetDestroyed', ({ targetId }) => { room.opened.delete(targetId); });
  await room.browserCdp.send('Target.setDiscoverTargets', { discover: true });
  room.timer = setInterval(() => perfScope('timer:browser-view', () => tick(room)), TICK_MS);
  room.timer.unref?.();
  await sync(room);
  return room;
}

/** Names come from the browser, so a page that can't answer still has one. It has to be asked. */
async function readTitles(room: Room): Promise<void> {
  const { targetInfos } = await room.browserCdp.send('Target.getTargets');
  room.titles = new Map(targetInfos.filter(info => info.type === 'page').map(({ targetId, title, url }) => [targetId, { title, url }]));
  for (const tabId of room.iconOf.keys()) if (!room.titles.has(tabId)) room.iconOf.delete(tabId);
  publish(room);
}

function tick(room: Room): void {
  for (const viewer of room.viewers) {
    try { viewer.authorize(); } catch (error) { fail(viewer, error); }
  }
  if (!isBrowserEnabled()) return closeRoom(room);
  const front = room.front;
  // A page that's still waiting for its site can't answer, and isn't stuck.
  if (front && !front.crashed && !room.session.pendingDialog && !room.session.waiting.has(front.page)) {
    if (front.asked === null) {
      front.asked = Date.now();
      const answered = () => { front.asked = null; };
      void front.cdp.send('Runtime.evaluate', { expression: 'navigator.userActivation?.hasBeenActive' }).then(({ result }) => { answered(); if (result.value === true) listen(room, front.page); }, answered);
    }
  } else if (front) front.asked = null;
  void sync(room);
}

/** Catch up with the browser. One at a time, and once more if something changed meanwhile. */
function sync(room: Room): Promise<void> {
  room.stale = true;
  room.syncing ??= (async () => {
    try {
      while (room.stale && !room.closed) { room.stale = false; await update(room); }
    } catch (error) {
      // The next tick tries again. A browser that went away ends the room on its own.
      if (!room.closed) console.warn('[browser] the view could not catch up:', error instanceof Error ? error.message : error);
    } finally { room.syncing = null; }
  })();
  return room.syncing;
}

async function update(room: Room): Promise<void> {
  const { session } = room;
  // Its tabs go first when it closes, and a new one would only be in the way.
  if (!session.agent.browser.isConnected() || isClosing(session.id)) return;
  const active = await getActivePage(session);
  const open = openPages(session).filter(page => !page.isClosed());
  const ids = await Promise.all(open.map(page => within(targetIdOf(session, page), 2_000).catch(() => null)));
  room.tabs = open.flatMap((page, index) => (ids[index] ? [{ id: ids[index], page }] : []));
  const front = room.tabs.find(tab => tab.page === active);
  if (front && room.front?.page !== front.page) await bringForward(room, front.page, front.id);
  resize(room);
  await within(readTitles(room), 2_000);
}

async function bringForward(room: Room, page: Page, tabId: string): Promise<void> {
  releaseInput(room);
  leave(room.front);
  room.front = null;
  const cdp = await within(room.session.agent.context.newCDPSession(page), 5_000);
  if (room.closed || page.isClosed()) { void cdp.detach().catch(() => {}); return; }
  const front: Front = {
    page, tabId, cdp, size: null, loading: room.session.waiting.has(page), crashed: false, canGoBack: false, canGoForward: false, last: null, asked: null, timer: null, again: null, checking: false, shot: null, cut: () => {}, wasCut: false, taking: Promise.resolve(), click: null, sent: Promise.resolve(), held: [], list: null,
    stopChoosing: () => {},
  };
  room.front = front;
  const mine = (frameId?: string) => room.front === front && (frameId === undefined || frameId === tabId);
  const loading = (on: boolean) => { front.loading = on; if (!on) { void readIcon(room, front); void sync(room); } readTrail(room, front); publish(room); };
  cdp.on('Page.screencastFrame', event => {
    // Chromium sends the next one only after this. A slow viewer skips pictures on its own side.
    tell(front, 'Page.screencastFrameAck', { sessionId: event.sessionId });
    if (!mine()) return;
    const width = Math.round(event.metadata.deviceWidth), height = Math.round(event.metadata.deviceHeight);
    const sized = (scale: number) => !front.size || (Math.round(front.size.width * scale) === width && Math.round(front.size.height * scale) === height);
    // A site that opens in a new process can start at the window's size, and the window changes size as Chromium's own bars come and go.
    if (front.shot) { if (!sized(1) && !sized(front.size!.scale)) front.cut(); return; }
    // It can be labelled with the new size and still be of the old one, which would look squashed.
    if (!sized(1) || !isPictureOf(event.data, { width, height })) {
      keepSize(front);
      if (!front.again || front.again.at > Date.now() + RETAKE_MS) lookAgain(room, front, RETAKE_MS);
      return;
    }
    const { checking } = front;
    const same = front.last?.data === event.data;
    front.checking = false;
    if (same && checking) return stopLooking(front);
    show(room, front, event.data, width, height);
    if (!same && !checking) lookAgain(room, front);
  });
  cdp.on('Page.frameStartedLoading', ({ frameId }) => { if (mine(frameId)) loading(true); });
  cdp.on('Page.frameStoppedLoading', ({ frameId }) => { if (mine(frameId)) loading(false); });
  cdp.on('Page.frameNavigated', ({ frame }) => { if (mine(frame.id)) { front.crashed = false; lookAgain(room, front); room.session.chooser = undefined; if (room.sounds.get(page) === null) room.sounds.delete(page); room.clickedAt = 0; readTrail(room, front); publish(room); } });
  cdp.on('Page.navigatedWithinDocument', ({ frameId }) => { if (mine(frameId)) { readTrail(room, front); publish(room); } });
  cdp.on('Page.javascriptDialogClosed', () => { if (mine()) { front.asked = null; room.session.pendingDialog = undefined; publish(room); } });
  cdp.on('Inspector.targetCrashed', () => { if (mine()) { front.crashed = true; publish(room); } });
  cdp.on('Inspector.targetReloadedAfterCrash', () => { if (mine()) { front.crashed = false; publish(room); } });
  // Only while someone has the page open here. On the Home's own screen the page opens the usual box.
  const choosing = (asked: FileChooser) => void offerFiles(room, front, asked).catch(() => { /* the page went away */ });
  page.on('filechooser', choosing);
  front.stopChoosing = () => { page.off('filechooser', choosing); };
  tell(front, 'Page.enable');
  tell(front, 'Inspector.enable');
  tell(front, 'Page.bringToFront');
  // A size set over an earlier connection outlives it, and only an override of our own can clear it.
  tell(front, 'Emulation.setDeviceMetricsOverride', { width: 1280, height: 879, deviceScaleFactor: 0, mobile: false });
  tell(front, 'Emulation.clearDeviceMetricsOverride');
  record(room, front);
  readTrail(room, front);
  void readIcon(room, front);
  const first = () => {
    if (!mine() || front.last) return;
    if (agentIsRunning(room.identity.profile)) front.timer = setTimeout(first, FIRST_PICTURE_MS);
    else void picture(room, front).then(shot => { if (shot && mine() && !front.last) show(room, front, shot.data, shot.width, shot.height); });
  };
  front.timer = setTimeout(first, FIRST_PICTURE_MS);
}

/**
 * Look once more when the page goes quiet, until that brings what's on the
 * screen already. A page at rest sends nothing of its own accord, and the last
 * picture isn't always how it is. When they start again just as Chromium swaps
 * in a page from another site, they stay with the page that was there before,
 * and nothing the new one does is ever seen. A page can also change once more
 * while it's getting back to its size.
 */
function lookAgain(room: Room, front: Front, ms = QUIET_MS): void {
  stopLooking(front);
  front.again = {
    at: Date.now() + ms,
    timer: setTimeout(() => {
      front.again = null;
      // The sharp one ends by starting them again.
      if (room.front !== front || front.shot) return;
      keepSize(front);
      record(room, front, Math.min(ms * 2, MOST_QUIET_MS));
      front.checking = true;
    }, ms),
  };
}

function stopLooking(front: Front): void {
  if (front.again) clearTimeout(front.again.timer);
  front.again = null;
}

function leave(front: Front | null): void {
  if (!front) return;
  if (front.timer) clearTimeout(front.timer);
  stopLooking(front);
  front.held = [];
  front.stopChoosing();
  if (front.size) tell(front, 'Emulation.clearDeviceMetricsOverride');
  tell(front, 'Page.stopScreencast');
  void front.cdp.detach().catch(() => {});
}

/**
 * Ordinary pictures are at CSS resolution, which is plenty while things move.
 * Always from a stop: one that's running only sends what changes from here on,
 * and what changed a moment ago would never show.
 */
function record(room: Room, front: Front, quiet = QUIET_MS): void {
  const { width, height } = front.size ?? { width: 2560, height: 1600 };
  tell(front, 'Page.stopScreencast');
  tell(front, 'Page.startScreencast', { format: 'jpeg', quality: 70, maxWidth: width, maxHeight: height, everyNthFrame: 1 });
  front.checking = false;
  lookAgain(room, front, quiet);
}

function show(room: Room, front: Front, data: string, width: number, height: number): void {
  if (!width || !height || data.length > 6_000_000) return;
  const frame: BrowserViewFrame = { id: ++room.frameId, tabId: front.tabId, data, width, height };
  front.last = frame;
  for (const viewer of room.viewers) { viewer.frame = frame; viewer.wake(); }
}

function readTrail(room: Room, front: Front): void {
  void front.cdp.send('Page.getNavigationHistory').then(({ currentIndex, entries }) => {
    // Every tab starts blank. That's not somewhere to go back to.
    front.canGoBack = entries.slice(0, currentIndex).some(entry => !isBlankPage(entry.url));
    front.canGoForward = currentIndex < entries.length - 1;
    publish(room);
  }).catch(() => {});
}

async function readIcon(room: Room, front: Front): Promise<void> {
  if (!/^https?:/.test(front.page.url())) return;
  const icon = await readPageIcon(front.cdp, front.tabId, room.icons).catch(() => null);
  if (icon) room.iconOf.set(front.tabId, icon);
  publish(room);
}

// ── Size ────────────────────────────────────────────────────────────────────

const sameSize = (a: BrowserViewSize | null, b: BrowserViewSize | null) => a?.width === b?.width && a?.height === b?.height && a?.scale === b?.scale;
const roomy = (size: BrowserViewSize | null) => !size || (size.width >= DESKTOP.width && size.height >= DESKTOP.height);

/**
 * The page fits the person's screen, except while an agent works in one too
 * small for it. Never under a click: the button they pressed on one device
 * would move before the click arrived, because the page was still another's size.
 */
function resize(room: Room): void {
  const { front, driver } = room;
  if (!front || !driver || room.buttons || front.held.length || front.click) return;
  const agent = browserControl(room.identity.profile).state === 'agent';
  const size = agent ? (roomy(front.size) ? front.size : null) : driver.size;
  if (!sameSize(size, front.size)) setSize(room, front, size);
}

function setSize(room: Room, front: Front, size: BrowserViewSize | null): void {
  front.size = size;
  if (size) keepSize(front);
  else tell(front, 'Emulation.clearDeviceMetricsOverride');
  record(room, front);
}

/** Costs nothing when the page already has it. */
function keepSize(front: Front): void {
  if (front.size) tell(front, 'Emulation.setDeviceMetricsOverride', { width: front.size.width, height: front.size.height, deviceScaleFactor: front.size.scale, mobile: false });
}

/** Called before each agent step: nothing of the person's is held down, and the page is a desktop's. */
async function letAgentUse(room: Room): Promise<void> {
  await room.front?.shot;
  releaseInput(room);
  const front = room.front;
  room.session.chooser = undefined;
  if (!front || roomy(front.size)) return;
  setSize(room, front, null);
  // One round trip, so the page has its size before the step. A stuck page has bigger problems.
  await within(front.cdp.send('Page.getLayoutMetrics'), 1_000).catch(() => {});
}

// ── Sound ───────────────────────────────────────────────────────────────────

const isPlaying = (room: Room) => [...room.sounds.values()].some(sound => sound?.playing());

/** Hear a page from when it's first used. One that's left for another tab plays on, as it would in any browser. */
function listen(room: Room, page: Page): void {
  // One with a window plays out of the Home itself.
  if (!room.session.hidden || room.sounds.has(page) || room.driver?.sound === 'none') return;
  const pending: PageSound = { playing: () => false, stop: () => {} };
  room.sounds.set(page, pending);
  const heard = (sound: SoundPackets) => {
    const { driver } = room;
    // On the screen it's being used from. Two of them side by side would echo.
    if (driver?.sound === 'on') {
      driver.heard.push(sound);
      // A connection this far behind plays what comes next instead.
      if (driver.heard.length > MOST_HEARD) driver.heard.splice(0, driver.heard.length - 5);
      driver.wake();
    }
    if (!room.state?.playing) publish(room);
  };
  // No time limit: on a busy computer it starts late, and nothing waits for it.
  void listenToPage(page, randomUUID(), heard, () => { room.sounds.delete(page); }).then(sound => {
    if (room.closed || room.sounds.get(page) !== pending) return sound.stop();
    room.sounds.set(page, sound);
  }, () => { if (room.sounds.get(page) === pending) room.sounds.set(page, null); });
}

// ── Telling the viewers ─────────────────────────────────────────────────────

function publish(room: Room): void {
  if (room.closed) return;
  const { front, session } = room;
  const { id: dialogId, dialog } = session.pendingDialog ?? {};
  const state: BrowserViewState = {
    profile: room.identity.profile,
    name: room.identity.name,
    tabs: room.tabs.filter(tab => !tab.page.isClosed()).map(({ id, page }) => {
      const known = room.titles.get(id);
      // A page that failed to load has Chromium's own address. The one it was meant for is the useful one.
      const url = page.url().startsWith('chrome-error:') ? known?.url ?? '' : page.url();
      const nowhere = isBlankPage(url);
      const blank = nowhere && !session.openers.has(page);
      // Chromium gives an untitled page its address as a title.
      const title = blank || known?.title === page.url() ? '' : known?.title ?? '';
      return { id, url: nowhere ? '' : url, title, icon: nowhere ? null : room.iconOf.get(id) ?? null, blank };
    }),
    activeTabId: front?.tabId ?? null,
    canGoBack: front?.canGoBack ?? false,
    canGoForward: front?.canGoForward ?? false,
    loading: front?.loading ?? false,
    page: front?.crashed ? 'crashed' : front && !dialog && isStuck(front) ? 'busy' : 'ready',
    dialog: dialog ? {
      id: dialogId!, type: dialog.type() as 'alert' | 'confirm' | 'prompt', message: dialog.message(), defaultValue: dialog.defaultValue(),
      site: siteName(dialog.page()?.url() ?? ''),
    } : null,
    chooser: front && session.chooser?.page === front.page ? session.chooser.shown : null,
    downloads: session.downloads.list.map(({ file, ...download }) => ({ ...download, fileName: file?.fileName ?? null, mimeType: file?.mimeType ?? null })),
    playing: isPlaying(room),
    control: browserControl(room.identity.profile),
    lent: !!front && isLent(room.identity.profile, front.page.url()),
  };
  const key = JSON.stringify(state);
  if (key === room.published) return;
  room.published = key;
  room.state = state;
  for (const viewer of room.viewers) { viewer.state = state; viewer.wake(); }
}

function siteName(url: string): string {
  try { return new URL(url).host.replace(/^www\./, ''); } catch { return ''; }
}

function fail(viewer: Viewer, error: unknown): void {
  viewer.failure = error instanceof Error ? error : new Error(String(error));
  viewer.wake();
}

/** The connection to the browser ended. Either it was closed, or only the connection dropped. */
async function lost(room: Room): Promise<void> {
  if (room.closed) return;
  // One that's closing can go on answering for a moment.
  if (!isClosing(room.identity.profile) && await isBrowserOpen(room.identity.profile).catch(() => false)) {
    for (const viewer of room.viewers) fail(viewer, new ActionError('conflict', 'Reconnecting to the browser.'));
  }
  closeRoom(room);
}

function closeRoom(room: Room): void {
  if (room.closed) return;
  room.closed = true;
  if (room.timer) clearInterval(room.timer);
  releaseInput(room);
  leave(room.front);
  room.front = null;
  for (const sound of room.sounds.values()) sound?.stop();
  room.sounds.clear();
  room.stopWatching();
  void room.browserCdp.detach().catch(() => {});
  if (room.session.view === room.view) room.session.view = undefined;
  if (room.session.agent.browser.isConnected()) touchSession(room.session);
  for (const viewer of room.viewers) viewer.wake();
}

// ── Viewers ─────────────────────────────────────────────────────────────────

async function join(identity: BrowserIdentity): Promise<Room> {
  for (;;) {
    let opening = rooms.get(identity.profile);
    if (!opening) {
      opening = openRoom(identity);
      rooms.set(identity.profile, opening);
      const forget = () => { if (rooms.get(identity.profile) === opening) rooms.delete(identity.profile); };
      opening.catch(forget);
    }
    const room = await opening;
    if (!room.closed) return room;
    if (rooms.get(identity.profile) === opening) rooms.delete(identity.profile);
  }
}

export async function* streamBrowserView(
  target: BrowserViewTarget & { size: BrowserViewSize; mac: boolean; sound: Viewer['sound'] }, keyId: string, authorize: () => void, signal?: AbortSignal,
): AsyncGenerator<BrowserViewEvent> {
  authorize();
  requireBrowser();
  const room = await join(browserFor(target));
  const viewer: Viewer = {
    id: randomUUID(), keyId, mac: target.mac, size: target.size, room, authorize, wake: () => {},
    state: room.state, frame: room.front?.last ?? null, sound: target.sound, heard: [], sent: new Map(), roundTrip: 0,
  };
  viewers.set(viewer.id, viewer);
  room.viewers.add(viewer);
  const wake = () => viewer.wake();
  signal?.addEventListener('abort', wake, { once: true });
  try {
    drive(viewer);
    while (!signal?.aborted) {
      authorize();
      if (viewer.failure) throw viewer.failure;
      if (room.closed) { yield { type: 'closed' }; return; }
      if (viewer.state) {
        const state = viewer.state;
        viewer.state = null;
        yield { type: 'state', viewerId: viewer.id, state };
      } else if (viewer.heard.length) yield { type: 'sound', sound: viewer.heard.shift()! };
      else if (viewer.frame && viewer.sent.size < (viewer.roundTrip < 300 ? 3 : 1)) {
        // The newest picture only. A slow connection sees fewer of them, never old ones.
        const frame = viewer.frame;
        viewer.frame = null;
        viewer.sent.set(frame.id, Date.now());
        yield { type: 'frame', frame };
      } else await new Promise<void>(resolve => { viewer.wake = resolve; });
    }
  } finally {
    signal?.removeEventListener('abort', wake);
    viewers.delete(viewer.id);
    room.viewers.delete(viewer);
    if (room.driver === viewer) {
      releaseInput(room);
      room.driver = [...room.viewers].at(-1) ?? null;
    }
    if (room.viewers.size) resize(room);
    else closeRoom(room);
  }
}

function viewerOf(viewerId: string, keyId: string): Viewer {
  const viewer = viewers.get(viewerId);
  if (!viewer || viewer.keyId !== keyId || viewer.room.closed) throw new ActionError('conflict', 'Reconnecting to the browser.');
  viewer.authorize();
  requireBrowser();
  return viewer;
}

/** The page takes the size of the screen it's being used on, once what was done there has landed. */
function drive(viewer: Viewer): void {
  setDriver(viewer);
  resize(viewer.room);
}

function setDriver(viewer: Viewer): void {
  const { room } = viewer;
  if (room.driver === viewer) return;
  releaseInput(room);
  room.driver = viewer;
}

export function resizeBrowserView(viewerId: string, keyId: string, size: BrowserViewSize): void {
  const viewer = viewerOf(viewerId, keyId);
  viewer.size = size;
  if (viewer.room.driver === viewer) resize(viewer.room);
}

export function muteBrowserView(viewerId: string, keyId: string, muted: boolean): void {
  const viewer = viewerOf(viewerId, keyId);
  if (viewer.sound !== 'none') viewer.sound = muted ? 'muted' : 'on';
}

export function acknowledgeBrowserFrame(viewerId: string, keyId: string, frameId: number): void {
  const viewer = viewerOf(viewerId, keyId);
  const sentAt = viewer.sent.get(frameId);
  if (sentAt === undefined) return;
  const took = Date.now() - sentAt;
  viewer.roundTrip = viewer.roundTrip ? viewer.roundTrip * 0.7 + took * 0.3 : took;
  for (const id of viewer.sent.keys()) if (id <= frameId) viewer.sent.delete(id);
  viewer.wake();
}

// ── Input ───────────────────────────────────────────────────────────────────

const BUTTONS = { left: 1, right: 2, middle: 4 } as const;

/**
 * What the person did, in order. Refused while an agent is using the page:
 * they're watching, and the view offers to take over. Each event is sent on
 * without waiting, since a click that opens a box isn't answered until the box is.
 */
export function sendBrowserInput(viewerId: string, keyId: string, tabId: string, events: BrowserViewInput[]): { accepted: boolean } {
  const viewer = viewerOf(viewerId, keyId);
  const { room } = viewer;
  const { front, session, identity } = room;
  // It was meant for a page that's no longer in front, or that's waiting on a box.
  if (!front || front.tabId !== tabId || session.pendingDialog) return { accepted: true };
  if (events.every(event => event.kind === 'mouse' && event.action === 'move')) {
    const { state } = browserControl(identity.profile);
    if (state === 'agent' || state === 'taking') return { accepted: true };
    if (state === 'person') personInput(identity.profile);
  } else {
    if (!personInput(identity.profile)) return { accepted: false };
    setDriver(viewer);
  }
  for (const event of events) deliver(room, front, event, viewer.mac);
  resize(room);
  return { accepted: true };
}

/**
 * Whether the page is still the one in the picture they were looking at. Pages
 * are laid out by their width. One that only got shorter, to make room for a
 * notice below it, has everything where they saw it.
 */
function isOn(front: Front, { tabId, width }: BrowserViewPicture): boolean {
  return tabId === front.tabId && (front.size ?? front.last)?.width === width;
}

/** Send it on in the order it was done, once it would arrive as it was meant. */
function deliver(room: Room, front: Front, event: BrowserViewInput, mac: boolean): void {
  front.held.push({ event, mac });
  release(room, front);
}

/**
 * Two things would go wrong if it were all sent at once. While a sharp picture
 * is taken the page is enlarged, so a click lands somewhere else. And on a page
 * that just loaded keys overtake a click, so a password goes in the field before.
 */
function release(room: Room, front: Front): void {
  if (room.front !== front || room.session.pendingDialog) { front.held = []; return; }
  while (front.held.length) {
    const { event, mac } = front.held[0];
    if (event.kind === 'mouse' || event.kind === 'wheel' ? front.shot : front.click) return;
    front.held.shift();
    // Something else is there by now. Letting go still counts, for a button that's down.
    if (event.kind === 'mouse' && (event.action === 'up' ? !(room.buttons & BUTTONS[event.button ?? 'left']) : !isOn(front, event.on))) continue;
    front.sent = dispatch(room, front, event, mac);
    if (event.kind !== 'mouse' || event.action === 'move') continue;
    // A click that opens a box isn't answered until the box is, and a stuck page doesn't answer at all.
    const click = within(front.sent, TAKEN_MS).catch(() => {});
    front.click = click;
    void click.then(() => {
      if (front.click !== click) return;
      front.click = null;
      release(room, front);
      if (room.front === front) resize(room);
    });
  }
}

/**
 * What they did on the page just before has happened, so copying gets what ⌘A
 * selected. A stuck page doesn't hold up the rest for long.
 */
async function caughtUp(room: Room): Promise<void> {
  const { front } = room;
  for (const until = Date.now() + 1_000; front?.held.length && room.front === front && Date.now() < until;) {
    await within((front.shot ?? front.click)!, 1_000).catch(() => {});
  }
  if (front && room.front === front) await within(front.sent, TAKEN_MS).catch(() => {});
}

function dispatch(room: Room, front: Front, event: BrowserViewInput, mac: boolean): Promise<unknown> {
  if (event.kind === 'text') return tell(front, 'Input.insertText', { text: event.text });
  if (event.kind !== 'wheel' && event.action === 'down' && !(event.kind === 'key' && event.key === 'Escape')) room.clickedAt = opensBehind(event, mac, HOME_IS_MAC) ? 0 : Date.now();
  if (event.kind === 'key') {
    const held = event.code || event.key;
    if (event.action === 'down') room.keys.set(held, { ...event, mac });
    else room.keys.delete(held);
    return tell(front, 'Input.dispatchKeyEvent', keyEvent(event, mac, HOME_IS_MAC));
  }
  const modifiers = modifiersFor(event.modifiers, mac, HOME_IS_MAC);
  const { x, y } = event;
  if (event.kind === 'wheel') return tell(front, 'Input.dispatchMouseEvent', { type: 'mouseWheel', x, y, deltaX: event.dx, deltaY: event.dy, modifiers, buttons: room.buttons });
  if (event.action === 'move') return tell(front, 'Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none', buttons: room.buttons, modifiers });
  const button = event.button ?? 'left';
  if (event.action === 'down') room.buttons |= BUTTONS[button];
  else room.buttons &= ~BUTTONS[button];
  return tell(front, 'Input.dispatchMouseEvent', {
    type: event.action === 'down' ? 'mousePressed' : 'mouseReleased', x, y, button, buttons: room.buttons, clickCount: event.clicks ?? 1, modifiers,
  });
}

/** Let go of whatever was down, so nobody inherits a stuck key or half a drag. */
function releaseInput(room: Room): void {
  const { front } = room;
  if (front) {
    front.held = [];
    for (const key of room.keys.values()) tell(front, 'Input.dispatchKeyEvent', keyEvent({ ...key, action: 'up', modifiers: 0 }, key.mac, HOME_IS_MAC));
    for (const [button, bit] of Object.entries(BUTTONS)) {
      if (room.buttons & bit) tell(front, 'Input.dispatchMouseEvent', { type: 'mouseReleased', x: -1, y: -1, button, buttons: 0, clickCount: 1 });
    }
  }
  room.keys.clear();
  room.buttons = 0;
}

// ── The toolbar ─────────────────────────────────────────────────────────────

export async function runBrowserCommand(viewerId: string, keyId: string, command: BrowserViewCommand): Promise<{ accepted: boolean }> {
  const viewer = viewerOf(viewerId, keyId);
  const { room } = viewer;
  const { profile } = room.identity;
  const { session } = room;
  switch (command.kind) {
    case 'take-over': {
      const { state, requestId } = browserControl(profile);
      takeBrowser(profile);
      // For what an agent asked, on the page it asked about.
      const asked = state === 'asked' && requestId ? readBrowserRequest(requestId) : null;
      if (asked) await showRequestedTab(asked.view).catch(() => {});
      drive(viewer);
      return { accepted: true };
    }
    case 'hand-back': handBackBrowser(profile, command.request); return { accepted: true };
    case 'dismiss-request': dismissBrowserRequest(profile, command.request); return { accepted: true };
    case 'take-back-sign-in': await stopLending(room); return { accepted: true };
    case 'clear-history': await clearBrowserHistory(profile); session.downloads.clear(); publish(room); return { accepted: true };
    case 'cancel-download': await session.downloads.cancel(command.id); return { accepted: true };
    case 'clear-downloads': session.downloads.clear(); publish(room); return { accepted: true };
  }
  // Checked before anything moves, so a mistyped address changes nothing.
  const address = 'address' in command && command.address ? browserAddress(command.address) : null;
  if (!personInput(profile)) return { accepted: false };
  if (command.kind === 'hold-drop') await holdDrop(room, command.batch, command);
  drive(viewer);
  if (command.kind === 'hold-drop') return { accepted: true };
  if (command.kind === 'choose-files') { await giveFiles(room, command.chooser, command.batch); return { accepted: true }; }
  if (command.kind === 'drop-files') { await dropFiles(room, command.batch); return { accepted: true }; }
  if (command.kind === 'answer') {
    // The second press of a double click is for the box they saw, not the one the page opened next.
    if (session.pendingDialog?.id !== command.dialog) return { accepted: true };
    await answerDialog(session, command.accept, command.text);
    if (room.front) room.front.asked = null;
    publish(room);
    return { accepted: true };
  }
  await answerDialog(session, false);
  await caughtUp(room);
  releaseInput(room);
  const front = room.front;
  switch (command.kind) {
    case 'go': if (front) await visit(room, front, address!); break;
    case 'stop': if (front) tell(front, 'Page.stopLoading'); break;
    case 'reload':
      if (front && isStuck(front)) await visit(room, front, front.page.url());
      else if (front) tell(front, 'Page.reload');
      break;
    case 'back': case 'forward': if (front) await step(front, command.kind); break;
    case 'new-tab': await openTab(room, address); break;
    case 'select-tab': session.activePage = tabPage(room, command.tabId); break;
    case 'close-tab': await closeTab(room, tabPage(room, command.tabId)); break;
  }
  await sync(room);
  return { accepted: true };
}

function tabPage(room: Room, tabId: string): Page {
  const tab = room.tabs.find(tab => tab.id === tabId && !tab.page.isClosed());
  if (!tab) throw new ActionError('not_found', 'That tab is already closed.');
  return tab.page;
}

const isStuck = (front: Front) => front.asked !== null && Date.now() - front.asked > BUSY_MS;

/** A stuck page can't be sent anywhere else, so a new tab takes its place. */
async function visit(room: Room, front: Front, url: string): Promise<void> {
  if (!isStuck(front)) return void tell(front, 'Page.navigate', { url });
  await openTab(room, url);
  await within(front.page.close(), 5_000).catch(() => {});
}

async function step(front: Front, way: 'back' | 'forward'): Promise<void> {
  const { currentIndex, entries } = await within(front.cdp.send('Page.getNavigationHistory'), 2_000);
  const entry = way === 'forward' ? entries[currentIndex + 1] : entries.slice(0, currentIndex).findLast(entry => !isBlankPage(entry.url));
  if (entry) tell(front, 'Page.navigateToHistoryEntry', { entryId: entry.id });
}

async function openTab(room: Room, address: string | null): Promise<Page> {
  const { session } = room;
  // Ri makes this one, however soon after a click on the page.
  room.clickedAt = 0;
  const page = await within(session.agent.context.newPage(), 10_000);
  session.activePage = page;
  if (address) {
    await sync(room);
    if (room.front?.page === page) tell(room.front, 'Page.navigate', { url: address });
  }
  return page;
}

async function closeTab(room: Room, page: Page): Promise<void> {
  const { session } = room;
  const open = room.tabs.filter(tab => !tab.page.isClosed()).map(tab => tab.page);
  const at = open.indexOf(page);
  const next = openerOf(session, page) ?? open[at + 1] ?? open[at - 1];
  // Closing the last one can close the browser, so there's always a tab.
  if (!next) await openTab(room, null);
  else if (session.activePage === page) session.activePage = next;
  await within(page.close(), 5_000).catch(() => {});
}

// ── Files ───────────────────────────────────────────────────────────────────

/** The page wants files, which are wherever the person is. An agent gives it files its own way. */
async function offerFiles(room: Room, front: Front, asked: FileChooser): Promise<void> {
  if (!personWasLast(room.identity.profile)) return;
  const { accept, folder } = await within(asked.element().evaluate(input => ({ accept: (input as HTMLInputElement).accept ?? '', folder: (input as HTMLInputElement).webkitdirectory })), 2_000);
  if (room.front !== front) return;
  room.session.chooser = { page: front.page, asked, shown: { id: randomUUID(), multiple: asked.isMultiple(), accept: accept.slice(0, 2_000), folder, site: siteName(front.page.url()) } };
  publish(room);
}

export async function uploadToBrowser(viewerId: string, keyId: string, piece: { batch: string; index: number; name: string; offset: number; data: string }): Promise<void> {
  viewerOf(viewerId, keyId);
  await addUpload(piece.batch, piece.index, piece.name, piece.offset, Buffer.from(piece.data, 'base64'));
}

/** Set on the very field that asked, whatever has happened on the page since. */
async function giveFiles(room: Room, id: string, batch: string | null): Promise<void> {
  const { session } = room;
  const chooser = session.chooser?.shown.id === id ? session.chooser : null;
  if (chooser) { session.chooser = undefined; publish(room); }
  if (!batch) return;
  const files = await uploadedFiles(batch);
  try {
    if (!chooser) throw new ActionError('not_found', 'The page isn\'t asking for a file any more. Try its button again.');
    if (files.length) await chooser.asked.setFiles(files, { timeout: 10_000 });
  } catch (error) {
    await discardUpload(batch).catch(() => {});
    throw error instanceof ActionError ? error : new ActionError('conflict', 'The page didn\'t take the file. Try its button again.');
  }
}

const dropAgain = () => new ActionError('conflict', 'The page changed before the files got there. Drop them again.');

/**
 * Remember what they let go of files over. It can take minutes for the files
 * to get here. The page goes on meanwhile, and they may look at another tab or
 * leave Ri for a bit.
 */
async function holdDrop({ front, session }: Room, batch: string, at: BrowserViewPoint): Promise<void> {
  if (!front || !isOn(front, at.on)) throw dropAgain();
  void session.drop?.cdp.detach().catch(() => {});
  session.drop = undefined;
  const cdp = await within(session.agent.context.newCDPSession(front.page), 5_000);
  const element = await find({ cdp }, findUnder(at.x, at.y)).catch(() => null);
  const place = element && await callOn<{ x: number; y: number }>({ cdp }, element, PLACE_IN, at.x, at.y).catch(() => null);
  if (place) session.drop = { batch, cdp, element, ...place };
  else { void cdp.detach().catch(() => {}); throw dropAgain(); }
}

/** Give it the files, wherever on the page it is by now. Another page never gets them. */
async function dropFiles(room: Room, batch: string): Promise<void> {
  const files = await uploadedFiles(batch);
  if (!files.length) return;
  await caughtUp(room);
  const { session } = room;
  const drop = session.drop?.batch === batch ? session.drop : null;
  if (drop) session.drop = undefined;
  try {
    const at = drop && await callOn<{ x: number; y: number }>(drop, drop.element, PLACE_NOW, drop.x, drop.y).catch(() => null);
    if (!at) {
      await discardUpload(batch).catch(() => {});
      throw dropAgain();
    }
    const data = { items: [], files, dragOperationsMask: 1 };
    for (const type of ['dragEnter', 'dragOver', 'drop'] as const) await within(drop.cdp.send('Input.dispatchDragEvent', { type, ...at, data }), 5_000);
  } finally { void drop?.cdp.detach().catch(() => {}); }
}

// ── Looking closer ──────────────────────────────────────────────────────────

/**
 * Chromium enlarges the page while it takes a sharp picture and then puts it
 * back, so two at once would leave it at the wrong size. Ordinary pictures
 * from meanwhile show it enlarged. They're skipped, and starting them again
 * brings one of how the page is now.
 */
function picture(room: Room, front: Front): Promise<Shot | null> {
  return front.shot ??= (async () => {
    // One already on its way would arrive while the page is enlarged.
    while (front.click) await front.click;
    const shot = await takePicture(front);
    // Chromium answers before the page is back to its size, and hands a busy page its clicks first.
    // Once the page has answered something asked after that, it's back, and once it's drawn it looks it too:
    // the next picture could still show it enlarged, which flickered on a phone.
    keepSize(front);
    await within(front.cdp.send('Runtime.evaluate', { expression: DRAWN, awaitPromise: true }), TAKEN_MS).catch(() => {});
    return shot;
  })().finally(() => {
    front.shot = null;
    record(room, front);
    release(room, front);
  });
}

/** Answered once the page has been drawn again. */
const DRAWN = 'new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)))';

async function takePicture(front: Front): Promise<Shot | null> {
  try {
    front.wasCut = false;
    const cut = new Promise<never>((_, reject) => { front.cut = () => { front.wasCut = true; reject(new Error('The window changed size')); }; });
    const taken = front.cdp.send('Page.captureScreenshot', { format: 'jpeg', quality: 85, optimizeForSpeed: true });
    front.taking = within(taken, SHOT_MS).catch(() => {});
    const [shot, page] = await within(Promise.race([cut, Promise.all([taken, front.cdp.send('Runtime.evaluate', { expression: READ_SPOTS, returnByValue: true })])]), SHOT_MS);
    const found = page.result.value as { width: number; height: number; spots: BrowserViewSpot[] } | undefined;
    return found ? { data: shot.data, ...found } : null;
  } catch { return null; }
}

/** The page at the screen's own resolution. The view asks once things stop moving. */
export async function captureBrowserView(viewerId: string, keyId: string, tabId: string): Promise<BrowserViewCapture | null> {
  const { room } = viewerOf(viewerId, keyId);
  const { front } = room;
  const gone = () => room.closed || !front || room.front !== front || front.tabId !== tabId || front.crashed || !!room.session.pendingDialog;
  // An agent's click would land in the wrong place too, so this waits for its step to end.
  for (let waited = 0; !gone() && agentIsRunning(room.identity.profile); waited += 100) {
    if (waited >= AGENT_STEP_MS) return null;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  if (gone() || !front) return null;
  for (let tries = 0; tries < SHOTS && !gone(); tries++) {
    if (tries) await Promise.all([front.taking, new Promise(resolve => setTimeout(resolve, RETAKE_MS))]);
    const after = room.frameId;
    const shot = await picture(room, front);
    if (shot && room.front === front) return { after, tabId, ...shot };
    // A page that's only slow isn't asked again, since the person's clicks wait meanwhile.
    if (!front.wasCut) break;
  }
  return null;
}

/** Where things are now, on a page that never stops moving long enough for a sharp picture. */
export async function readBrowserSpots(viewerId: string, keyId: string, tabId: string): Promise<BrowserViewSpot[] | null> {
  const { room: { front, session } } = viewerOf(viewerId, keyId);
  if (!front || front.tabId !== tabId || front.crashed || front.shot || session.pendingDialog) return null;
  const found = await ask(front, READ_SPOTS).catch(() => null) as { spots: BrowserViewSpot[] } | null;
  return found?.spots ?? null;
}

/** What's selected on the page, for the person's own clipboard. */
export async function copyFromBrowser(viewerId: string, keyId: string, tabId: string, cut: boolean): Promise<{ text: string }> {
  const viewer = viewerOf(viewerId, keyId);
  await caughtUp(viewer.room);
  const { front, session, identity } = viewer.room;
  if (!front || front.tabId !== tabId || session.pendingDialog) return { text: '' };
  const read = await ask(front, READ_SELECTION).catch(() => null);
  const text = typeof read === 'string' ? read : '';
  if (cut && text && personInput(identity.profile)) {
    for (const action of ['down', 'up'] as const) deliver(viewer.room, front, { kind: 'key', action, key: 'Backspace', code: 'Backspace', keyCode: 8, modifiers: 0 }, viewer.mac);
  }
  return { text };
}

async function ask(front: Front, expression: string): Promise<unknown> {
  return (await within(front.cdp.send('Runtime.evaluate', { expression, returnByValue: true }), 2_000)).result.value;
}

/** Something on the page, to come back to whatever moves meanwhile. Gone when the page is. */
async function find({ cdp }: Pick<Front, 'cdp'>, expression: string): Promise<string | null> {
  const { result } = await within(cdp.send('Runtime.evaluate', { expression }), 2_000);
  return result.objectId ?? null;
}

async function callOn<T>({ cdp }: Pick<Front, 'cdp'>, element: string, declaration: string, ...args: number[]): Promise<T | null> {
  const { result } = await within(cdp.send('Runtime.callFunctionOn', { objectId: element, functionDeclaration: declaration, arguments: args.map(value => ({ value })), returnByValue: true }), 2_000);
  return (result.value as T | undefined) ?? null;
}

/** Open the dropdown at a point: the person sees its choices in the view. */
export async function openBrowserList(viewerId: string, keyId: string, at: BrowserViewPoint): Promise<BrowserViewList | null> {
  const viewer = viewerOf(viewerId, keyId);
  await caughtUp(viewer.room);
  const { front, session, identity } = viewer.room;
  if (!front || !isOn(front, at.on) || session.pendingDialog || !personInput(identity.profile)) return null;
  try {
    const element = await find(front, findList(at.x, at.y));
    const list = element && await callOn<Omit<BrowserViewList, 'id'>>(front, element, READ_LIST);
    if (!list) return null;
    front.list = { id: randomUUID(), element };
    return { id: front.list.id, ...list };
  } catch { return null; } finally { drive(viewer); }
}

export async function chooseBrowserOption(viewerId: string, keyId: string, listId: string, index: number): Promise<{ accepted: boolean }> {
  const { room } = viewerOf(viewerId, keyId);
  const { front } = room;
  if (front?.list?.id !== listId || room.session.pendingDialog) return { accepted: true };
  if (!personInput(room.identity.profile)) return { accepted: false };
  room.clickedAt = Date.now();
  // Not waited for: the page may answer the change with a box of its own.
  void front.cdp.send('Runtime.callFunctionOn', { objectId: front.list.element, functionDeclaration: CHOOSE_FROM_LIST, arguments: [{ value: index }], userGesture: true }).catch(() => {});
  return { accepted: true };
}

// ── Beside the view ─────────────────────────────────────────────────────────

export function browserViewHistory(target: BrowserViewTarget, query?: string, limit?: number): BrowserHistoryEntry[] {
  return listBrowserHistory(browserFor(target).profile, query, limit);
}

export async function clearBrowserViewHistory(target: BrowserViewTarget): Promise<{ cleared: true }> {
  await clearBrowserHistory(browserFor(target).profile);
  return { cleared: true };
}

export function browserViewBrowsers(): Array<BrowserIdentity & { mine: boolean }> {
  return listBrowserIdentities().map((identity, index) => ({ ...identity, mine: index === 0 }));
}

/**
 * Open the page an agent asked for the person on. The request is only in
 * memory, so its card brings it back after a restart.
 */
export async function openBrowserRequest(eventId: string): Promise<BrowserIdentity> {
  const request = readBrowserRequest(eventId);
  if (!request) throw new ActionError('not_found', 'That request is gone.');
  const { chat, view } = request;
  askPerson(view.profile, { id: eventId, chat, name: agentName(chat), reason: view.reason });
  // The browser opens either way. At worst they pick the tab themselves.
  await showRequestedTab(view).catch(() => {});
  return browserIdentity(view.profile);
}

/** The person or an agent may have moved to another tab since. One that isn't open comes back on the tab it was closed on. */
async function showRequestedTab({ profile, tabId, site }: BrowserRequestView): Promise<void> {
  if (agentIsRunning(profile) || !(await isBrowserOpen(profile))) return;
  const session = await getSession({ profile, headless: getHeadlessDefault() });
  const open = openPages(session).filter(page => !page.isClosed());
  const ids = await Promise.all(open.map(page => within(targetIdOf(session, page), 2_000).catch(() => null)));
  const page = (tabId && open[ids.indexOf(tabId)]) || (site ? open.findLast(page => siteName(page.url()) === site) : undefined);
  if (!page || agentIsRunning(profile)) return;
  session.activePage = page;
  session.view?.changed();
}

// ── Their own sign-in, for an agent ─────────────────────────────────────────

/** The site an agent could be signed in to with what the person has, or null. All of it: one sign-in covers mail and documents alike. Their own browser is already theirs. */
export async function lendableSite(eventId: string): Promise<string | null> {
  const view = readBrowserRequest(eventId)?.view;
  if (!view?.site || browserIdentity(view.profile).workspaceId === null) return null;
  await ensureRecord();
  return signedInSite(view.site);
}

/** One press instead of typing a password into a picture of a page: the agent gets the site's sign-in and goes on. */
export async function lendToRequest(eventId: string, site: string): Promise<BrowserIdentity> {
  const request = readBrowserRequest(eventId);
  if (!request) throw new ActionError('not_found', 'That request is gone.');
  const { chat, view } = request;
  const now = await lendableSite(eventId);
  if (!now) throw new ActionError('conflict', `You aren't signed in to ${view.site ?? 'that site'} in your own browser.`);
  // How much one sign-in covers is learned from the site's cookies, so it can turn out to be more than they agreed to.
  if (now !== site) throw new ActionError('conflict', `Your sign-in covers all of ${now}. Press again to use it.`);
  const session = await getSession({ profile: view.profile, headless: getHeadlessDefault() });
  if (agentIsRunning(view.profile)) throw new ActionError('conflict', 'The agent is using its browser right now. Try again in a moment.');
  await lendSignIn(session, site);
  await showRequestedTab(view).catch(() => {});
  const page = await getActivePage(session);
  if (siteName(page.url()) === view.site) await page.reload({ waitUntil: 'commit', timeout: 10_000 }).catch(() => {});
  answerBrowserRequest(view.profile, { id: eventId, chat, name: agentName(chat), reason: view.reason });
  return browserIdentity(view.profile);
}

async function stopLending(room: Room): Promise<void> {
  const { front, session } = room;
  if (!front) return;
  await takeBackSignIn(session, front.page.url());
  tell(front, 'Page.reload');
  publish(room);
}
