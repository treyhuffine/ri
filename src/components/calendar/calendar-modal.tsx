"use client";

import { DialogPrimitive } from '@/components/system/dialog';
import {
  SegmentedControl,
  SegmentedRoot,
  SegmentedList,
  SegmentedPanel,
} from "@/components/system/segmented-control";

import { IconButton } from '@/components/system/icon-button';
import { Button } from '@/components/system/button';
/**
 * The calendar, nearly full screen, over whatever is on screen: the rail's
 * Calendar, the header's next-event peek, the deck's day strip and "Open
 * calendar" in ⌘K all open it here
 * (`openCalendarModal`). Esc, the X or a click outside leaves you exactly
 * where you were, often an execution you were watching.
 *
 * Two spans of time, opening on Week unless a link asks for Day:
 *
 *   - **Week** (the default): seven days, with task deadlines. A day's
 *     header opens that day.
 *   - **Day**: one day on an hour axis.
 *
 * And up to three tabs, also remembered: **Calendar** (the hour grid),
 * **List** (the week's days as stacked agendas, or one day as a list with
 * its free stretches) and **Report** (what got done, only with agent work
 * on).
 *
 * The Agent work switch (on to start) adds what you and your agents did:
 * the numbers at the top, a ribbon of work beside each day's meetings,
 * lanes per agent in a day, and the Report tab (docs/work-view.md). Work
 * shows with or without a calendar connected.
 *
 * Read-only over external events, like every calendar surface (see
 * docs/calendar-view-spec.md). The phone keeps its own day view (More,
 * Calendar).
 *
 * Layering matches the task board: z-40, the task slideout's own layer, so a
 * deadline opens its task on top with the calendar dimmed behind it, and on
 * desktop it starts below the header, a window drag region in the desktop app.
 * `?calendar=1` keeps it open across a reload.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { Calendar as CalendarIcon, ChevronLeft, ChevronRight, RefreshCw, X } from 'lucide-react';
import { Dialog, DialogDescription, DialogOverlay, DialogPortal, DialogTitle } from '@/components/system/dialog';
import { Switch } from '@/components/ui/switch';
import { useDashboard } from '@/contexts/dashboard-context';
import { useDayShape, usePrefetchDayShape, useRefreshDayShape } from '@/hooks/use-day-shape';
import { useTasks } from '@/hooks/use-tasks';
import { useWorkRange } from '@/hooks/use-work';
import { useCalendarWork } from '@/lib/client/calendar-work';
import { activityBins, ribbonScale } from '@/lib/work/ribbon';
import { openSettings } from '@/components/settings/settings-store';
import { calendarDayFrame } from '@/lib/calendar/cached-range';
import { viewKey } from '@/lib/client/active-view';
import {
  closeCalendarModal,
  openCalendarModal,
  useCalendarModal,
  type CalendarView,
} from '@/lib/client/calendar-modal';
import { boardStep } from '@/lib/client/home-tabs';
import { closeTaskBoard } from '@/lib/client/task-board';
import { addDaysLocal, formatDayLabel, formatWeekLabel, mondayOf } from '@/lib/calendar/dates';
import { toDateOnly } from '@/lib/dates';
import { todayLocalDate } from '@/lib/deck/date';
import { cn } from '@/lib/utils';
import { CalendarConnectPrompt } from './calendar-connect-prompt';
import { DayList } from './day-list';
import { DayView } from './day-view';
import { WeekGrid } from './week-grid';
import { WeekView, type DeadlineMarker } from './week-view';
import { WorkReport } from './work/work-report';
import { WorkStats } from './work/work-stats';
import type { WorkLayer } from './work/work-style';
import { Tip } from '@/components/ui/tip';
import { CalendarReadNotice } from './calendar-events-loading';

/**
 * `?calendar=1` keeps the calendar open across a reload and makes it linkable.
 * An app's query never holds it (`active-view.ts`), so it opens over Apps too.
 */
const CALENDAR_PARAM = 'calendar';

const STALE_MS = 15 * 60_000;

type Tab = 'calendar' | 'list' | 'report';
/** Named for the old Grid / List switch, so a remembered List still opens List. */
const TAB_KEY = 'ri.calendar.weekMode';

function readTab(): Tab {
  if (typeof window === 'undefined') return 'calendar';
  try {
    const stored = window.localStorage.getItem(TAB_KEY);
    return stored === 'list' || stored === 'report' ? stored : 'calendar';
  } catch {
    return 'calendar';
  }
}

export function CalendarModal() {
  const { open, openId, view, date } = useCalendarModal();
  const { activeView, closeAllSlideouts } = useDashboard();
  // Whatever had focus when the calendar opened (the rail's Calendar). Radix
  // hands focus back to a `Dialog.Trigger`, and this dialog has none.
  const openerRef = useRef<HTMLElement | null>(null);

  // Open from a `?calendar` link on first mount.
  useEffect(() => {
    if (new URLSearchParams(window.location.search).has(CALENDAR_PARAM)) openCalendarModal();
  }, []);

  // Reflect the open state in the URL without a router round-trip, as the
  // board does. Next fills in the rest of the state, given none of its own.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (open === params.has(CALENDAR_PARAM)) return;
    if (open) params.set(CALENDAR_PARAM, '1');
    else params.delete(CALENDAR_PARAM);
    const qs = params.toString();
    const url = window.location.pathname + (qs ? `?${qs}` : '') + window.location.hash;
    window.history.replaceState(boardStep(), '', url);
  }, [open]);

  // Going somewhere else closes it.
  const key = viewKey(activeView);
  const keyRef = useRef(key);
  useEffect(() => {
    if (keyRef.current === key) return;
    keyRef.current = key;
    closeCalendarModal();
  }, [key]);

  // One full-screen surface at a time, from a clean stack: the board and an
  // open slideout would sit under the calendar, visible but unreachable.
  useEffect(() => {
    if (!open) return;
    closeTaskBoard();
    closeAllSlideouts();
  }, [open, closeAllSlideouts]);

  return (
    <Dialog open={open} onOpenChange={(next) => (next ? openCalendarModal() : closeCalendarModal())}>
      <DialogPortal>
        <DialogOverlay className="z-40" />
        <DialogPrimitive.Content placement="custom" padding="none" data-slot="dialog-content" data-kind="calendar"
          className={cn(
            'ri-dialog-window flex flex-col overflow-hidden outline-none',
            'duration-100 data-open:animate-in data-open:fade-in-0 data-closed:animate-out data-closed:fade-out-0',
          )}
          onOpenAutoFocus={(e) => {
            // Focus the calendar, not its first control. Tab reaches the
            // toolbar first.
            e.preventDefault();
            openerRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
            (e.currentTarget as HTMLElement | null)?.focus();
          }}
          onCloseAutoFocus={(e) => {
            e.preventDefault();
            if (openerRef.current?.isConnected) openerRef.current.focus();
            openerRef.current = null;
          }}
        >
          <DialogDescription className="sr-only">
            Your calendar by week or by day, with task deadlines on the week.
          </DialogDescription>
          {/* Keyed by the open, so each open starts from what it asked for. */}
          <CalendarBody
            key={openId}
            initialView={view}
            initialDate={date ?? todayLocalDate()}
          />
        </DialogPrimitive.Content>
      </DialogPortal>
    </Dialog>
  );
}

function CalendarBody({ initialView, initialDate }: { initialView: CalendarView; initialDate: string }) {
  const today = todayLocalDate();
  const [view, setView] = useState<CalendarView>(initialView);
  // A date in what's shown: the day itself, or any day of the week.
  const [anchor, setAnchor] = useState(initialDate);
  const [tabChoice, setTabState] = useState<Tab>(readTab);
  const [refreshing, setRefreshing] = useState(false);
  const { openTask } = useDashboard();

  const monday = mondayOf(anchor);
  const start = view === 'day' ? anchor : monday;
  const days = view === 'day' ? 1 : 7;
  const { data, isPending, isError, isFetching, isPlaceholderData } = useDayShape(start, days);
  const refresh = useRefreshDayShape();
  const prefetch = usePrefetchDayShape();
  const warmedRange = useRef<string | null>(null);
  const loading = isPending || (isFetching && isPlaceholderData);
  const { on: workOn, setOn: setWorkOn } = useCalendarWork();
  const { data: workRange, isPlaceholderData: workStale, isError: workError, refetch: refetchWork } = useWorkRange(start, days, workOn);
  const currentWork = workRange?.start === start && workRange.days === days ? workRange : undefined;
  const work = useMemo<WorkLayer | undefined>(() => {
    if (!workOn || !currentWork) return undefined;
    const agents = new Map(currentWork.agents.map((a) => [a.id, a] as const));
    // Stack by series slot so colors sit in the same order every window. "Other" last.
    const order = (id: string | null) => {
      const slot = agents.get(id)?.color ?? 0;
      return slot === 0 ? 99 : slot;
    };
    const bins = new Map(currentWork.dayList.map((d) => [d.date, activityBins(d, order)] as const));
    return {
      days: new Map(currentWork.dayList.map((d) => [d.date, d] as const)),
      spansByDate: new Map(currentWork.dayList.map((d) => [d.date, d.spans] as const)),
      bins,
      agents,
      order,
      scale: ribbonScale([...bins.values()]),
    };
  }, [workOn, currentWork]);

  // The commitment calendar shows Todo and In progress deadlines. Consider
  // stays off it (it uses resurface, not the calendar).
  const { data: tasks } = useTasks({ status: ['todo', 'in_progress'] });
  const deadlinesByDate = useMemo(() => {
    const map = new Map<string, DeadlineMarker[]>();
    for (const t of tasks ?? []) {
      const due = toDateOnly(t.hardDeadline);
      if (!due) continue;
      const list = map.get(due) ?? [];
      list.push({ taskId: t.id, title: t.title });
      map.set(due, list);
    }
    return map;
  }, [tasks]);

  const setTab = useCallback((next: Tab) => {
    try {
      window.localStorage.setItem(TAB_KEY, next);
    } catch {
      // storage unavailable: the choice holds for this session
    }
    setTabState(next);
  }, []);
  // The choice holds while Report isn't there (agent work off), and comes
  // back with it. Calendar and List are always there, in Week and in Day.
  const tab: Tab = tabChoice === 'report' && !workOn ? 'calendar' : tabChoice;
  const canPrefetch = tab !== 'report' && data?.status === 'ok' && !isPlaceholderData;
  useEffect(() => {
    const key = `${start}:${days}`;
    if (!canPrefetch || warmedRange.current === key) return;
    warmedRange.current = key;
    prefetch(addDaysLocal(start, -days), days);
    prefetch(addDaysLocal(start, days), days);
  }, [start, days, canPrefetch, prefetch]);
  const tabs: { value: Tab; label: string }[] = [
    { value: 'calendar', label: 'Calendar' },
    { value: 'list', label: 'List' },
    ...(workOn ? [{ value: 'report' as const, label: 'Report' }] : []),
  ];

  const step = (dir: -1 | 1) => setAnchor((a) => addDaysLocal(a, dir * (view === 'day' ? 1 : 7)));

  const openDay = (date: string) => {
    setAnchor(date);
    setView('day');
  };

  const handleRefresh = async () => {
    setRefreshing(true);
    try {
      await refresh(start, days);
    } catch {
      // The query's failure state stays visible beside the known events.
    } finally {
      setRefreshing(false);
    }
  };

  const stale = data ? Date.now() - Date.parse(data.asOf) > STALE_MS : false;
  const degraded = isError || data?.status === 'degraded';
  const noCalendar = data?.status === 'no_providers';
  // Dates are local facts. Draw them before events arrive, and keep work and
  // deadlines visible independently of the calendar connection.
  const days_ = data?.days ?? Array.from({ length: days }, (_, i) => calendarDayFrame(addDaysLocal(start, i)));
  const showConnect = noCalendar && !workOn;

  return (
    <SegmentedRoot mode="tabs" value={tab} onChange={setTab}>
      <>
        <header
          data-slot="calendar-toolbar"
          className="flex flex-shrink-0 items-center gap-2 border-b border-border px-3 py-2"
        >
          <DialogTitle className="flex items-center gap-1.5">
            <CalendarIcon className="size-4 text-muted-foreground" />
            Calendar
          </DialogTitle>

          {!showConnect && (
            <>
              <SegmentedControl
                mode="choice"
                className="shrink-0"
                ariaLabel="View"
                value={view}
                onChange={setView}
                options={[
                  { value: "week", label: "Week" },
                  { value: "day", label: "Day" },
                ]}
              />

              <div data-slot="calendar-navigation" className="flex items-center">
                <IconButton
                  type="button"
                  onClick={() => step(-1)}
                  label={view === "day" ? "Previous day" : "Previous week"}
                  variant="ghost"
                  size="sm"
                >
                  <ChevronLeft size={15} />
                </IconButton>
                <Button
                  type="button"
                  onClick={() => setAnchor(today)}
                  variant="secondary"
                  size="sm"
                >
                  Today
                </Button>
                <IconButton
                  type="button"
                  onClick={() => step(1)}
                  label={view === "day" ? "Next day" : "Next week"}
                  variant="ghost"
                  size="sm"
                >
                  <ChevronRight size={15} />
                </IconButton>
              </div>

              <span data-slot="calendar-date" className="truncate text-[15px] font-semibold text-foreground">
                {view === "day" ? formatDayLabel(anchor) : formatWeekLabel(monday)}
              </span>
            </>
          )}

          <div data-slot="calendar-spacer" className="flex-1" />

          {noCalendar && workOn && (
            <Button
              type="button"
              onClick={() => {
                closeCalendarModal();
                openSettings("plugins");
              }}
              variant="ghost"
              size="sm"
            >
              Connect your calendar
            </Button>
          )}

          {!showConnect && <SegmentedList className="shrink-0" ariaLabel="Show" options={tabs} />}

          <Tip label="What you and your agents did: the numbers, a ribbon of work beside your meetings, and the report.">
            <label
              data-slot="calendar-work-toggle"
              className="flex cursor-pointer items-center gap-1.5 rounded-md px-1.5 py-0.5 text-[11px] font-medium text-muted-foreground transition-colors hover:text-foreground"
            >
              <Switch size="sm" checked={workOn} onCheckedChange={setWorkOn} />
              <span className={cn(workOn && "text-foreground")}>Agent work</span>
            </label>
          </Tip>

          {!showConnect && (
            <>
              <IconButton
                type="button"
                label="Refresh calendar"
                tooltip={
                  data
                    ? `Updated ${formatAsOf(data.asOf)}${degraded ? ", some calendars unreachable" : ""}`
                    : "Refresh"
                }
                onClick={handleRefresh}
                aria-busy={refreshing || isFetching}
                variant="ghost"
                size="sm"
                className="relative"
              >
                <RefreshCw size={14} className={cn((refreshing || isFetching) && "animate-spin")} />
                {(stale || degraded) && (
                  <span
                    className="absolute top-1 right-1 size-1.5 rounded-full bg-amber-500/80"
                    aria-hidden
                  />
                )}
              </IconButton>
            </>
          )}

          <DialogPrimitive.Close asChild>
            <IconButton label="Close calendar" shortcut="Esc" data-kind="close" size="sm">
              <X />
            </IconButton>
          </DialogPrimitive.Close>
        </header>

        <div className={cn("flex min-h-0 flex-1 flex-col", !showConnect && "px-4 pt-3")}>
          {workOn && !showConnect && (
            <WorkStats range={currentWork} stale={workStale} failed={workError} legend={tab === "calendar"} />
          )}
          <SegmentedPanel
            value={tab}
            asChild
            {...(showConnect
              ? { role: "region", "aria-labelledby": undefined, "aria-label": "Calendar" }
              : {})}
          >
            <div className="flex min-h-0 flex-1 flex-col">
              {!showConnect && tab !== 'report' && !loading && (isError || data?.days.some((day) => !day.eventsComplete)) && <CalendarReadNotice failed={isError} availabilityUnknown={data?.days.some((day) => !day.complete) ?? true} />}
              <div className="min-h-0 flex-1">
                {showConnect ? (
                  <CalendarConnectPrompt onConnect={closeCalendarModal} />
                ) : tab === "report" ? (
                  // A report is only actionable when it matches the dates in the toolbar.
                  currentWork ? (
                    <WorkReport range={currentWork} today={today} />
                  ) : workError ? (
                    <div className="flex items-center gap-2 py-4 text-sm text-muted-foreground">
                      <p role="status">Could not load agent work.</p>
                      <Button variant="secondary" size="sm" onClick={() => void refetchWork()}>Try again</Button>
                    </div>
                  ) : <p role="status" className="py-4 text-sm text-muted-foreground">Loading agent work</p>
                ) : view === "day" && tab === "list" ? (
                  <DayList
                    day={days_[0]}
                    deadlines={deadlinesByDate.get(anchor) ?? []}
                    onOpenTask={openTask}
                    isToday={anchor === today}
                    showGaps={!noCalendar}
                    loading={loading}
                  />
                ) : view === "day" ? (
                  <DayView
                    date={anchor}
                    day={days_[0]}
                    workday={data?.workday ?? { start: "09:00", end: "18:00" }}
                    isToday={anchor === today}
                    work={work}
                    loading={loading}
                  />
                ) : tab === "calendar" ? (
                  <WeekGrid
                    days={days_}
                    workday={data?.workday ?? { start: "09:00", end: "18:00" }}
                    today={today}
                    deadlinesByDate={deadlinesByDate}
                    onSelectDay={openDay}
                    onOpenTask={openTask}
                    work={work}
                    showOpen={!noCalendar}
                    loading={loading}
                  />
                ) : (
                  <WeekView
                    days={days_}
                    workday={data?.workday ?? { start: "09:00", end: "18:00" }}
                    today={today}
                    deadlinesByDate={deadlinesByDate}
                    onSelectDay={openDay}
                    onOpenTask={openTask}
                    work={work}
                    showOpen={!noCalendar}
                    loading={loading}
                  />
                )}
              </div>
            </div>
          </SegmentedPanel>
        </div>
      </>
    </SegmentedRoot>
  );
}

function formatAsOf(asOf: string): string {
  const d = new Date(asOf);
  if (Number.isNaN(d.getTime())) return 'earlier';
  return d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}
