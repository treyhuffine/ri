'use client';

import { useMemo } from 'react';
import { SegmentedControl } from '@/components/system/segmented-control';
import { HOTKEYS } from '@/constants/commands';
import { useDashboard } from '@/contexts/dashboard-context';
import { useActivityBuckets } from '@/hooks/use-activity-buckets';
import { workColumns } from '@/lib/sessions/work-board';
import type { HomeTab } from '@/types/dashboard';

export const HOME_TAB_LABELS: Record<HomeTab, string> = { today: 'Today', board: 'Board', work: 'My work' };

/** How many chats wait on you, the count on Board's tab. */
export function useNeedsYouCount(): number {
  const { recent } = useActivityBuckets();
  return useMemo(() => workColumns(recent).needsYou.length, [recent]);
}

/** The tabs in the top bar, on every screen, so Home is one click from a chat. */
export function HomeTabsNav() {
  const { homeTab, openHomeTab } = useDashboard();
  const needsYou = useNeedsYouCount();
  return (
    <SegmentedControl mode="choice" ariaLabel="Home" value={homeTab} onChange={openHomeTab} grow={false}
      options={[
        { value: 'today', label: HOME_TAB_LABELS.today },
        { value: 'board', label: HOME_TAB_LABELS.board, count: needsYou, hint: 'What your agents need from you', shortcut: HOTKEYS.agentBoard.label,
          ...(needsYou > 0 ? { ariaLabel: `Board, ${needsYou} ${needsYou === 1 ? 'needs' : 'need'} you` } : {}) },
        { value: 'work', label: HOME_TAB_LABELS.work },
      ]} />
  );
}
