import { useLayoutEffect, useState, type RefObject } from 'react';
import { useVisualViewportBottom } from './use-visual-viewport-bottom';

/**
 * How much of an element's bottom is off screen under a phone's keyboard, in
 * pixels. Nothing inside the element can find this out when it's another
 * site's frame, since the keyboard shrinks only the page's visual viewport.
 * 0 while the person has zoomed in, which shrinks it too.
 */
export function useCoveredBottom(element: RefObject<HTMLElement | null>): number {
  const visible = useVisualViewportBottom();
  const [covered, setCovered] = useState(0);
  useLayoutEffect(() => {
    const bottom = element.current?.getBoundingClientRect().bottom;
    const zoomed = (window.visualViewport?.scale ?? 1) > 1.01;
    setCovered(visible === null || bottom === undefined || zoomed ? 0 : Math.max(0, Math.round(bottom - visible)));
  }, [element, visible]);
  return covered;
}
