'use client';

import { useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { MessageSquare, Plus } from 'lucide-react';
import { Button } from '@/components/system/button';
import type { LineAnchor } from '@/lib/github/review/types';
import { cn } from '@/lib/utils';
import { lineLabel } from './comment-gutter';
import type { PatchRow } from './patch';
import { rowFor, type Spot } from './reading-place';

const BLOCK_ROWS = 100;
/** `min-h-6`. A wrapped row is taller, and its block's measured height replaces this. */
const ROW_HEIGHT = 24;

interface RowProps {
  select: (anchor: LineAnchor) => void;
  conversations: Set<string>;
}

/**
 * A file's patch as one column. Every row is there to scroll to, however long
 * the file, but only the blocks of rows near the view are drawn. The rest
 * hold their space, so a huge file opens as fast as a small one. `reading` is
 * the line a view switch must bring back, so its block is always drawn.
 */
export function Unified({ rows, reading, heights, scroller, ...props }: RowProps & {
  rows: PatchRow[]; reading: Spot | null; heights: Map<number, number>; scroller: RefObject<HTMLDivElement | null>;
}) {
  const blocks = useMemo(() => Array.from({ length: Math.ceil(rows.length / BLOCK_ROWS) },
    (_, i) => rows.slice(i * BLOCK_ROWS, (i + 1) * BLOCK_ROWS)), [rows]);
  const kept = reading ? Math.floor(rowFor(rows, reading) / BLOCK_ROWS) : -1;
  return <div className="min-w-full py-2 font-mono text-xs leading-5">
    {blocks.map((block, i) => <RowBlock key={i} {...props} rows={block} index={i} kept={i === kept} heights={heights} scroller={scroller} />)}
  </div>;
}

function RowBlock({ rows, index, kept, heights, scroller, select, conversations }: RowProps & {
  rows: PatchRow[]; index: number; kept: boolean; heights: Map<number, number>; scroller: RefObject<HTMLDivElement | null>;
}) {
  const node = useRef<HTMLDivElement | null>(null);
  const [near, setNear] = useState(() => typeof IntersectionObserver === 'undefined');
  useEffect(() => {
    const target = node.current;
    if (!target || typeof IntersectionObserver === 'undefined') return;
    const watch = new IntersectionObserver(entries => setNear(!!entries.at(-1)?.isIntersecting),
      { root: scroller.current, rootMargin: '600px 0px' });
    // The height it really has, kept past the file's own unloading, so coming back finds everything where it was.
    const measure = new ResizeObserver(() => { if ('drawn' in target.dataset && target.offsetHeight) heights.set(index, target.offsetHeight); });
    watch.observe(target);
    measure.observe(target);
    return () => { watch.disconnect(); measure.disconnect(); };
  }, [scroller, heights, index]);
  if (!near && !kept) return <div ref={node} aria-hidden style={{ height: heights.get(index) ?? rows.length * ROW_HEIGHT }} />;
  return <div ref={node} data-drawn="">{rows.map(({ text, old, next, anchor }, i) => {
    if (!anchor) return <div key={i} className="bg-muted px-3 py-1 text-muted-foreground [overflow-wrap:anywhere]">{text}</div>;
    const hasThread = conversations.has(anchor.side + anchor.line);
    return <div key={i} data-line={anchor.side + anchor.line} data-old={old} data-next={next} className={cn('flex min-h-6 items-start gap-2 pr-2',
      text.startsWith('+') && 'bg-[var(--success-fill)]', text.startsWith('-') && 'bg-[var(--danger-fill)]')}>
      <Button variant="ghost" size="xs" aria-label={lineLabel(anchor)} onClick={() => select(anchor)} className="shrink-0 gap-1">
        {hasThread ? <MessageSquare aria-label="Has comments" /> : <Plus />}
        <span className="w-8 text-right">{old}</span><span className="w-8 text-right">{next}</span>
      </Button>
      <code className="min-w-0 whitespace-pre-wrap break-all">{text}</code>
    </div>;
  })}</div>;
}
