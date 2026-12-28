"use client";
import { MenuAction } from '@/components/system/menu-action';

/**
 * The hour-axis day view — the calendar rendered purely as a calendar.
 * Commitments render solid: side by side in up to three columns when they
 * start together ("+N" chip past that), drawn over a longer one when they
 * start below its words. Declined ones are struck through, and ones on a
 * calendar that doesn't take your time are faint. The deck never appears here: it's a ranked stack, not a
 * schedule (see the retrenchment note in docs/calendar-view-spec.md).
 *
 * Geometry: a two-track CSS grid (rem gutter + fluid day column); every
 * vertical position is a percentage of the track, whose height is
 * `hours × var(--hour-h)`. The hour's height in rem is the one length JS
 * knows, so a card can tell how many lines of title it holds.
 *
 * With `work`, meetings take the left third and the day's work lanes the
 * rest: you, then each agent that worked (docs/work-view.md, "Day lanes").
 */

import { useMemo, type CSSProperties } from 'react';
import { cn } from '@/lib/utils';
import { calendarDayFrame } from '@/lib/calendar/cached-range';
import { useCalendarScroll } from './use-calendar-scroll';
import {
  FULL_DAY_BOUNDS,
  eventWindowOnDate,
  hourMarks,
  minutePct,
  packColumns,
  trackHeight,
  windowPct,
} from '@/lib/calendar/layout';
import type { CalendarDay, CalendarEvent } from '@/lib/calendar/types';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/system/popover';
import { AllDayRow } from './all-day-row';
import { EventCard } from './event-card';
import { EventPopoverContent } from './event-popover';
import { NOW_LABEL_CLEARANCE_MINUTES, NowLine, NowTime } from './now-line';
import { WorkLaneHeader, WorkLaneTrack, dayLanes } from './work/work-lanes';
import type { WorkLayer } from './work/work-style';
import { CalendarEventsLoading } from './calendar-events-loading';

/** The height of an hour, in rem (`--hour-h`). */
const HOUR_REM = 3;

function hourLabel(minute: number): string {
  const h24 = Math.floor(minute / 60) % 24;
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  return `${h12} ${h24 < 12 ? 'AM' : 'PM'}`;
}

export interface DayViewProps {
  date: string;
  day: CalendarDay | undefined;
  workday: { start: string; end: string };
  isToday: boolean;
  /** The work layer, when the calendar shows work (docs/work-view.md). */
  work?: WorkLayer;
  loading?: boolean;
}

export function DayView({ date, day, isToday, work, loading = false }: DayViewProps) {
  const workDay = work?.days.get(date);
  const lanes = useMemo(() => (workDay && work ? dayLanes(workDay, work) : []), [workDay, work]);
  const showLanes = lanes.length > 0;
  const { scrollRef, trackRef, onScroll } = useCalendarScroll(date, day ? [day] : [calendarDayFrame(date)], isToday ? date : '', loading);
  // The full day, always — workday bounds size the DECK, not the calendar.
  const bounds = FULL_DAY_BOUNDS;
  const packed = useMemo(
    () => (day ? packColumns(day.events, date, HOUR_REM) : { placed: [], overflow: [] }),
    [day, date],
  );
  const hours = useMemo(() => hourMarks(bounds), [bounds]);

  const now = new Date();
  const nowMinute = now.getHours() * 60 + now.getMinutes();
  const showNow = isToday && nowMinute >= bounds.startMinute && nowMinute <= bounds.endMinute;


  return (
    <div className="flex flex-col h-full min-h-0" aria-busy={loading}>
      {loading && <div className="shrink-0 border-b border-border/50 py-2 pl-12"><CalendarEventsLoading /></div>}
      <AllDayRow events={day?.allDay ?? []} />
      {showLanes && (
        <div className="grid grid-cols-[3rem_1fr]">
          <div />
          <div className="relative">
            <div className="ml-[36%]">
              <WorkLaneHeader lanes={lanes} />
            </div>
          </div>
        </div>
      )}

      <div ref={scrollRef} onScroll={onScroll} data-slot="calendar-time-scroll" className="flex-1 overflow-y-auto">
        {/* mt-2 keeps the first hour label (offset above its gridline) unclipped */}
        <div
          ref={trackRef}
          className="relative mt-2 mb-4"
          style={{ height: trackHeight(bounds), '--hour-h': `${HOUR_REM}rem` } as CSSProperties}
        >
          {/* Hour gridlines, spanning the day column */}
          {hours.map((m) => (
            <div
              key={m}
              className="absolute left-12 right-0 border-t border-border/40"
              style={{ top: `${minutePct(m, bounds)}%` }}
            />
          ))}

          {/* Gutter + day column */}
          <div className="absolute inset-0 grid grid-cols-[3rem_1fr]">
            <div className="relative select-none">
              {hours
                .filter((m) => !showNow || Math.abs(m - nowMinute) >= NOW_LABEL_CLEARANCE_MINUTES)
                .map((m) => (
                  <span
                    key={m}
                    className="absolute right-2 -translate-y-1/2 text-[11px] leading-none text-muted-foreground"
                    style={{ top: `${minutePct(m, bounds)}%` }}
                  >
                    {hourLabel(m)}
                  </span>
                ))}
              {showNow && <NowTime topPct={minutePct(nowMinute, bounds)} minute={nowMinute} />}
            </div>

            <div className="relative">
              <div className={cn('absolute inset-y-0 left-px', showLanes ? 'w-[34%]' : 'right-0')}>
              {packed.placed.map((p) => (
                <EventCard key={`${p.event.id}-${p.startMinute}`} placed={p} bounds={bounds} hourRem={HOUR_REM} />
              ))}

              {packed.overflow.map((group, i) => (
                <Popover key={`overflow-${i}`}>
                  <PopoverTrigger asChild>
                    <button data-native-action="ri-calendar-overflow"
                      type="button"
                      className="absolute z-20 right-[3px] w-[calc(33.333%-3px)] min-h-5 px-1.5 text-[11px] text-muted-foreground hover:text-foreground transition-colors"
                      style={overflowStyle(windowPct(group, bounds))}
                    >
                      +{group.events.length} more
                    </button>
                  </PopoverTrigger>
                  <PopoverContent padding="xs" side="left" className="w-64">
                    {group.events.map((e) => (
                      <OverflowRow key={e.id} event={e} date={date} />
                    ))}
                  </PopoverContent>
                </Popover>
              ))}

              </div>
              {showLanes && workDay && (
                <div className="absolute inset-y-0 left-[36%] right-0">
                  <WorkLaneTrack lanes={lanes} day={workDay} bounds={bounds} />
                </div>
              )}
              {showNow && <NowLine topPct={minutePct(nowMinute, bounds)} />}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

function overflowStyle({ topPct, heightPct }: { topPct: number; heightPct: number }): CSSProperties {
  return { top: `${topPct}%`, height: `calc(${heightPct}% - 2px)` };
}

function OverflowRow({ event, date }: { event: CalendarEvent; date: string }) {
  const w = eventWindowOnDate(event, date);
  return (
    <Popover>
      <PopoverTrigger asChild>
        <MenuAction density="compact"
          type="button"
          className="w-full flex items-center gap-2 text-left"
        >
          <span className="text-[10px] tabular-nums text-muted-foreground/70 w-14 shrink-0">
            {w ? hourMinuteLabel(w.startMinute) : ''}
          </span>
          <span
            className={cn('flex-1 truncate text-xs', !event.countsAsBusy && 'opacity-50', event.rsvp === 'declined' && 'line-through')}
          >
            {event.title}
          </span>
        </MenuAction>
      </PopoverTrigger>
      <PopoverContent padding="none" side="left" className="w-auto">
        <EventPopoverContent event={event} />
      </PopoverContent>
    </Popover>
  );
}

function hourMinuteLabel(minute: number): string {
  const h24 = Math.floor(minute / 60) % 24;
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  const mm = String(minute % 60).padStart(2, '0');
  return `${h12}:${mm} ${h24 < 12 ? 'AM' : 'PM'}`;
}
