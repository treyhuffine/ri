'use client';

import { Hourglass } from 'lucide-react';
import type { ReactNode } from 'react';
import { whenAt } from '@/components/chat-ui/queue/send-later-time';
import { useStillBefore } from '@/hooks/use-still-before';

/**
 * "Waiting until 3:40 PM", in place of the working dots while the agent
 * sleeps (`waitingUntil`). Once the time passes, or with none, the working
 * line shows as ever.
 */
export function WaitingState({ until, children }: { until: string | null; children: ReactNode }) {
  const ahead = useStillBefore(until);
  if (!until || !ahead) return children;
  return (
    <div className="flex items-center gap-2 text-xs text-muted-foreground">
      <Hourglass size={12} aria-hidden className="flex-shrink-0" />
      <span>Waiting until {whenAt(until).replace(/^at /, '')}</span>
    </div>
  );
}
