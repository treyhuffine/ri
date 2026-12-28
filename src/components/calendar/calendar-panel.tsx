"use client";

import { IconButton } from '@/components/system/icon-button';
import { Button } from '@/components/system/button';
/**
 * The phone's calendar (More, Calendar) — purely a calendar, and purely a
 * DAY: an hour axis fits a phone's width, seven columns never will. Every
 * door on a larger screen opens the full-screen calendar (`CalendarModal`),
 * and so does the Week button here where it shows (md and up). Read-only
 * over external events: the deck never renders here — it's a ranked stack,
 * not a schedule (see the retrenchment note in docs/calendar-view-spec.md).
 */

import { useEffect, useRef, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Columns3,
  RefreshCw,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import { useDayShape, usePrefetchDayShape, useRefreshDayShape } from '@/hooks/use-day-shape';
import { todayLocalDate } from '@/lib/deck/date';
import { addDaysLocal, formatDayLabel, mondayOf } from '@/lib/calendar/dates';
import { openCalendarModal } from '@/lib/client/calendar-modal';
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '@/components/system/tooltip';
import { CalendarConnectPrompt } from './calendar-connect-prompt';
import { DayView } from './day-view';
import { CalendarReadNotice } from './calendar-events-loading';

const STALE_MS = 15 * 60_000;

export function CalendarPanel() {
  const today = todayLocalDate();
  const [anchor, setAnchor] = useState(today);
  const [refreshing, setRefreshing] = useState(false);

  const { data, isPending, isPlaceholderData, isFetching, isError } = useDayShape(anchor, 1);
  const refresh = useRefreshDayShape();
  const prefetch = usePrefetchDayShape();

  // Only warm Week where its button is visible (md and up).
  useEffect(() => {
    if (window.matchMedia('(min-width: 48rem)').matches) prefetch(mondayOf(today), 7);
  }, [prefetch, today]);

  const warmedRange = useRef<string | null>(null);
  const canPrefetch = data?.status === 'ok' && !isPlaceholderData;
  useEffect(() => {
    if (!canPrefetch || warmedRange.current === anchor) return;
    warmedRange.current = anchor;
    prefetch(addDaysLocal(anchor, -1), 1);
    prefetch(addDaysLocal(anchor, 1), 1);
  }, [anchor, canPrefetch, prefetch]);

  const step = (dir: -1 | 1) => setAnchor((a) => addDaysLocal(a, dir));

  const handleRefresh = async () => {
    setRefreshing(true);
    try {
      await refresh(anchor, 1);
    } catch {
      // Keep the failure visible without replacing the known events.
    } finally {
      setRefreshing(false);
    }
  };

  const stale = data ? Date.now() - Date.parse(data.asOf) > STALE_MS : false;
  const degraded = isError || data?.status === 'degraded';

  if (data?.status === 'no_providers') {
    return <CalendarConnectPrompt />;
  }

  return (
    <TooltipProvider delayDuration={200}>
      <div className="flex flex-col h-full min-h-0">
        {/* Header */}
        <div className="flex items-center gap-2 px-3 py-1.5 border-b border-border shrink-0">
          <div className="flex items-center">
            <IconButton
              type="button"
              onClick={() => step(-1)}
              label="Previous day"
              variant="ghost"
              size="sm"
            >
              <ChevronLeft size={14} />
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
              label="Next day"
              variant="ghost"
              size="sm"
            >
              <ChevronRight size={14} />
            </IconButton>
          </div>

          <span className="text-xs font-medium text-foreground truncate">
            {formatDayLabel(anchor)}
          </span>

          <div className="flex-1" />

          {/* Week look-ahead — opens the full-screen calendar (needs width) */}
          <Button
            type="button"
            onClick={() => openCalendarModal({ view: 'week', date: anchor })}
            variant="secondary"
            size="sm"
            className="hidden md:flex items-center gap-1.5"
          >
            <Columns3 size={11} />
            Week
          </Button>

          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                onClick={handleRefresh}
                aria-label="Refresh calendar"
                aria-busy={refreshing || isFetching}
                variant="secondary"
                size="sm"
                className="relative"
              >
                <RefreshCw size={13} className={cn((refreshing || isFetching) && 'animate-spin')} />
                {(stale || degraded) && (
                  <span className="absolute top-0 right-0 w-1.5 h-1.5 rounded-full bg-amber-500/80" />
                )}
              </Button>
            </TooltipTrigger>
            <TooltipContent side="bottom">
              {data ? `Updated ${formatAsOf(data.asOf)}${degraded ? ' · some calendars unreachable' : ''}` : 'Refresh'}
            </TooltipContent>
          </Tooltip>
        </div>

        {/* Body — always the day */}
        {!(isPending || (isFetching && isPlaceholderData)) && (isError || data?.days.some((day) => !day.eventsComplete)) && <CalendarReadNotice failed={isError} availabilityUnknown={data?.days.some((day) => !day.complete) ?? true} />}
        <div className="flex-1 min-h-0">
          <DayView
            date={anchor}
            day={data?.days[0]}
            workday={data?.workday ?? { start: '09:00', end: '18:00' }}
            isToday={anchor === today}
            loading={isPending || (isFetching && isPlaceholderData)}
          />
        </div>
      </div>
    </TooltipProvider>
  );
}

function formatAsOf(asOf: string): string {
  const d = new Date(asOf);
  if (Number.isNaN(d.getTime())) return 'earlier';
  return d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}
