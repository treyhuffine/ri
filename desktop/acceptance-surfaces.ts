/** Public Playwright/CDP targeting for Ri's main native window with two isolated
 * renderers. ElectronApplication.windows() describes renderer targets, not
 * native BrowserWindows, so it cannot establish the single-window contract. Windows a person opened
 * beside it (docs/multi-window.md) are expected only by the check that opens them. */
import assert from 'node:assert/strict';
import { isDeepStrictEqual } from 'node:util';
import type { ElectronApplication, Locator, Page } from 'playwright-core';

/** A local page's Back destroys its renderer while the authenticated view stays alive. */
export async function clickClosingPage(page: Page, control: Locator) {
  await Promise.all([
    page.waitForEvent('close'),
    control.click({ noWaitAfter: true }).catch(error => {
      // Electron can destroy this local renderer before acknowledging mouse-up.
      // The caller still verifies the authenticated window and document survive.
      if (!page.isClosed() || !(error instanceof Error)
        || !error.message.includes('Target page, context or browser has been closed')) throw error;
    }),
  ]);
}

export type LocalSurface = 'companion' | 'maintenance';

/** What a window snapshot needs of the app: running code in its main process. */
type WindowSource = Pick<ElectronApplication, 'evaluate'>;

export async function nativeWindowSnapshot(app: WindowSource, others = 0) {
  const windows = await app.evaluate(({ BrowserWindow, WebContentsView }) => BrowserWindow.getAllWindows().map(window => ({
    id: window.id, bounds: window.getBounds(), contentBounds: window.getContentBounds(),
    visible: window.isVisible(), minimized: window.isMinimized(),
    // Windows and Linux draw the menu bar inside the window. A Mac's is the screen's.
    menuBar: process.platform !== 'darwin' && window.isMenuBarVisible(),
    viewer: { id: window.webContents.id, target: window.webContents.getOrCreateDevToolsTargetId(), url: window.webContents.getURL() },
    local: window.contentView.children.filter(view => view instanceof WebContentsView && view.webContents !== window.webContents)
      .map(view => {
        const contents = (view as Electron.WebContentsView).webContents;
        return { id: contents.id, target: contents.getOrCreateDevToolsTargetId(), bounds: view.getBounds(), visible: view.getVisible(),
          separateSession: contents.session !== window.webContents.session };
      }),
  })));
  assert(windows.length >= 1 && windows.length <= 1 + others, `Ri must own ${others ? `up to ${1 + others} native BrowserWindows` : 'exactly one native BrowserWindow'}, not ${windows.length}`);
  // The main window is made first.
  return windows.reduce((main, window) => (window.id < main.id ? window : main));
}

async function pageForTarget(app: ElectronApplication, target: string): Promise<Page | undefined> {
  for (const page of app.context().pages()) {
    if (page.isClosed()) continue;
    const session = await app.context().newCDPSession(page).catch(() => undefined);
    if (!session) continue;
    try {
      const { targetInfo } = await session.send('Target.getTargetInfo');
      if (targetInfo.targetId === target) return page;
    } catch { /* A disposed local renderer can disappear during a handoff. */ }
    finally { await session.detach().catch(() => {}); }
  }
  return undefined;
}

/** Enough of the window to tell a view that never attached from one that attached showing something
 * else. Page addresses lose their query and fragment, which can carry a pairing token. */
export function describeWindow(state: Awaited<ReturnType<typeof nativeWindowSnapshot>>, views: (string | null)[] = []) {
  const address = (raw: string) => { try { const url = new URL(raw); return `${url.origin}${url.pathname}`; } catch { return raw.split(/[?#]/)[0]; } };
  return JSON.stringify({
    visible: state.visible, viewer: address(state.viewer.url),
    local: state.local.map(({ visible, bounds, separateSession }) => ({ visible, bounds, separateSession })),
    ...(views.length ? { localViews: views } : {}),
  });
}

async function findPage(app: ElectronApplication, select: (state: Awaited<ReturnType<typeof nativeWindowSnapshot>>) => string[], view?: LocalSurface, others = 0) {
  const deadline = Date.now() + 30_000;
  let seen = 'no window';
  do {
    const state = await nativeWindowSnapshot(app, others);
    const views: (string | null)[] = [];
    for (const target of select(state)) {
      const page = await pageForTarget(app, target);
      if (!page) continue;
      if (!view || await page.locator(`html[data-ri-local-view="${view}"]`).count().catch(() => 0)) {
        page.setDefaultTimeout(30_000);
        return page;
      }
      views.push(await page.evaluate(() => document.documentElement.dataset.riLocalView ?? null).catch(() => 'unreadable'));
    }
    seen = describeWindow(state, views);
    await new Promise(resolve => setTimeout(resolve, 100));
  } while (Date.now() < deadline);
  throw new Error(`Timed out finding ${view ?? 'main'} renderer attached to Ri's native window. Last seen: ${seen}`);
}

/** The app says why it gave up only in its own output (`fail` in desktop/main.ts), and a smoke run quits
 * right after. Pass its `[desktop]` lines through, so a failed run's log names the reason. */
export function relayDesktopOutput(app: ElectronApplication, label = 'ri') {
  for (const stream of [app.process().stdout, app.process().stderr]) {
    if (!stream) continue;
    let partial = '';
    stream.setEncoding('utf8');
    stream.on('data', (chunk: string) => {
      const lines = (partial + chunk).split('\n');
      partial = lines.pop() ?? '';
      for (const line of lines) if (line.startsWith('[desktop]')) console.info(`[${label}] ${line}`);
    });
  }
  return app;
}

export function viewerPage(app: ElectronApplication, others = 0) {
  return findPage(app, state => [state.viewer.target], undefined, others);
}

export function localPage(app: ElectronApplication, view: LocalSurface) {
  return findPage(app, state => state.local.filter(local => local.visible).map(local => local.target), view);
}

/** The frozen local preload exposes two bridges, but only the active document's
 * action domain may be invoked. Check the actual IPC boundary, not just copy. */
export async function assertLocalIsolation(app: ElectronApplication, page: Page, view: LocalSurface) {
  const state = await nativeWindowSnapshot(app);
  assert.equal(state.local.length, 1, 'Only one local control renderer should be attached');
  assert.notEqual(state.local[0].id, state.viewer.id);
  assert.equal(state.local[0].separateSession, true);
  assert.deepEqual(await page.evaluate(() => ({ desktop: typeof window.riDesktop,
    require: typeof (window as unknown as { require?: unknown }).require })), { desktop: 'undefined', require: 'undefined' });
  await assert.rejects(page.evaluate(async active => {
    const local = window as unknown as { riMaintenance: { request(action: string): Promise<unknown> }; riCompanion: { request(action: string): Promise<unknown> } };
    return (active === 'companion' ? local.riMaintenance : local.riCompanion).request('status');
  }, view), /Untrusted (?:maintenance|companion)/);
}

export type NativeWindowState = Awaited<ReturnType<typeof nativeWindowSnapshot>>;
const geometry = (state: NativeWindowState) => ({ id: state.id, bounds: state.bounds, contentBounds: state.contentBounds, viewer: state.viewer.id });
const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

type Rect = { x: number; y: number; width: number; height: number };
const inside = (inner: Rect, outer: Rect) => inner.x >= outer.x && inner.y >= outer.y
  && inner.x + inner.width <= outer.x + outer.width && inner.y + inner.height <= outer.y + outer.height;

/**
 * The window as a later check should find it: shown, laid out, and holding
 * still. Showing it and laying out its menu bar finish a moment after the calls
 * that start them. Under Xvfb on Linux a snapshot taken as the first renderer
 * appeared had the content below the menu bar but still the window's full
 * height, running 27 px past its bottom edge (980 tall, then 953), so the
 * window matched nothing it later became. On a computer that has just started,
 * the bar can take longer than `quietMs` to appear at all, with the content
 * filling the window until it does. A laid-out window's content lies inside its
 * frame and below its menu bar, and it stays where it is for `quietMs` while
 * shown.
 */
export async function settledWindowSnapshot(app: WindowSource, { quietMs = 500, timeoutMs = 30_000 } = {}): Promise<NativeWindowState> {
  const deadline = Date.now() + timeoutMs;
  const ready = (state: NativeWindowState) => state.visible && !state.minimized && inside(state.contentBounds, state.bounds)
    && (!state.menuBar || state.contentBounds.y > state.bounds.y);
  let last = await nativeWindowSnapshot(app);
  for (;;) {
    await pause(quietMs);
    const next = await nativeWindowSnapshot(app);
    if (ready(last) && ready(next) && isDeepStrictEqual(geometry(next), geometry(last))) return next;
    if (Date.now() >= deadline) {
      throw new Error(`Ri's window never settled: ${JSON.stringify({ visible: next.visible, minimized: next.minimized, menuBar: next.menuBar, bounds: next.bounds, contentBounds: next.contentBounds })}`);
    }
    last = next;
  }
}

/**
 * The window is the one `before` was, where it was: opening or closing local
 * controls never moves, resizes or replaces it. A layout still landing (a slow
 * runner, a window manager) gets `timeoutMs` to arrive. A change that stays fails.
 */
export async function assertSameNativeWindow(app: WindowSource, before: NativeWindowState, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  let after = await nativeWindowSnapshot(app);
  while (!isDeepStrictEqual(geometry(after), geometry(before)) && Date.now() < deadline) {
    await pause(100);
    after = await nativeWindowSnapshot(app);
  }
  assert.equal(after.id, before.id, 'Setup and the app must share the same native window');
  assert.deepEqual(after.bounds, before.bounds, 'Opening local controls must preserve window placement and size');
  assert.deepEqual(after.contentBounds, before.contentBounds, 'Local controls must preserve the title bar and content bounds');
  assert.equal(after.viewer.id, before.viewer.id, 'The authenticated renderer must stay alive');
}
