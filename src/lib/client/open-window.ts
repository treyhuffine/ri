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

/** What a click here opens, or null. A control inside the row with a job of its own isn't the row. */
export function windowHref(target: EventTarget | null): string | null {
  return target instanceof Element ? target.closest(`[${OPENS}]`)?.getAttribute(OPENS) ?? null : null;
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
