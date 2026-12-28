'use client';

import { useEffect, useState } from 'react';
import { useDeadlines } from '@/hooks/use-tasks';
import { useDeadlineBadgeHide } from '@/lib/client/deadline-badge-hide';
import { deadlineBadge, nextBadgeChange } from '@/lib/deck/deadline-badge';

/**
 * The Deck badge's count, shared by every place that shows it, from the same
 * deadlines query as the deck's list. Reads again when a hide ends and at
 * local midnight, when snoozes end and due-today tasks turn overdue.
 */
export function useDeadlineBadge({ enabled = true }: { enabled?: boolean } = {}) {
  const { data } = useDeadlines(undefined, { enabled });
  const hide = useDeadlineBadgeHide();
  const [tick, setTick] = useState(0);

  useEffect(() => {
    const at = nextBadgeChange(hide, new Date());
    const timer = setTimeout(() => setTick((n) => n + 1), Math.max(0, at.getTime() - Date.now()) + 50);
    return () => clearTimeout(timer);
  }, [hide, tick]);

  const deadlines = enabled ? data : undefined;
  return { badge: deadlineBadge(deadlines, hide, new Date()), deadlines, hide };
}
