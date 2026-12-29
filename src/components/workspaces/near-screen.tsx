'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { scrollParent } from '@/lib/client/scroll-parent';

/**
 * A stretch of a long list that draws its rows only while it's near the
 * screen, and holds their place the rest of the time. A list of thousands
 * then costs what's in view, both to scroll and each time a chat changes.
 *
 * `estimate` is the height to hold before the rows have ever been drawn.
 * After that it's the height they had, so scrolling back finds everything
 * where it was.
 */
export function NearScreen({ estimate, children }: { estimate: number; children: () => ReactNode }) {
  const node = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(false);
  const [drawnHeight, setDrawnHeight] = useState<number | null>(null);

  useEffect(() => {
    const target = node.current;
    if (!target) return;
    let drawn = false;
    const watch = new IntersectionObserver((entries) => {
      const next = entries[entries.length - 1].isIntersecting;
      if (drawn && !next) setDrawnHeight(target.offsetHeight);
      drawn = next;
      setNear(next);
    }, { root: scrollParent(target), rootMargin: '800px 0px' });
    watch.observe(target);
    return () => watch.disconnect();
  }, []);

  return near
    ? <div ref={node}>{children()}</div>
    : <div ref={node} aria-hidden style={{ height: drawnHeight ?? estimate }} />;
}
