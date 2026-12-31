'use client';

import { useEffect, useState } from 'react';
import { ThinkingDots } from './thinking-dots';
import { formatElapsed } from '@/lib/executions/duration';

interface ThinkingStateProps {
  /** ISO timestamp from which to count elapsed seconds, or null for no count. */
  since: string | null;
}

/**
 * "Agent is starting up / between turns" indicator with a live elapsed
 * counter. Renders when the runtime says a turn is in flight but no
 * assistant-side event has arrived yet (i.e., the user just sent and
 * we're waiting for the first sign of life from the agent).
 *
 * Visual is minimal on purpose: animated dots + monospaced elapsed
 * time. Reads as "the chat is thinking" rather than "data is loading,"
 * which matches what's actually happening.
 */
export function ThinkingState({ since }: ThinkingStateProps) {
  const [elapsed, setElapsed] = useState(() => secondsSince(since));

  useEffect(() => {
    if (!since) return;
    const tick = () => setElapsed(secondsSince(since));
    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, [since]);

  return (
    <div className="flex items-center gap-2 text-muted-foreground/70">
      <ThinkingDots />
      {/* It ticks every second, which a screen reader in the chat's log would read out. */}
      {since && <span aria-live="off" className="font-mono text-[11px]">{formatElapsed(elapsed)}</span>}
    </div>
  );
}

function secondsSince(iso: string | null): number {
  if (!iso) return 0;
  const t = new Date(iso).getTime();
  if (Number.isNaN(t)) return 0;
  return Math.max(0, Math.floor((Date.now() - t) / 1000));
}
