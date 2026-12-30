'use client';

import type { ActiveView } from '@/types/dashboard';
import { currentSpaceId, spacePath, spaceRecordPath } from '@/lib/spaces/document';
import { viewHref } from './active-view';
import './desktop';

/**
 * Opening something of Ri's in a window of its own (docs/multi-window.md). A
 * row names the view it opens with `opensInWindow`, and `WindowLinks`, mounted
 * once by the dashboard, does the rest for every row: ⌘-click opens it in a new
 * window, and so does right-click. In a browser that's a new tab.
 */
const OPENS = 'data-opens';

export function opensInWindow(view: ActiveView | string): { [OPENS]: string } {
  return { [OPENS]: typeof view === 'string' ? view : windowHrefOf(view) };
}

/** A view's address, in the team this page is in when it's in one. */
function windowHrefOf(view: ActiveView): string {
  const space = currentSpaceId();
  if (!space) return viewHref(view);
  if (view.kind === 'documents' && view.doc) return spaceRecordPath(space, view.doc.type, view.doc.id);
  const href = viewHref(view);
  const query = href.indexOf('?');
  return `${spacePath(space)}${query < 0 ? '' : href.slice(query)}`;
}

/** What has a job of its own inside a row. A ⌘-click there is still a click on it. */
const CONTROLS = 'a[href], button, input, textarea, [role="button"]';
/** What a right-click is about inside a row. Anywhere else on it, buttons included, is the row's. */
const OWN_MENU = 'a[href], input, textarea';

/** What opens in a new window from here, or null. A row's own button inside it says what it opens too. */
export function windowHref(target: EventTarget | null, by: 'click' | 'menu'): string | null {
  if (!(target instanceof Element)) return null;
  const row = target.closest(`[${OPENS}]`);
  const inner = target.closest(by === 'click' ? CONTROLS : OWN_MENU);
  if (!row || (inner && inner !== row && row.contains(inner))) return null;
  return row.getAttribute(OPENS);
}

/** False in a desktop app from before New Window, where a new window would only replace this page. */
export function canOpenWindow(): boolean {
  return typeof window !== 'undefined' && (!window.riDesktop || !!window.riDesktop.openWindow);
}

export function openWindow(href: string): void {
  if (window.riDesktop?.openWindow) void window.riDesktop.openWindow(href).catch(() => {});
  // Without `noopener` a browser starts the new tab with a copy of this one's session storage.
  else window.open(href, '_blank', 'noopener');
}
