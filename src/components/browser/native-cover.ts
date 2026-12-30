/**
 * What of Ri's is over the page. A real page in the window sits above
 * everything Ri draws, so a menu or a dialog that opens over it would be
 * behind it. While one is there the page is swapped for a still picture.
 */
import { useEffect, useRef, useState, type RefObject } from 'react';

export interface Cover {
  /** A menu, a dialog or a list reaches over the page. */
  covered: boolean;
  /** Pixels kept free at the bottom for a passing message or a card in the corner, which aren't worth stopping the page for. */
  below: number;
}

/** Ri's own cards at the bottom of the window, which stay until they're dismissed, say so themselves. */
const CORNER = '[data-corner-card]';
const CLEAR: Cover = { covered: false, below: 0 };
/** Long enough for a menu to open or close. */
const SETTLE_MS = 350;

/** Look at what's over `page`, given its rectangle. */
export function coverOf(page: HTMLElement): Cover {
  const box = page.getBoundingClientRect();
  if (!box.width || !box.height) return CLEAR;
  const over = (element: Element) => {
    const rect = element.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0 && rect.left < box.right && rect.right > box.left && rect.top < box.bottom && rect.bottom > box.top;
  };
  let below = 0;
  for (const toast of document.querySelectorAll(`[data-sonner-toast], ${CORNER}`)) {
    if (toast.getAttribute('data-removed') === 'true' || !over(toast)) continue;
    below = Math.max(below, Math.min(box.height, box.bottom - toast.getBoundingClientRect().top + 8));
  }
  for (const layer of layers(page)) if (over(layer)) return { covered: true, below };
  return { covered: underSheet(page), below };
}

/** Something in the app itself drawn over it, such as a sheet over half the window or all of it. A button that only touches a corner isn't worth stopping the page for. */
function underSheet(page: HTMLElement): boolean {
  const box = page.getBoundingClientRect();
  const hidden = (x: number, y: number) => {
    const top = document.elementFromPoint(box.left + box.width * x, box.top + box.height * y);
    return !!top && !page.contains(top) && !top.contains(page) && !top.closest(`[data-sonner-toaster], ${CORNER}, [data-slot="tooltip-content"], [data-radix-popper-content-wrapper]`);
  };
  return hidden(0.5, 0.5) || [[0.02, 0.02], [0.98, 0.02], [0.02, 0.98], [0.98, 0.98]].filter(([x, y]) => hidden(x, y)).length > 1;
}

/** Everything drawn above the app: what opens at the end of the document, and the address bar's own list. */
function* layers(page: HTMLElement): Generator<Element> {
  for (const root of document.body.children) {
    if (root.contains(page) || root.tagName === 'SCRIPT' || root.tagName === 'STYLE') continue;
    for (const layer of [root, ...root.querySelectorAll(':scope > *, :scope > * > *')]) {
      // A tooltip beside the page is worth less than the page.
      if (layer.closest(`[data-sonner-toaster], ${CORNER}`) || layer.querySelector(`[data-slot="tooltip-content"], [data-sonner-toaster], ${CORNER}`) || layer.closest('[data-slot="tooltip-content"]')) continue;
      const { position, visibility, opacity } = getComputedStyle(layer);
      if ((position === 'fixed' || position === 'absolute') && visibility !== 'hidden' && opacity !== '0') yield layer;
    }
  }
  for (const list of page.closest('.ri-browser')?.querySelectorAll('.ri-overlay') ?? []) if (!page.contains(list)) yield list;
}

/** Where the page is and what's over it, looked at while anything could be moving and never in between. */
export function useCover(page: RefObject<HTMLElement | null>, changed: () => void): Cover {
  const [cover, setCover] = useState(CLEAR);
  const latest = useRef(changed);
  useEffect(() => { latest.current = changed; });
  useEffect(() => {
    const element = page.current;
    if (!element) return;
    let until = 0;
    let frame = 0;
    const look = () => {
      frame = 0;
      const next = coverOf(element);
      setCover(was => (was.covered === next.covered && was.below === next.below ? was : next));
      latest.current();
      if (performance.now() < until) frame = requestAnimationFrame(look);
    };
    const start = () => { until = performance.now() + SETTLE_MS; frame ||= requestAnimationFrame(look); };
    // Not the whole document: a chat beside this one can change many times a second.
    const portals = new MutationObserver(start);
    portals.observe(document.body, { childList: true });
    const inside = new MutationObserver(start);
    const toasts = document.querySelector('section[aria-label^="Notifications"]');
    if (toasts) inside.observe(toasts, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-removed'] });
    const bar = element.closest('.ri-browser')?.querySelector(':scope > header');
    if (bar) inside.observe(bar, { childList: true, subtree: true });
    const size = new ResizeObserver(start);
    size.observe(element);
    // One that stays as wide as a phone only moves when the panel around it is dragged.
    const around = element.closest('.ri-browser');
    if (around) size.observe(around);
    const events = ['click', 'keyup', 'pointerup', 'scroll', 'transitionrun', 'animationstart'] as const;
    for (const event of events) document.addEventListener(event, start, { capture: true, passive: true });
    window.addEventListener('resize', start);
    start();
    return () => {
      for (const observer of [portals, inside, size]) observer.disconnect();
      for (const event of events) document.removeEventListener(event, start, { capture: true });
      window.removeEventListener('resize', start);
      if (frame) cancelAnimationFrame(frame);
    };
  }, [page]);
  return cover;
}
