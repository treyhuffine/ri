'use client';

import { RailRows, type RailPlace } from '@/components/home/home-navigation';
export type { RailPlace } from '@/components/home/home-navigation';
import { openCodeReview, useCodeReviewOpen } from '@/lib/client/code-review';
import { Calendar, Clock, GitPullRequest, NotebookText, Plus, Search, SquareKanban } from 'lucide-react';
import { useAppPlaces } from '@/components/apps/use-app-places';
import { usePrefetchDayShape } from '@/hooks/use-day-shape';
import { useRunsStats } from '@/hooks/use-runs-stats';
import { openCalendarModal, useCalendarModal } from '@/lib/client/calendar-modal';
import { mondayOf } from '@/lib/calendar/dates';
import { todayLocalDate } from '@/lib/deck/date';
import { openBoard, useTaskBoardOpen } from '@/lib/client/task-board';
import { openLauncher } from './launcher/launcher-store';
import { openChatSearch } from './chat-search-store';
import { HOTKEYS } from '@/constants/commands';
import { useNeedsYouCount } from '@/components/dashboard/home-bar';
import { useDashboard } from '@/contexts/dashboard-context';




export { RailIconButton } from './rail-icon-button';

/**
 * The rail's rows above the list, as one grammar, so the wide rail and the
 * collapsed strip show the same things in the same order:
 *
 *   - **Verbs**: New chat (the launcher with no agent picked) and Search
 *     chats (every transcript, in a modal). First under the home row and
 *     fixed there, the way New chat and Search sit at the top of a chat
 *     app's sidebar.
 *   - **Places**: Apps (`use-app-places.tsx`), Board, Calendar, Notes & tasks, Code review, then
 *     Schedules and Triggers. They scroll away with the list. Code review
 *     opens beside the chat. A place with a
 *     `flyout` (Apps) opens its list beside the rail instead, on hover or
 *     click, with a chevron that says so.
 *
 * The header keeps its own CREATE (tasks, notes, quick capture) and ⌘K search
 * for now. Merging each pair into one is an open question.
 */


export function useRailPlaces({
  schedulesOpen,
  onOpenSchedules,
}: {
  schedulesOpen: boolean;
  onOpenSchedules: () => void;
}): RailPlace[] {
  const reviewOpen = useCodeReviewOpen();
  const boardOpen = useTaskBoardOpen();
  const calendarOpen = useCalendarModal().open;
  const prefetchCalendar = usePrefetchDayShape();
  const { data: runs } = useRunsStats();
  const activeRuns = runs?.activeRuns ?? 0;
  const running = activeRuns > 0 ? `${activeRuns} run${activeRuns === 1 ? '' : 's'} active` : null;
  const apps = useAppPlaces();
  const { activeView, openDocuments, homeTabs, homeTab, openHomeTab } = useDashboard();
  // Home's own tabs carry the count while you're there, so it's in one place at a time (docs/home-tabs.md).
  const needsYou = useNeedsYouCount();
  const waiting = homeTabs && homeTab === null ? needsYou : 0;

  return [
    ...apps,
    {
      id: 'board',
      label: 'Board',
      title: waiting > 0 ? `Board: ${waiting} ${waiting === 1 ? 'needs' : 'need'} you` : 'Board',
      icon: SquareKanban,
      onClick: homeTabs ? () => openHomeTab('board') : () => openBoard(),
      active: homeTabs ? homeTab === 'board' : boardOpen,
      ...(waiting > 0 ? { count: waiting, tone: 'attention' as const, countOnIcon: true } : {}),
      // Agent Activity, then Tasks, the order of the Board's views.
      shortcuts: [HOTKEYS.agentBoard.label, HOTKEYS.taskBoard.label],
    },
    {
      id: 'calendar',
      label: 'Calendar',
      title: 'Calendar',
      icon: Calendar,
      onClick: () => openCalendarModal(),
      // The week, so the calendar opens with its events, not a skeleton.
      onIntent: () => prefetchCalendar(mondayOf(todayLocalDate()), 7),
      active: calendarOpen,
      shortcuts: [HOTKEYS.calendar.label],
    },
    {
      id: 'documents',
      label: 'Notes & tasks',
      title: 'Notes & tasks',
      icon: NotebookText,
      onClick: openDocuments,
      active: activeView.kind === 'documents',
      shortcuts: [HOTKEYS.documents.label],
    },
    {
      id: 'code-review',
      label: 'Code review',
      title: 'Code review',
      icon: GitPullRequest,
      onClick: openCodeReview,
      active: reviewOpen,
    },
    {
      id: 'schedules',
      label: 'Schedules and Triggers',
      title: running ? `Schedules and Triggers: ${running}` : 'Schedules and Triggers',
      icon: Clock,
      onClick: onOpenSchedules,
      active: schedulesOpen,
      count: activeRuns > 0 ? activeRuns : undefined,
    },
  ];
}

/** The two verbs, as rows like the places. `active` never: they open something new. */
export const RAIL_VERBS: readonly RailPlace[] = [
  {
    id: 'create',
    label: 'New chat',
    title: 'New chat',
    icon: Plus,
    onClick: () => openLauncher({ workspaceId: null }),
    active: false,
    shortcuts: [HOTKEYS.newChat.label],
  },
  {
    id: 'search',
    label: 'Search chats',
    title: 'Search chats',
    icon: Search,
    onClick: () => openChatSearch(),
    active: false,
    shortcuts: [HOTKEYS.searchChats.label],
  },
];

/** The places as rows. */
export function RailPlaceRows({ places }: { places: readonly RailPlace[] }) {
  return <RailRows places={places} label="Places" />;
}

/** New chat and Search chats as rows. */
export function RailVerbRows() {
  return <RailRows places={RAIL_VERBS} label="Start" />;
}

/** The verbs and places as icons, for the collapsed strip, in the wide rail's order. */
export function RailStripActions({ places }: { places: readonly RailPlace[] }) {
  return <><RailRows places={RAIL_VERBS} label="Start" expanded={false}/><StripDivider/><RailRows places={places} label="Places" expanded={false}/></>;
}

export function StripDivider() {
  return <div aria-hidden className="my-1 h-px w-5 flex-shrink-0 bg-border/60" />;
}
