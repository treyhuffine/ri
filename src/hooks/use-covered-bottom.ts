import { useSyncExternalStore, type RefObject } from 'react';
import { subscribeToVisualViewport } from './use-visual-viewport-bottom';

/**
 * How much of an element's bottom is off screen under a phone's keyboard, in
 * pixels. Nothing inside the element can find this out when it's another
 * site's frame, since the keyboard shrinks only the page's visual viewport.
 * 0 while the person has zoomed in, which shrinks it too.
 */
export function useCoveredBottom(element: RefObject<HTMLElement | null>): number {
  return useSyncExternalStore(subscribeToVisualViewport, () => coveredBottom(element.current), () => 0);
}

function coveredBottom(element: HTMLElement | null): number {
  const viewport = window.visualViewport;
  if (!element || !viewport || viewport.scale > 1.01) return 0;
  return Math.max(0, Math.round(element.getBoundingClientRect().bottom - viewport.offsetTop - viewport.height));
}
