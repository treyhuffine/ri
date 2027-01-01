import type { BrowserContext, Page } from 'playwright-core';

declare global {
  interface Window { setPhoneKeyboard(height: number, pan: number): void }
}

/**
 * A phone's on-screen keyboard, which no desktop browser raises. It covers
 * the bottom of the page and shrinks `visualViewport`. When the box being
 * typed in would be under it, the phone also pans the page up by `pan`.
 *
 * Browsers differ once panned. WebKit measures `getBoundingClientRect` from
 * the part still visible (`LocalFrameView::documentToClientOffset`), Chromium
 * from the whole page, and `position: fixed` counts from the whole page in
 * both. Anything placed beside a message box has to be right in each, so this
 * moves WebKit's rectangles the way an iPhone does.
 */
export async function addPhoneKeyboard(context: BrowserContext): Promise<void> {
  await context.addInitScript(() => {
    let keyboard = 0;
    let pan = 0;
    const viewport = new EventTarget();
    Object.defineProperties(viewport, {
      width: { get: () => window.innerWidth },
      height: { get: () => window.innerHeight - keyboard },
      offsetTop: { get: () => pan },
      offsetLeft: { get: () => 0 },
      pageTop: { get: () => window.scrollY + pan },
      pageLeft: { get: () => window.scrollX },
      scale: { get: () => 1 },
    });
    Object.defineProperty(window, 'visualViewport', { configurable: true, get: () => viewport });
    window.setPhoneKeyboard = (height, by) => {
      keyboard = height;
      pan = by;
      viewport.dispatchEvent(new Event('resize'));
      viewport.dispatchEvent(new Event('scroll'));
    };
    if (!CSS.supports('-webkit-backdrop-filter', 'none')) return;
    const moved = (rect: DOMRect) => new DOMRect(rect.x, rect.y - pan, rect.width, rect.height);
    for (const proto of [Element.prototype, Range.prototype]) {
      const one = proto.getBoundingClientRect;
      const all = proto.getClientRects;
      proto.getBoundingClientRect = function (this: Element & Range) { return moved(one.call(this)); };
      proto.getClientRects = function (this: Element & Range) { return Array.from(all.call(this), moved) as unknown as DOMRectList; };
    }
  });
}

/** Raise the keyboard, panning the page just enough to keep `bottom` (a page position) above it. */
export async function raisePhoneKeyboard(page: Page, height: number, bottom: number): Promise<void> {
  await page.evaluate(([height, bottom]) => {
    window.setPhoneKeyboard(height, Math.max(0, Math.min(height, Math.ceil(bottom - (window.innerHeight - height)))));
  }, [height, bottom] as const);
}

/** The visible part of the page, in the numbers this browser's `getBoundingClientRect` uses. */
export function visibleArea(page: Page): Promise<{ top: number; bottom: number }> {
  return page.evaluate(() => {
    const { offsetTop, height } = window.visualViewport!;
    const top = CSS.supports('-webkit-backdrop-filter', 'none') ? 0 : offsetTop;
    return { top, bottom: top + height };
  });
}
