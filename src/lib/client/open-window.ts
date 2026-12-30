'use client';

import type { ActiveView } from '@/types/dashboard';
import { viewHref } from './active-view';

/**
 * Opening something of Ri's in a window of its own (docs/multi-window.md). A
 * row names the view it opens with `opensInWindow`, and `WindowLinks`, mounted
 * once by the dashboard, does the rest for every row: ⌘-click opens it in a new
 * window, and so does right-click. In a browser that's a new tab.
 */
const OPENS = 'data-opens';

export function opensInWindow(view: ActiveView | string): { [OPENS]: string } {
  return { [OPENS]: typeof view === 'string' ? view : viewHref(view) };
}

/** What a click here opens, or null. A control inside the row with a job of its own isn't the row. */
export function windowHref(target: EventTarget | null): string | null {
  return target instanceof Element ? target.closest(`[${OPENS}]`)?.getAttribute(OPENS) ?? null : null;
}

export function openWindow(href: string): void {
  window.open(href, '_blank');
}
