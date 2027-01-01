/**
 * The live Browser view: one room for each profile's tabs, however many screens
 * show them. Each screen looks at one tab (`Viewer.page`), and a tab somebody
 * looks at has a `Front`.
 *
 * That holds its own DevTools connection to the tab and never waits on the
 * page. A site can be slow, frozen or showing a box, and the view keeps
 * its tabs, its address bar and its way out. Only the browser itself closing
 * ends a room.
 */
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import type { CDPSession, FileChooser, Page } from 'playwright-core';
import { ActionError } from '@/lib/actions/types';
import { perfScope } from '@/lib/perf/recorder';
import { processState } from '@/lib/process-state';
import { browserAddress, isBlankPage } from './address';
import { INCOGNITO } from './agent-profile';
import { getHeadlessDefault, isBrowserEnabled, requireBrowser } from './config';
import { agentIsRunning, askPerson, beforeAgentUses, dismissRequest, handBackTab, personInput, personIsAt, personWasLast, tabControl, takeAlong, takeTab, watchTabControl, type TabRef } from './control';
import { agentName, readBrowserRequest } from './hand-back';
import { deviceSize, takeOffLooks, loseSize } from './looks';
import { clearBrowserHistory, listBrowserHistory, type BrowserHistoryEntry } from './history';
import { PageVideo } from './page-video';
import { PicturePace } from './picture-pace';
import { browserFor, browserOf, listBrowserIdentities, sharesSignIns, type BrowserIdentity, type ListedBrowser } from './profiles';
import { addressOf, answerDialog, filledIn, frontPage, getSession, handedBack, hasTabsOpen, isClosing, newTab, nextPage, openerOf, openPages, stopBrowser, tabOf, targetIdOf, touchSession, wantedPasskey, type BrowserSession, type SessionView } from './runtime';
import { isBrowserOpen } from './session';
import { passwordBoxOf, signedInto } from './site-password';
import { listenToPage, type PageSound, type SoundPackets } from './sound';
import { addUpload, discardUpload, uploadedFiles } from './uploads';
import { readPageIcon } from './viewer-icon';
import { fillsIn, keyEvent, modifiersFor, opensBehind } from './viewer-keys';
import { findWords, type FindStep, type FoundWords } from './page-find';
import { describeItem, FIND_ITEMS, type ItemDetails, type PageItems } from './page-items';
import type { BrowserRequestView } from './request-events';
import { CHOOSE_FROM_LIST, findList, findUnder, PLACE_IN, PLACE_NOW, READ_LIST, READ_SELECTION, READ_SPOTS } from './viewer-page';
import { isPictureOf } from './picture-size';
import type {
  BrowserViewArea, BrowserViewCapture, BrowserViewCommand, BrowserViewEvent, BrowserViewFrame, BrowserViewInput, BrowserViewList, BrowserViewPicture,
  BrowserViewPoint, BrowserViewPointer, BrowserViewSize, BrowserViewSpot, BrowserViewState, BrowserViewTarget,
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
/** A picture the video left out is tried again after this. */
const LEFT_OUT_MS = 30;
/** A screen that can't play the video this many times gets whole pictures. */
const MOST_BREAKS = 5;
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
  /** The tab on this screen. */
  page: Page;
  /** They picked it themselves. */
  picked: boolean;
  /** The chat it's beside, whose tab it follows. */
  chat: string | null;
  authorize: () => void;
  wake: () => void;
  state: BrowserViewState | null;
  /** Where an agent went on the page, in order. */
  pointers: BrowserViewPointer[];
  /** What it was last told, so the same isn't said twice. */
  told: string;
  frame: BrowserViewFrame | null;
  /** What to play here, oldest first. `none`: this device can't. */
  sound: 'on' | 'muted' | 'none';
  heard: SoundPackets[];
  pace: PicturePace;
  /** Makes a video of the pictures for this screen. Null while there isn't one. */
  video: PageVideo | null;
  /** How often it broke on the screen. A phone takes the decoder from a page nobody looks at. */
  broke: number;
  /** The last picture it was sent as a JPEG, until there's video. */
  still: string | null;
  failure?: Error;
}

/** A tab somebody looks at, and the view's own connection to it. */
interface Front {
  page: Page;
  tab: TabRef;
  cdp: CDPSession;
  /** Whose screen the page is sized for: the last one it was used on. */
  driver: Viewer | null;
  gone: boolean;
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
  buttons: number;
  keys: Map<string, Extract<BrowserViewInput, { kind: 'key' }> & { mac: boolean }>;
  /** When the person last clicked or pressed a key on it. Zero once it goes somewhere else. */
  clickedAt: number;
  /** The same, for a click that asks for a tab behind. */
  clickedBehindAt: number;
  /** The words they look for are marked on it. */
  marked: boolean;
  stopWatching: () => void;
}

interface Held { event: BrowserViewInput; mac: boolean }

interface Shot { data: string; width: number; height: number; spots: BrowserViewSpot[] }

interface Room {
  identity: BrowserIdentity;
  sharesSignIns: boolean;
  session: BrowserSession;
  /** Speaks to the browser rather than a page. */
  browserCdp: CDPSession;
  view: SessionView;
  viewers: Set<Viewer>;
  /** The screen used last, which is where it's heard. */
  driver: Viewer | null;
  /** The tabs somebody looks at. */
  fronts: Map<Page, Front>;
  tabs: Array<{ id: string; page: Page }>;
  titles: Map<string, { title: string; url: string }>;
  icons: Map<string, string | null>;
  frameId: number;
  /** Tabs those clicks opened, and the page they were on. Noted at once: a slow site's tab is ready much later. */
  opened: Map<string, { page: Page; at: number; behind: boolean }>;
  /** The pages being listened to. Null for one that can't be. */
  sounds: Map<Page, PageSound | null>;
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
    identity, sharesSignIns: sharesSignIns(identity.profile), session, browserCdp: await browser.newBrowserCDPSession(), viewers: new Set(), driver: null, fronts: new Map(), tabs: [],
    view: {
      changed: () => void sync(room), clickedFrom: tabId => room.opened.get(tabId) ?? null, downloading: () => publish(room), ended: () => closeRoom(room),
      chatMoved: (chat, from, to) => followChat(room, chat, from, to),
      moveOn: (from, to) => { for (const viewer of room.viewers) if (viewer.page === from) look(viewer, to); },
      shows: page => [...room.viewers].some(viewer => viewer.page === page),
      refit: async page => { const front = room.fronts.get(page); if (front) await letAgentUse(room, front); },
      pointed: (page, at) => {
        for (const viewer of room.viewers) if (viewer.page === page) { viewer.pointers = [...viewer.pointers.slice(-9), { tabId: tabOf(page).id, ...at }]; viewer.wake(); }
      },
    },
    titles: new Map(), icons: new Map(), frameId: 0, opened: new Map(), sounds: new Map(),
    timer: null, stopWatching: () => {}, syncing: null, stale: false, closed: false,
  };
  session.view = room.view;
  touchSession(session);
  room.stopWatching = watchTabControl(identity.profile, room.view.changed);
  browser.once('disconnected', () => void lost(room));
  room.browserCdp.on('Target.targetCreated', ({ targetInfo: { targetId, type, openerId } }) => {
    if (type !== 'page') return;
    // Others open tabs in this browser too. Only a click for one behind has no page it's from.
    const lastClick = (front: Front) => Math.max(front.clickedAt, front.clickedBehindAt);
    const front = [...room.fronts.values()].filter(({ tab }) => !openerId || openerId === tab.id).sort((a, b) => lastClick(b) - lastClick(a))[0];
    if (front && personWasLast(front.tab) && Date.now() - lastClick(front) < CLICKED_MS) room.opened.set(targetId, { page: front.page, at: lastClick(front), behind: front.clickedBehindAt > front.clickedAt });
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
  publish(room);
}

function tick(room: Room): void {
  for (const viewer of room.viewers) {
    try { viewer.authorize(); } catch (error) { fail(viewer, error); }
  }
  if (!isBrowserEnabled()) return closeRoom(room);
  for (const front of room.fronts.values()) isItStuck(room, front);
  void sync(room);
}

function isItStuck(room: Room, front: Front): void {
  // A page that's still waiting for its site can't answer, and isn't stuck.
  if (front.crashed || room.session.boxes.has(front.page) || room.session.browser.waiting.has(front.page)) { front.asked = null; return; }
  if (front.asked !== null) return;
  front.asked = performance.now();
  const answered = () => { front.asked = null; };
  void front.cdp.send('Runtime.evaluate', { expression: 'navigator.userActivation?.hasBeenActive' }).then(({ result }) => { answered(); if (result.value === true) listen(room, front.page); }, answered);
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
  // There's always a tab, and each screen shows one.
  await frontPage(session);
  for (const viewer of room.viewers) if (viewer.page.isClosed()) look(viewer, await nextPage(session, viewer.page));
  const open = openPages(session);
  const ids = await Promise.all(open.map(page => within(targetIdOf(session, page), 2_000).catch(() => null)));
  room.tabs = open.flatMap((page, index) => (ids[index] ? [{ id: ids[index], page }] : []));
  const shown = new Set([...room.viewers].map(({ page }) => page));
  for (const front of room.fronts.values()) if (!shown.has(front.page)) leave(room, front);
  // One that can't be reached doesn't keep the others waiting.
  const opened = await Promise.allSettled(room.tabs.filter(({ page }) => shown.has(page) && !room.fronts.has(page)).map(({ page }) => bringForward(room, page)));
  for (const front of room.fronts.values()) resize(front);
  await within(readTitles(room), 2_000);
  for (const result of opened) if (result.status === 'rejected') throw result.reason;
}

// ── Which tab a screen shows ────────────────────────────────────────────────

/** Beside a chat, the tab that chat is on, or the one they went to from it since. */
async function opensOn(session: BrowserSession, chat: string | null): Promise<Page> {
  const work = chat ? session.works.get(chat) : undefined;
  const { shown } = session;
  if (shown && chat && shown.chat === chat && !shown.page.isClosed() && shown.at > (work?.at ?? 0)) return shown.page;
  return work && !work.page.isClosed() ? work.page : frontPage(session);
}

const frontOf = (viewer: Viewer): Front | null => viewer.room.fronts.get(viewer.page) ?? null;
const viewersOf = (room: Room, front: Front) => [...room.viewers].filter(viewer => viewer.page === front.page);

/** Show another tab on this screen. */
function look(viewer: Viewer, page: Page): void {
  if (viewer.page === page) return;
  const was = frontOf(viewer);
  viewer.page = page;
  viewer.picked = false;
  viewer.frame = null;
  if (was) { unmark(was); stopDriving(was, viewer); }
  const front = frontOf(viewer);
  if (front) { setDriver(viewer, front); resize(front); viewer.frame = front.last; }
  void sync(viewer.room);
}

/** They picked it themselves. */
function pick(viewer: Viewer, page: Page): void {
  const { session } = viewer.room;
  session.front = page;
  session.shown = { page, at: Date.now(), chat: viewer.chat };
  look(viewer, page);
  viewer.picked = true;
}

/**
 * A chat went on in another tab. Screens that were watching it there come
 * along, and so does one beside the chat when it only just started. Nobody is
 * taken from something they're doing.
 */
function followChat(room: Room, chat: string, from: Page | null, to: Page): void {
  for (const viewer of room.viewers) {
    const beside = viewer.chat === chat;
    const following = from ? viewer.page === from || (from.isClosed() && beside && !viewer.picked) : beside || (!viewer.chat && isBlankPage(addressOf(room.session, viewer.page)));
    if (following && (viewer.page.isClosed() || !personIsAt(tabOf(viewer.page)))) look(viewer, to);
  }
  if (room.view.shows(to)) room.session.front = to;
}

async function bringForward(room: Room, page: Page): Promise<void> {
  const cdp = await within(room.session.agent.context.newCDPSession(page), 5_000);
  const looking = [...room.viewers].filter(viewer => viewer.page === page);
  if (room.closed || page.isClosed() || !looking.length) { void cdp.detach().catch(() => {}); return; }
  const tab = tabOf(page);
  const front: Front = {
    page, tab, cdp, driver: looking.find(viewer => viewer === room.driver) ?? looking.at(-1)!, gone: false,
    size: null, loading: room.session.browser.waiting.has(page), crashed: false, canGoBack: false, canGoForward: false, last: null, asked: null, timer: null, again: null, checking: false, shot: null, cut: () => {}, wasCut: false, taking: Promise.resolve(), click: null, sent: Promise.resolve(), held: [], list: null,
    buttons: 0, keys: new Map(), clickedAt: 0, clickedBehindAt: 0, marked: false, stopWatching: () => {},
  };
  room.fronts.set(page, front);
  const mine = (frameId?: string) => !front.gone && (frameId === undefined || frameId === tab.id);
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
  cdp.on('Page.frameNavigated', ({ frame }) => { if (mine(frame.id)) { front.crashed = false; lookAgain(room, front); room.session.choosers.delete(page); if (room.sounds.get(page) === null) room.sounds.delete(page); front.clickedAt = front.clickedBehindAt = 0; readTrail(room, front); publish(room); } });
  cdp.on('Page.navigatedWithinDocument', ({ frameId }) => { if (mine(frameId)) { readTrail(room, front); publish(room); } });
  cdp.on('Page.javascriptDialogClosed', () => { if (mine()) { front.asked = null; room.session.boxes.delete(page); publish(room); } });
  cdp.on('Inspector.targetCrashed', () => { if (mine()) { front.crashed = true; publish(room); } });
  cdp.on('Inspector.targetReloadedAfterCrash', () => { if (mine()) { front.crashed = false; publish(room); } });
  // Only while someone has the page open here. On the Home's own screen the page opens the usual box.
  const choosing = (asked: FileChooser) => void offerFiles(room, front, asked).catch(() => { /* the page went away */ });
  page.on('filechooser', choosing);
  const letGo = beforeAgentUses(tab, () => letAgentUse(room, front));
  front.stopWatching = () => { page.off('filechooser', choosing); letGo(); };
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
    if (agentIsRunning(tab)) front.timer = setTimeout(first, FIRST_PICTURE_MS);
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
      if (front.gone || front.shot) return;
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

/** Nobody looks at it any more. */
function leave(room: Room, front: Front): void {
  releaseInput(front);
  front.gone = true;
  if (room.fronts.get(front.page) === front) room.fronts.delete(front.page);
  if (front.timer) clearTimeout(front.timer);
  stopLooking(front);
  front.stopWatching();
  if (front.size) { tell(front, 'Emulation.clearDeviceMetricsOverride'); loseSize(front.page); }
  unmark(front);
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
  const frame: BrowserViewFrame = { id: ++room.frameId, tabId: front.tab.id, data, width, height };
  front.last = frame;
  for (const viewer of viewersOf(room, front)) { viewer.frame = frame; viewer.wake(); }
}

function readTrail(room: Room, front: Front): void {
  void front.cdp.send('Page.getNavigationHistory').then(({ currentIndex, entries }) => {
    // Every tab starts blank. That's not somewhere to go back to.
    front.canGoBack = entries.slice(0, currentIndex).some(entry => !isBlankPage(entry.url));
    front.canGoForward = currentIndex < entries.length - 1;
    publish(room);
  }).catch(() => {});
}

const siteOf = (url: string) => URL.parse(url)?.origin ?? '';

async function readIcon(room: Room, front: Front): Promise<void> {
  const url = front.page.url();
  if (!/^https?:/.test(url)) return;
  const icon = await readPageIcon(front.cdp, front.tab.id, room.icons).catch(() => null);
  if (icon) room.session.icons.set(front.page, { site: siteOf(url), icon });
  publish(room);
}

// ── Size ────────────────────────────────────────────────────────────────────

const sameSize = (a: BrowserViewSize | null, b: BrowserViewSize | null) => a?.width === b?.width && a?.height === b?.height && a?.scale === b?.scale;
const roomy = (size: BrowserViewSize | null) => !size || (size.width >= DESKTOP.width && size.height >= DESKTOP.height);

/**
 * The page fits the person's screen, except while an agent works in one too
 * small for it, or looks at the page as a phone shows it. Never under a click: the button they pressed on one device
 * would move before the click arrived, because the page was still another's size.
 */
function resize(front: Front): void {
  const { driver } = front;
  if (front.gone || !driver || front.buttons || front.held.length || front.click) return;
  const agent = tabControl(front.tab).state === 'agent';
  if (!agent) takeOffLooks(front.page);
  const size = agent ? agentSize(front) : driver.size;
  if (!sameSize(size, front.size)) setSize(driver.room, front, size);
}

const agentSize = ({ page, size }: Front) => deviceSize(page) ?? (roomy(size) ? size : null);

function setSize(room: Room, front: Front, size: BrowserViewSize | null): void {
  front.size = size;
  if (size) keepSize(front);
  else tell(front, 'Emulation.clearDeviceMetricsOverride');
  record(room, front);
}

/** Costs nothing when the page already has it. */
function keepSize(front: Front): void {
  if (front.size) tell(front, 'Emulation.setDeviceMetricsOverride', { width: front.size.width, height: front.size.height, deviceScaleFactor: front.size.scale, mobile: sameSize(front.size, deviceSize(front.page)) });
}

/** Called before each agent step: nothing of the person's is held down, and the page is a desktop's, or what the agent asked for. */
async function letAgentUse(room: Room, front: Front): Promise<void> {
  await front.shot;
  releaseInput(front);
  unmark(front);
  room.session.choosers.delete(front.page);
  const size = agentSize(front);
  if (front.gone || sameSize(size, front.size)) return;
  setSize(room, front, size);
  // One round trip, so the page has its size before the step. A stuck page has bigger problems.
  await within(front.cdp.send('Page.getLayoutMetrics'), 1_000).catch(() => {});
}

// ── Sound ───────────────────────────────────────────────────────────────────

const isPlaying = (room: Room) => [...room.sounds.values()].some(sound => sound?.playing());

/** Hear a page from when it's first used. One that's left for another tab plays on, as it would in any browser. */
function listen(room: Room, page: Page): void {
  // One with a window plays out of the Home itself.
  if (!room.session.browser.hidden || room.sounds.has(page) || room.driver?.sound === 'none') return;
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
    publish(room);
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
  const { session } = room;
  const tabs = room.tabs.filter(tab => !tab.page.isClosed()).map(({ id, page }) => {
    const known = room.titles.get(id);
    // A page that failed to load has Chromium's own address. The one it was meant for is the useful one.
    const url = page.url().startsWith('chrome-error:') ? known?.url ?? '' : page.url();
    const nowhere = isBlankPage(url);
    const blank = nowhere && !session.openers.has(page);
    // Chromium gives an untitled page its address as a title.
    const title = blank || known?.title === page.url() ? '' : known?.title ?? '';
    const { state } = tabControl(tabOf(page));
    const seen = session.icons.get(page);
    return { id, url: nowhere ? '' : url, title, icon: seen && !nowhere && seen.site === siteOf(url) ? seen.icon : null, blank, ...(state === 'agent' || state === 'asked' ? { agent: state } : {}) };
  });
  const shared = {
    profile: room.identity.profile,
    name: room.identity.name,
    signedInAs: room.identity.signedInAs,
    sharesSignIns: room.sharesSignIns,
    tabs,
    downloads: session.downloads.list.map(({ file, ...download }) => ({ ...download, fileName: file?.fileName ?? null, mimeType: file?.mimeType ?? null })),
    playing: isPlaying(room),
  };
  for (const viewer of room.viewers) {
    const state = { ...shared, ...pageState(room, frontOf(viewer)) };
    const told = JSON.stringify(state);
    if (told === viewer.told) continue;
    viewer.told = told;
    viewer.state = state;
    viewer.wake();
  }
}

/** How it is with the page on a screen. */
function pageState({ session }: Room, front: Front | null) {
  const box = front && session.boxes.get(front.page);
  const dialog = box?.dialog;
  const signIn = front && passwordBoxOf(front.page);
  return {
    activeTabId: front?.tab.id ?? null,
    canGoBack: front?.canGoBack ?? false,
    canGoForward: front?.canGoForward ?? false,
    loading: front?.loading ?? false,
    page: front?.crashed ? 'crashed' as const : front && !dialog && isStuck(front) ? 'busy' as const : 'ready' as const,
    dialog: dialog ? {
      id: box!.id, type: dialog.type() as 'alert' | 'confirm' | 'prompt', message: dialog.message(), defaultValue: dialog.defaultValue(),
      site: siteName(dialog.page()?.url() ?? ''),
    } : null,
    signIn: signIn && { id: signIn.id, site: signIn.site, realm: signIn.realm },
    passkey: !!front && wantedPasskey(front.page),
    chooser: (front && session.choosers.get(front.page)?.shown) ?? null,
    control: front ? tabControl(front.tab) : NOBODY,
  };
}
const NOBODY = { state: 'free' as const, name: null, reason: null, requestId: null, waiting: false };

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
  if (!isClosing(room.identity.profile) && await isBrowserOpen(browserOf(room.identity.profile)).catch(() => false)) {
    for (const viewer of room.viewers) fail(viewer, new ActionError('conflict', 'Reconnecting to the browser.'));
  }
  closeRoom(room);
}

function closeRoom(room: Room): void {
  if (room.closed) return;
  room.closed = true;
  if (room.timer) clearInterval(room.timer);
  for (const front of room.fronts.values()) leave(room, front);
  for (const sound of room.sounds.values()) sound?.stop();
  room.sounds.clear();
  room.stopWatching();
  void room.browserCdp.detach().catch(() => {});
  if (room.session.view === room.view) room.session.view = undefined;
  // Also when its browser crashed. Nobody is looking at it any more, and it's kept for the next one.
  touchSession(room.session);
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
  target: BrowserViewTarget & { size: BrowserViewSize; mac: boolean; sound: Viewer['sound']; video?: boolean; chat?: string }, keyId: string, authorize: () => void, signal?: AbortSignal,
): AsyncGenerator<BrowserViewEvent> {
  authorize();
  requireBrowser();
  const room = await join(browserFor(target));
  const chat = target.chat ?? null;
  const page = await opensOn(room.session, chat);
  const viewer: Viewer = {
    id: randomUUID(), keyId, mac: target.mac, size: target.size, room, page, picked: false, chat, authorize, wake: () => {},
    state: null, told: '', frame: room.fronts.get(page)?.last ?? null, sound: target.sound, heard: [], pace: new PicturePace(), video: null, broke: 0, still: null, pointers: [],
  };
  viewers.set(viewer.id, viewer);
  room.viewers.add(viewer);
  // The first pictures don't wait for it.
  const video = target.video ? PageVideo.open() : null;
  void video?.then(ready => { if (viewers.has(viewer.id)) viewer.video = ready; else ready?.close(); });
  const wake = () => viewer.wake();
  signal?.addEventListener('abort', wake, { once: true });
  try {
    drive(viewer);
    // It says how things are once the tab it's on is ready to be looked at.
    if (frontOf(viewer)) publish(room);
    else await sync(room);
    while (!signal?.aborted) {
      authorize();
      if (viewer.failure) throw viewer.failure;
      if (room.closed) { yield { type: 'closed' }; return; }
      if (viewer.state) {
        const state = viewer.state;
        viewer.state = null;
        yield { type: 'state', viewerId: viewer.id, state };
      } else if (viewer.pointers.length) yield { type: 'pointer', pointer: viewer.pointers.shift()! };
      else if (viewer.heard.length) yield { type: 'sound', sound: viewer.heard.shift()! };
      else if (viewer.frame && viewer.pace.ready()) {
        // The newest picture only. A slow connection sees fewer of them, never old ones.
        const frame = viewer.frame;
        viewer.frame = null;
        const next = await nextPicture(viewer, frame);
        if (!next) {
          // Left out to keep up. It may be the last one for a while, so it's tried again unless there's a newer one.
          await new Promise(resolve => setTimeout(resolve, LEFT_OUT_MS));
          viewer.frame ??= frame;
          continue;
        }
        viewer.pace.left(frame.id, performance.now());
        yield next;
      } else await new Promise<void>(resolve => { viewer.wake = resolve; });
    }
  } finally {
    signal?.removeEventListener('abort', wake);
    viewers.delete(viewer.id);
    room.viewers.delete(viewer);
    viewer.video?.close();
    if (room.driver === viewer) room.driver = [...room.viewers].at(-1) ?? null;
    const front = frontOf(viewer);
    if (front) stopDriving(front, viewer);
    if (room.viewers.size) void sync(room);
    else closeRoom(room);
  }
}

/** For this screen: only what changed as video, or all of it as a JPEG. Null when there's nothing to send after all. */
async function nextPicture(viewer: Viewer, frame: BrowserViewFrame): Promise<BrowserViewEvent | null> {
  const { video, still } = viewer;
  if (video) {
    try {
      // It goes on from the one that's on the screen.
      if (still) { await video.has(still); viewer.still = null; }
      const picture = await video.add(frame.data);
      return picture && { type: 'video', frame: { ...frame, ...picture } };
    } catch { noVideo(viewer); }
  }
  viewer.still = frame.data;
  return { type: 'frame', frame };
}

function noVideo(viewer: Viewer): void {
  viewer.video?.close();
  viewer.video = null;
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
  const front = frontOf(viewer);
  setDriver(viewer, front);
  if (front) resize(front);
}

function setDriver(viewer: Viewer, front: Front | null): void {
  viewer.room.driver = viewer;
  if (!front || front.driver === viewer) return;
  releaseInput(front);
  front.driver = viewer;
}

/** The screen it was used on looks at something else. */
function stopDriving(front: Front, viewer: Viewer): void {
  if (front.driver !== viewer) return;
  releaseInput(front);
  front.driver = viewersOf(viewer.room, front).at(-1) ?? null;
  resize(front);
}

export function resizeBrowserView(viewerId: string, keyId: string, size: BrowserViewSize): void {
  const viewer = viewerOf(viewerId, keyId);
  viewer.size = size;
  const front = frontOf(viewer);
  if (front?.driver === viewer) resize(front);
}

export function muteBrowserView(viewerId: string, keyId: string, muted: boolean): void {
  const viewer = viewerOf(viewerId, keyId);
  if (viewer.sound !== 'none') viewer.sound = muted ? 'muted' : 'on';
}

/** `failed`: it couldn't be shown there, so neither can any that needs it. */
export function acknowledgeBrowserFrame(viewerId: string, keyId: string, frameId: number, failed = false): void {
  const viewer = viewerOf(viewerId, keyId);
  if (!viewer.pace.arrived(frameId, performance.now())) return;
  if (failed && viewer.video) {
    if (++viewer.broke > MOST_BREAKS) noVideo(viewer); else viewer.video.startOver();
    // What's still on its way fails too, and says nothing new.
    viewer.pace.startOver();
    const last = frontOf(viewer)?.last;
    if (last) viewer.frame ??= { ...last, id: ++viewer.room.frameId };
  }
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
  const { session } = viewer.room;
  const front = frontOf(viewer);
  // It was meant for a page that's no longer on their screen, or that's waiting on a box.
  if (front?.tab.id !== tabId || session.boxes.has(front.page)) return { accepted: true };
  if (events.every(event => event.kind === 'mouse' && event.action === 'move')) {
    const { state } = tabControl(front.tab);
    if (state === 'agent' || state === 'taking') return { accepted: true };
    if (state === 'person') personInput(front.tab);
  } else {
    if (!personInput(front.tab)) return { accepted: false };
    if (events.some(fillsIn)) filledIn(session, front.page);
    setDriver(viewer, front);
  }
  for (const event of events) deliver(session, front, event, viewer.mac);
  resize(front);
  return { accepted: true };
}

/**
 * Whether the page is still the one in the picture they were looking at. Pages
 * are laid out by their width. One that only got shorter, to make room for a
 * notice below it, has everything where they saw it.
 */
function isOn(front: Front, { tabId, width }: BrowserViewPicture): boolean {
  return tabId === front.tab.id && (front.size ?? front.last)?.width === width;
}

/** Send it on in the order it was done, once it would arrive as it was meant. */
function deliver(session: BrowserSession, front: Front, event: BrowserViewInput, mac: boolean): void {
  front.held.push({ event, mac });
  release(session, front);
}

/**
 * Two things would go wrong if it were all sent at once. While a sharp picture
 * is taken the page is enlarged, so a click lands somewhere else. And on a page
 * that just loaded keys overtake a click, so a password goes in the field before.
 */
function release(session: BrowserSession, front: Front): void {
  if (front.gone || session.boxes.has(front.page)) { front.held = []; return; }
  while (front.held.length) {
    const { event, mac } = front.held[0];
    if (event.kind === 'mouse' || event.kind === 'wheel' ? front.shot : front.click) return;
    front.held.shift();
    // Something else is there by now. Letting go still counts, for a button that's down.
    if (event.kind === 'mouse' && (event.action === 'up' ? !(front.buttons & BUTTONS[event.button ?? 'left']) : !isOn(front, event.on))) continue;
    front.sent = dispatch(front, event, mac);
    if (event.kind !== 'mouse' || event.action === 'move') continue;
    // A click that opens a box isn't answered until the box is, and a stuck page doesn't answer at all.
    const click = within(front.sent, TAKEN_MS).catch(() => {});
    front.click = click;
    void click.then(() => {
      if (front.click !== click) return;
      front.click = null;
      release(session, front);
      resize(front);
    });
  }
}

/**
 * What they did on the page just before has happened, so copying gets what ⌘A
 * selected. A stuck page doesn't hold up the rest for long.
 */
async function caughtUp(front: Front | null): Promise<void> {
  if (!front) return;
  // A sharp picture holds up everything they do, and ends by itself. On a slow computer it takes over a second.
  await front.shot?.catch(() => {});
  for (const until = Date.now() + 1_000; front.held.length && !front.gone && Date.now() < until;) {
    await within((front.shot ?? front.click)!, 1_000).catch(() => {});
  }
  if (!front.gone) await within(front.sent, TAKEN_MS).catch(() => {});
}

function dispatch(front: Front, event: BrowserViewInput, mac: boolean): Promise<unknown> {
  if (event.kind === 'text') return tell(front, 'Input.insertText', { text: event.text });
  if (event.kind !== 'wheel' && event.action === 'down' && !(event.kind === 'key' && event.key === 'Escape')) {
    const behind = opensBehind(event, mac, HOME_IS_MAC);
    front.clickedAt = behind ? 0 : Date.now();
    front.clickedBehindAt = behind ? Date.now() : 0;
  }
  if (event.kind === 'key') {
    const held = event.code || event.key;
    if (event.action === 'down') front.keys.set(held, { ...event, mac });
    else front.keys.delete(held);
    return tell(front, 'Input.dispatchKeyEvent', keyEvent(event, mac, HOME_IS_MAC));
  }
  const modifiers = modifiersFor(event.modifiers, mac, HOME_IS_MAC);
  const { x, y } = event;
  if (event.kind === 'wheel') return tell(front, 'Input.dispatchMouseEvent', { type: 'mouseWheel', x, y, deltaX: event.dx, deltaY: event.dy, modifiers, buttons: front.buttons });
  if (event.action === 'move') return tell(front, 'Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none', buttons: front.buttons, modifiers });
  const button = event.button ?? 'left';
  if (event.action === 'down') front.buttons |= BUTTONS[button];
  else front.buttons &= ~BUTTONS[button];
  return tell(front, 'Input.dispatchMouseEvent', {
    type: event.action === 'down' ? 'mousePressed' : 'mouseReleased', x, y, button, buttons: front.buttons, clickCount: event.clicks ?? 1, modifiers,
  });
}

/** Let go of whatever was down, so nobody inherits a stuck key or half a drag. */
function releaseInput(front: Front): void {
  front.held = [];
  for (const key of front.keys.values()) tell(front, 'Input.dispatchKeyEvent', keyEvent({ ...key, action: 'up', modifiers: 0 }, key.mac, HOME_IS_MAC));
  for (const [button, bit] of Object.entries(BUTTONS)) {
    if (front.buttons & bit) tell(front, 'Input.dispatchMouseEvent', { type: 'mouseReleased', x: -1, y: -1, button, buttons: 0, clickCount: 1 });
  }
  front.keys.clear();
  front.buttons = 0;
}

// ── The toolbar ─────────────────────────────────────────────────────────────

export async function runBrowserCommand(viewerId: string, keyId: string, command: BrowserViewCommand): Promise<{ accepted: boolean }> {
  const viewer = viewerOf(viewerId, keyId);
  const { room } = viewer;
  const { profile } = room.identity;
  const { session } = room;
  const tab = tabOf(viewer.page);
  switch (command.kind) {
    case 'take-over': takeTab(tab); drive(viewer); return { accepted: true };
    case 'hand-back': {
      // The one they saw the button for. This screen can be on another by now.
      const handed = room.tabs.find(({ id }) => id === command.tabId);
      if (handed) { handBackTab(tabOf(handed.page), command.request); handedBack(session); }
      return { accepted: true };
    }
    case 'dismiss-request': dismissRequest(command.request); return { accepted: true };
    case 'clear-history': await clearBrowserHistory(profile); session.downloads.clear(); publish(room); return { accepted: true };
    case 'cancel-download': await session.downloads.cancel(command.id); return { accepted: true };
    case 'clear-downloads': session.downloads.clear(); publish(room); return { accepted: true };
    // Another tab is there to look at, whoever is busy in this one.
    case 'select-tab': pick(viewer, tabPage(room, command.tabId)); await sync(room); return { accepted: true };
    case 'new-tab': {
      const address = command.address ? browserAddress(command.address) : null;
      await openTab(viewer, address);
      return { accepted: true };
    }
    case 'close-tab': {
      const page = tabPage(room, command.tabId);
      if (!personInput(tabOf(page))) return { accepted: false };
      await closeTab(room, page);
      await sync(room);
      return { accepted: true };
    }
  }
  // Checked before anything moves, so a mistyped address changes nothing.
  const address = 'address' in command && command.address ? browserAddress(command.address) : null;
  if (!personInput(tab)) return { accepted: false };
  const front = frontOf(viewer);
  if (command.kind === 'hold-drop') await holdDrop(session, front, command.batch, command);
  drive(viewer);
  if (command.kind === 'hold-drop') return { accepted: true };
  if (command.kind === 'choose-files') { await giveFiles(room, command.chooser, command.batch); return { accepted: true }; }
  if (command.kind === 'drop-files') { await caughtUp(front); await dropFiles(session, command.batch); return { accepted: true }; }
  if (command.kind === 'sign-in') {
    const { page } = viewer;
    const box = passwordBoxOf(page);
    if (box?.id !== command.box) return { accepted: true };
    await signedInto(session.agent.context, page, box.url, command, () => page.goto(box.url, { waitUntil: 'commit', timeout: 20_000 })).catch(() => { /* wrong, or slow, and the page says so */ });
    publish(room);
    return { accepted: true };
  }
  if (command.kind === 'answer') {
    // The second press of a double click is for the box they saw, not the one the page opened next.
    if (session.boxes.get(viewer.page)?.id !== command.dialog) return { accepted: true };
    await answerDialog(session, viewer.page, command.accept, command.text);
    if (front) front.asked = null;
    publish(room);
    return { accepted: true };
  }
  await answerDialog(session, viewer.page, false);
  await caughtUp(front);
  if (front) releaseInput(front);
  switch (command.kind) {
    case 'go':
      session.shown = { page: viewer.page, at: Date.now(), chat: viewer.chat };
      if (front) await visit(viewer, front, address!);
      break;
    case 'stop': if (front) tell(front, 'Page.stopLoading'); break;
    case 'reload':
      if (front && isStuck(front)) await visit(viewer, front, front.page.url());
      else if (front) tell(front, 'Page.reload');
      break;
    case 'back': case 'forward': if (front) await step(front, command.kind); break;
  }
  await sync(room);
  return { accepted: true };
}

function tabPage(room: Room, tabId: string): Page {
  const tab = room.tabs.find(tab => tab.id === tabId && !tab.page.isClosed());
  if (!tab) throw new ActionError('not_found', 'That tab is already closed.');
  return tab.page;
}

/** Not by the time of day: a computer that slept meanwhile didn't wait for the page. */
const isStuck = (front: Front) => front.asked !== null && performance.now() - front.asked > BUSY_MS;

/** A stuck page can't be sent anywhere else, so a new tab takes its place. */
async function visit(viewer: Viewer, front: Front, url: string): Promise<void> {
  if (!isStuck(front)) return void tell(front, 'Page.navigate', { url });
  await openTab(viewer, url);
  await within(front.page.close(), 5_000).catch(() => {});
}

async function step(front: Front, way: 'back' | 'forward'): Promise<void> {
  const { currentIndex, entries } = await within(front.cdp.send('Page.getNavigationHistory'), 2_000);
  const entry = way === 'forward' ? entries[currentIndex + 1] : entries.slice(0, currentIndex).findLast(entry => !isBlankPage(entry.url));
  if (entry) tell(front, 'Page.navigateToHistoryEntry', { entryId: entry.id });
}

async function openTab(viewer: Viewer, address: string | null): Promise<void> {
  const { room } = viewer;
  const from = viewer.page;
  const front = frontOf(viewer);
  // Ri makes this one, however soon after a click on the page.
  if (front) front.clickedAt = front.clickedBehindAt = 0;
  const page = await within(newTab(room.session), 10_000);
  if (!from.isClosed()) takeAlong(tabOf(from), tabOf(page));
  personInput(tabOf(page));
  pick(viewer, page);
  await sync(room);
  const opened = room.fronts.get(page);
  if (address && opened) tell(opened, 'Page.navigate', { url: address });
}

async function closeTab(room: Room, page: Page): Promise<void> {
  const { session } = room;
  const open = room.tabs.filter(tab => !tab.page.isClosed()).map(tab => tab.page);
  const at = open.indexOf(page);
  // That's how someone says they're done in there.
  if (room.identity.profile === INCOGNITO && open.length < 2) return void await stopBrowser(INCOGNITO, { whole: true });
  // Closing the last one can close the browser, so there's always a tab.
  const next = openerOf(session, page) ?? open[at + 1] ?? open[at - 1] ?? await within(newTab(session), 10_000);
  if (session.front === page) session.front = next;
  for (const viewer of room.viewers) if (viewer.page === page) look(viewer, next);
  await within(page.close(), 5_000).catch(() => {});
}

// ── Files ───────────────────────────────────────────────────────────────────

/** The page wants files, which are wherever the person is. An agent gives it files its own way. */
async function offerFiles(room: Room, front: Front, asked: FileChooser): Promise<void> {
  if (!personWasLast(front.tab)) return;
  const { accept, folder } = await within(asked.element().evaluate(input => ({ accept: (input as HTMLInputElement).accept ?? '', folder: (input as HTMLInputElement).webkitdirectory })), 2_000);
  if (front.gone) return;
  room.session.choosers.set(front.page, { asked, shown: { id: randomUUID(), multiple: asked.isMultiple(), accept: accept.slice(0, 2_000), folder, site: siteName(front.page.url()) } });
  publish(room);
}

export async function uploadToBrowser(viewerId: string, keyId: string, piece: { batch: string; index: number; name: string; offset: number; data: string }): Promise<void> {
  viewerOf(viewerId, keyId);
  await addUpload(piece.batch, piece.index, piece.name, piece.offset, Buffer.from(piece.data, 'base64'));
}

/** Set on the very field that asked, whatever has happened on the page since. */
async function giveFiles(room: Room, id: string, batch: string | null): Promise<void> {
  const { session } = room;
  const [page, chooser] = [...session.choosers].find(([, { shown }]) => shown.id === id) ?? [];
  if (page) { session.choosers.delete(page); publish(room); }
  if (!batch) return;
  const files = await uploadedFiles(batch);
  try {
    if (!chooser) throw new ActionError('not_found', 'The page isn\'t asking for a file any more. Try its button again.');
    if (files.length) { await chooser.asked.setFiles(files, { timeout: 10_000 }); filledIn(session, page!); }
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
async function holdDrop(session: BrowserSession, front: Front | null, batch: string, at: BrowserViewPoint): Promise<void> {
  if (!front || !isOn(front, at.on)) throw dropAgain();
  void session.drop?.cdp.detach().catch(() => {});
  session.drop = undefined;
  const cdp = await within(session.agent.context.newCDPSession(front.page), 5_000);
  const element = await find({ cdp }, findUnder(at.x, at.y)).catch(() => null);
  const place = element && await callOn<{ x: number; y: number }>({ cdp }, element, PLACE_IN, at.x, at.y).catch(() => null);
  if (place) session.drop = { batch, page: front.page, cdp, element, ...place };
  else { void cdp.detach().catch(() => {}); throw dropAgain(); }
}

/** Give it the files, wherever on the page it is by now. Another page never gets them. */
async function dropFiles(session: BrowserSession, batch: string): Promise<void> {
  const files = await uploadedFiles(batch);
  if (!files.length) return;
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
    filledIn(session, drop.page);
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
    if (front.gone) return;
    record(room, front);
    release(room.session, front);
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
export async function captureBrowserView(viewerId: string, keyId: string, tabId: string, area?: BrowserViewArea): Promise<BrowserViewCapture | null> {
  const viewer = viewerOf(viewerId, keyId);
  const { room } = viewer;
  const front = frontOf(viewer);
  const gone = () => !front || front.gone || front.tab.id !== tabId || front.crashed || room.session.boxes.has(front.page);
  // An agent's click would land in the wrong place too, so this waits for its step to end.
  for (let waited = 0; front && !gone() && agentIsRunning(front.tab); waited += 100) {
    if (waited >= AGENT_STEP_MS) return null;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  if (gone() || !front) return null;
  for (let tries = 0; tries < SHOTS && !gone(); tries++) {
    if (tries) await Promise.all([front.taking, new Promise(resolve => setTimeout(resolve, RETAKE_MS))]);
    const after = room.frameId;
    const shot = await picture(room, front);
    if (shot && !front.gone) return { after, tabId, ...shot, ...await cutOut(shot, area) };
    // A page that's only slow isn't asked again, since the person's clicks wait meanwhile.
    if (!front.wasCut) break;
  }
  return null;
}

/** A letter they typed doesn't need the whole page again, which can be a megabyte. */
async function cutOut({ data, width, height }: Shot, area?: BrowserViewArea): Promise<Pick<BrowserViewCapture, 'data' | 'area'>> {
  if (!area) return { data, area: null };
  try {
    const picture = sharp(Buffer.from(data, 'base64'));
    const { width: across, height: down } = await picture.metadata();
    const x = across / width, y = down / height;
    // Whole pixels of it, whatever the screen's scale.
    const left = Math.max(0, Math.floor(area.left * x)), top = Math.max(0, Math.floor(area.top * y));
    const right = Math.min(across, Math.ceil((area.left + area.width) * x)), bottom = Math.min(down, Math.ceil((area.top + area.height) * y));
    if ((right - left) * (bottom - top) > (across * down) / 2) return { data, area: null };
    const part = await picture.extract({ left, top, width: right - left, height: bottom - top }).jpeg({ quality: 90 }).toBuffer();
    return { data: part.toString('base64'), area: { left: left / x, top: top / y, width: (right - left) / x, height: (bottom - top) / y } };
  } catch { return { data, area: null }; }
}

/** Where things are now, on a page that never stops moving long enough for a sharp picture. */
export async function readBrowserSpots(viewerId: string, keyId: string, tabId: string): Promise<BrowserViewSpot[] | null> {
  const viewer = viewerOf(viewerId, keyId);
  const front = frontOf(viewer);
  if (!front || front.tab.id !== tabId || front.crashed || front.shot || viewer.room.session.boxes.has(front.page)) return null;
  const found = await ask(front, READ_SPOTS).catch(() => null) as { spots: BrowserViewSpot[] } | null;
  return found?.spots ?? null;
}

/** What's on the page to point at. Looking changes nothing, so it's fine while an agent has it. */
export async function findBrowserItems(viewerId: string, keyId: string, tabId: string): Promise<PageItems | null> {
  const front = quiet(viewerOf(viewerId, keyId), tabId);
  return front && await ask(front, FIND_ITEMS).catch(() => null) as PageItems | null;
}

export async function describeBrowserItem(viewerId: string, keyId: string, tabId: string, index: number): Promise<ItemDetails | null> {
  const front = quiet(viewerOf(viewerId, keyId), tabId);
  return front && await ask(front, describeItem(index)).catch(() => null) as ItemDetails | null;
}

/** The tab they mean, if its page can answer. */
/** Mark words on the page and bring one into view. That moves the page, so not while an agent has it. */
export async function findOnBrowserPage(viewerId: string, keyId: string, tabId: string, words: string, step: FindStep): Promise<FoundWords | null> {
  const front = quiet(viewerOf(viewerId, keyId), tabId);
  if (!front || !personInput(front.tab)) return null;
  front.marked = !!words.trim();
  return await ask(front, findWords(words, step)).catch(() => null) as FoundWords | null;
}

/** What they looked for isn't left on a page they go away from, or in what an agent sees. */
function unmark(front: Front): void {
  if (!front.marked) return;
  front.marked = false;
  tell(front, 'Runtime.evaluate', { expression: findWords('', 'here') });
}

function quiet(viewer: Viewer, tabId: string): Front | null {
  const front = frontOf(viewer);
  return front && front.tab.id === tabId && !front.crashed && !viewer.room.session.boxes.has(front.page) ? front : null;
}

/** What's selected on the page, for the person's own clipboard. */
export async function copyFromBrowser(viewerId: string, keyId: string, tabId: string, cut: boolean): Promise<{ text: string }> {
  const viewer = viewerOf(viewerId, keyId);
  const { session } = viewer.room;
  const front = frontOf(viewer);
  await caughtUp(front);
  if (!front || front.gone || front.tab.id !== tabId || session.boxes.has(front.page)) return { text: '' };
  const read = await ask(front, READ_SELECTION).catch(() => null);
  const text = typeof read === 'string' ? read : '';
  if (cut && text && personInput(front.tab)) {
    for (const action of ['down', 'up'] as const) deliver(session, front, { kind: 'key', action, key: 'Backspace', code: 'Backspace', keyCode: 8, modifiers: 0 }, viewer.mac);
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
  const front = frontOf(viewer);
  await caughtUp(front);
  if (!front || front.gone || !isOn(front, at.on) || viewer.room.session.boxes.has(front.page) || !personInput(front.tab)) return null;
  try {
    const element = await find(front, findList(at.x, at.y));
    const list = element && await callOn<Omit<BrowserViewList, 'id'>>(front, element, READ_LIST);
    if (!list) return null;
    front.list = { id: randomUUID(), element };
    return { id: front.list.id, ...list };
  } catch { return null; } finally { drive(viewer); }
}

export async function chooseBrowserOption(viewerId: string, keyId: string, listId: string, index: number): Promise<{ accepted: boolean }> {
  const viewer = viewerOf(viewerId, keyId);
  const front = frontOf(viewer);
  if (front?.list?.id !== listId || viewer.room.session.boxes.has(front.page)) return { accepted: true };
  if (!personInput(front.tab)) return { accepted: false };
  filledIn(viewer.room.session, front.page);
  front.clickedAt = Date.now();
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

/** `open`: a chat has a tab there, or they left a page open. */
export function browserViewBrowsers(): Array<ListedBrowser & { open: boolean }> {
  return listBrowserIdentities().map(identity => ({ ...identity, open: hasTabsOpen(identity.profile) }));
}

/**
 * Open the page an agent asked for the person on. The request is only in
 * memory, so its card brings it back after a restart. `keyId`: the device they
 * pressed it on. What they have open on another stays as they left it.
 */
export async function openBrowserRequest(eventId: string, keyId: string): Promise<BrowserIdentity> {
  const request = readBrowserRequest(eventId);
  if (!request) throw new ActionError('not_found', 'That request is gone.');
  const { chat, view } = request;
  const identity = browserFor({ profile: view.profile });
  // The browser opens either way. At worst they pick the tab themselves.
  const showing = requestedTab(view, chat, keyId).then(page => {
    if (page) askPerson(tabOf(page), { id: eventId, chat, name: agentName(chat), reason: view.reason });
  }).catch(() => {});
  // One that has to start takes a while, and the view they open says so.
  if (await isBrowserOpen(browserOf(view.profile))) await showing;
  return identity;
}

/**
 * The person or an agent may have moved to another tab since, or it closed. In
 * a browser it was given since, it was never open. Then its site is the way in.
 */
async function requestedTab({ profile, tabId, site }: BrowserRequestView, chat: string, keyId: string): Promise<Page | null> {
  const session = await getSession({ profile, headless: getHeadlessDefault() });
  const open = openPages(session);
  let page = open.find(page => tabOf(page).id === tabId) ?? (site ? open.findLast(page => siteName(addressOf(session, page)) === site) : undefined);
  if (!page && site) {
    page = isBlankPage(addressOf(session, await frontPage(session))) ? session.front : await within(newTab(session), 10_000);
    void page.goto(browserAddress(site), { waitUntil: 'commit' }).catch(() => { /* its site is away, and the tab says so */ });
  }
  if (!page) return null;
  session.front = page;
  session.shown = { page, at: Date.now(), chat };
  session.view?.changed();
  const room = await rooms.get(profile);
  // One beside another chat isn't where they opened it.
  for (const viewer of room?.viewers ?? []) if (viewer.keyId === keyId && (!viewer.chat || viewer.chat === chat)) look(viewer, page);
  return page;
}
