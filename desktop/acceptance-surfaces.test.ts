import { expect, it } from 'vitest';
import { assertSameNativeWindow, clickClosingPage, describeWindow, settledWindowSnapshot } from './acceptance-surfaces';

type App = Parameters<typeof settledWindowSnapshot>[0];

/** Ri's one window as CI's Linux runner reported it: a 27 px menu bar above the content. */
const shown = (content: number, { visible = true, menuBar = true, y = 49 } = {}) => ({
  id: 1, bounds: { x: 0, y: 22, width: 1280, height: 980 }, contentBounds: { x: 0, y, width: 1280, height: content },
  visible, minimized: false, menuBar, viewer: { id: 2, target: 'viewer', url: 'about:blank' }, local: [],
});

/** An app whose window passes through `states`, one per look, then stays at the last. */
function app(...states: ReturnType<typeof shown>[]): App {
  let look = 0;
  return { evaluate: async () => [states[Math.min(look++, states.length - 1)]] } as unknown as App;
}

it('takes the baseline once the window is shown and its menu bar has taken its place', async () => {
  // Xvfb, no window manager: the content sat below the menu bar at the window's full height, past its bottom
  // edge, before and after the window showed. However long that holds still, it isn't the window yet.
  const settled = await settledWindowSnapshot(app(shown(980, { visible: false }), shown(980), shown(980), shown(980), shown(953), shown(953)), { quietMs: 1 });
  expect(settled.contentBounds.height).toBe(953);
  expect(settled.visible).toBe(true);
});

it('waits for a menu bar that has not appeared yet, however long the window holds still without it', async () => {
  // A computer that has just started: shown, and filled by its content, for longer than the quiet time.
  const bare = shown(980, { y: 22 });
  const settled = await settledWindowSnapshot(app(bare, bare, bare, bare, bare, shown(953), shown(953)), { quietMs: 1 });
  expect(settled.contentBounds).toEqual({ x: 0, y: 49, width: 1280, height: 953 });
  await expect(settledWindowSnapshot(app(bare), { quietMs: 1, timeoutMs: 20 })).rejects.toThrow(/never settled: .*"menuBar":true/);
});

it('takes a window with no menu bar of its own, as on a Mac, as it is', async () => {
  const mac = shown(980, { y: 22, menuBar: false });
  expect((await settledWindowSnapshot(app(mac), { quietMs: 1 })).contentBounds.y).toBe(22);
});

it('says what the window was doing when it never holds still', async () => {
  const hidden = app(shown(953, { visible: false }));
  await expect(settledWindowSnapshot(hidden, { quietMs: 1, timeoutMs: 20 })).rejects.toThrow(/never settled: \{"visible":false/);
});

it('lets a layout still landing arrive, and fails a window that stays moved or resized', async () => {
  const before = shown(953);
  await assertSameNativeWindow(app(shown(980), shown(980), shown(953)), before);
  await expect(assertSameNativeWindow(app(shown(900)), before, 250)).rejects.toThrow('Local controls must preserve the title bar and content bounds');
  await expect(assertSameNativeWindow(app({ ...shown(953), bounds: { x: 40, y: 22, width: 1280, height: 980 } }), before, 250))
    .rejects.toThrow('Opening local controls must preserve window placement and size');
});

const closedTarget = 'locator.click: Target page, context or browser has been closed';
function closingControl({ error, closes = true }: { error?: string; closes?: boolean } = {}) {
  let isClosed = false;
  const order: string[] = [];
  let close!: () => void;
  const closed = new Promise<void>(resolve => { close = resolve; });
  const page = {
    isClosed: () => isClosed,
    waitForEvent: async () => { order.push('listen'); return closed; },
  } as unknown as Parameters<typeof clickClosingPage>[0];
  const control = {
    click: async () => {
      order.push('click');
      if (closes) { isClosed = true; close(); }
      if (error) throw new Error(error);
    },
  } as unknown as Parameters<typeof clickClosingPage>[1];
  return { page, control, order };
}

it('accepts the expected local renderer closing before its click acknowledgement', async () => {
  const { page, control } = closingControl({ error: closedTarget });
  await clickClosingPage(page, control);
  expect(page.isClosed()).toBe(true);
});

it('also waits for the local close after a successful click', async () => {
  const { page, control, order } = closingControl();
  await clickClosingPage(page, control);
  expect(page.isClosed()).toBe(true);
  expect(order).toEqual(['listen', 'click']);
});

it('does not excuse a closed-target error while the local page remains open', async () => {
  const { page, control } = closingControl({ error: closedTarget, closes: false });
  await expect(clickClosingPage(page, control)).rejects.toThrow(closedTarget);
});

it('preserves other click failures even if the page also closes', async () => {
  const { page, control } = closingControl({ error: 'button was not actionable' });
  await expect(clickClosingPage(page, control)).rejects.toThrow('button was not actionable');
});

it('describes a window without the page address query or fragment', () => {
  const state = { ...shown(953), viewer: { id: 2, target: 'viewer', url: 'https://localhost:42242/note/abc?tab=1#pair=secret' },
    local: [{ id: 3, target: 'local', bounds: { x: 0, y: 0, width: 1280, height: 953 }, visible: false, separateSession: true }] };
  const described = describeWindow(state, ['setup']);
  expect(JSON.parse(described)).toEqual({ visible: true, viewer: 'https://localhost:42242/note/abc',
    local: [{ visible: false, bounds: { x: 0, y: 0, width: 1280, height: 953 }, separateSession: true }], localViews: ['setup'] });
  expect(described).not.toContain('secret');
});
