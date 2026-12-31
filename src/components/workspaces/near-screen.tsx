'use client';

import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { scrollParent } from '@/lib/client/scroll-parent';

/** How far past the screen's edge still counts as near it. */
const NEAR_PX = 800;

/**
 * A stretch of a long list that draws its rows only while it's near the
 * screen, and holds their place the rest of the time. A list of thousands
 * then costs what's in view, both to scroll and each time a chat changes.
 *
 * `estimate` is the height to hold before the rows have ever been drawn.
 * After that it's the height they had, so scrolling back finds everything
 * where it was.
 *
 * `atOnce` looks for itself as it mounts, so rows that belong on screen are
 * there from the first frame instead of the one after. It reads the page for
 * each stretch, so it's for lists of dozens.
 */
export function NearScreen({ estimate, atOnce = false, children }: { estimate: number; atOnce?: boolean; children: () => ReactNode }) {
  const node = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(false);
  const [drawnHeight, setDrawnHeight] = useState<number | null>(null);

  useLayoutEffect(() => {
    const target = node.current;
    if (!atOnce || !target) return;
    const at = target.getBoundingClientRect();
    const view = scrollParent(target)?.getBoundingClientRect() ?? { top: 0, bottom: window.innerHeight };
    // eslint-disable-next-line react-hooks/set-state-in-effect -- Where it lands is only known once it's in the page, and it has to be drawn before the page is.
    if (at.bottom > view.top - NEAR_PX && at.top < view.bottom + NEAR_PX) setNear(true);
  }, [atOnce]);

  useEffect(() => {
    const target = node.current;
    if (!target) return;
    let drawn = false;
    const watch = new IntersectionObserver((entries) => {
      const next = entries[entries.length - 1].isIntersecting;
      if (drawn && !next) setDrawnHeight(target.offsetHeight);
      drawn = next;
      setNear(next);
    }, { root: scrollParent(target), rootMargin: `${NEAR_PX}px 0px` });
    watch.observe(target);
    return () => watch.disconnect();
  }, []);

  return near
    ? <div ref={node}>{children()}</div>
    : <div ref={node} aria-hidden style={{ height: drawnHeight ?? estimate }} />;
}
