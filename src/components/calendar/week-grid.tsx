"use client";
import { MenuAction } from '@/components/system/menu-action';

/**
 * The week as an hour-by-day grid — the familiar calendar encoding, for
 * reading the SHAPE of the week: when things cluster, which mornings are
 * safe, how days align. All-day chips and deadline markers (facts that have
 * no hour) live in a pinned header row above the grid.
 *
 * Geometry: one CSS grid (rem gutter + seven fluid day tracks); events
 * position by percentage WITHIN their day cell, vertical positions are
 * percentages of the track, and the track height is `hours × var(--hour-h)`.
 * The one length JS knows is the hour's height in rem, so a card can tell how
 * many lines of title it holds (`eventTitleLines`).
 *
 * With `work`, meetings keep the left two thirds of each day and the day's
 * work ribbon takes the rest (docs/work-view.md), so work never crowds a
 * meeting into a sliver. Each date also gets a line of what the day was worth.
 */

import { useMemo, type CSSProperties } from 'react';
import { cn } from '@/lib/utils';
import { useCalendarScroll } from './use-calendar-scroll';
import {
  FULL_DAY_BOUNDS,
  hourMarks,
  minutePct,
  packColumns,
  trackHeight,
  windowPct,
} from '@/lib/calendar/layout';
import { formatMinutes } from '@/lib/deck/calendar';
import { dayOfMonth, formatDayLabel, formatWeekday } from '@/lib/calendar/dates';
import type { CalendarDay, CalendarEvent } from '@/lib/calendar/types';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/system/popover';
import { AllDayChip, DeadlineChip, EventCard } from './event-card';
import { EventPopoverContent } from './event-popover';
import { NOW_LABEL_CLEARANCE_MINUTES, NowAcross, NowLine, NowTime } from './now-line';
import type { DeadlineMarker } from './week-view';
import { WorkWorth } from './work/work-worth';
import { WorkRibbon } from './work/work-ribbon';
import type { WorkLayer } from './work/work-style';
import { CalendarAvailabilityUnknown, CalendarEventsLoading } from './calendar-events-loading';

const GRID_COLS = 'grid-cols-[3rem_repeat(7,minmax(0,1fr))]';
/** The height of an hour, in rem (`--hour-h`). */
const HOUR_REM = 2.75;

function hourLabel(minute: number): string {
  const h24 = Math.floor(minute / 60) % 24;
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  return `${h12} ${h24 < 12 ? 'AM' : 'PM'}`;
}

export interface WeekGridProps {
  days: CalendarDay[];
  workday: { start: string; end: string };
  today: string;
  deadlinesByDate: Map<string, DeadlineMarker[]>;
  onSelectDay: (date: string) => void;
  onOpenTask: (taskId: string) => void;
  /** The work layer, when the calendar shows work. */
  work?: WorkLayer;
  /** Free time per day: only meaningful with a calendar connected. */
  showOpen?: boolean;
  loading?: boolean;
}

export function WeekGrid({ days, today, deadlinesByDate, onSelectDay, onOpenTask, work, showOpen = true, loading = false }: WeekGridProps) {
  const { scrollRef, trackRef, onScroll } = useCalendarScroll(days.map((day) => day.date).join(','), days, today, loading);
  // The full day, always — workday bounds size the DECK, not the calendar.
  const bounds = FULL_DAY_BOUNDS;
  const packed = useMemo(
    () => days.map((day) => ({ day, packed: packColumns(day.events, day.date, HOUR_REM) })),
    [days],
  );
  const hours = useMemo(() => hourMarks(bounds), [bounds]);

  const now = new Date();
  const nowMinute = now.getHours() * 60 + now.getMinutes();
  const hasToday = days.some((d) => d.date === today);
  const showNow = hasToday && nowMinute >= bounds.startMinute && nowMinute <= bounds.endMinute;


  return (
    <div className="flex flex-col h-full min-h-0" aria-busy={loading}>
      {/* Pinned header: day labels + the hour-less facts (all-day, deadlines) */}
      <div className={cn('shrink-0 grid border-b border-border/60', GRID_COLS)}>
        <div />
        {days.map((day) => {
          const isToday = day.date === today;
          const deadlines = deadlinesByDate.get(day.date) ?? [];
          return (
            <div key={day.date} className="flex min-w-0 flex-col gap-1 px-1 pb-2">
              <button
                type="button"
                onClick={() => onSelectDay(day.date)}
                aria-label={formatDayLabel(day.date)}
                className="flex min-w-0 max-w-full flex-wrap items-center gap-x-1.5 self-start rounded-[5px] text-left text-[13px] leading-5 hover:bg-[var(--hover)]"
              >
                <span className={cn(isToday ? 'font-semibold text-foreground' : 'text-muted-foreground')}>
                  {formatWeekday(day.date)}
                </span>
                <span
                  data-today={isToday || undefined}
                  className={cn(
                    'min-w-5 rounded-[5px] px-1 text-center font-semibold tabular-nums',
                    isToday ? 'bg-[var(--calendar-now)] text-white' : 'text-foreground',
                  )}
                >
                  {dayOfMonth(day.date)}
                </span>
              </button>
              {loading ? <CalendarEventsLoading /> : showOpen && !day.complete ? <CalendarAvailabilityUnknown /> : showOpen && (
                <span className="truncate text-[10px] leading-3 text-muted-foreground/80">
                  {formatMinutes(day.freeMinutes)} open
                </span>
              )}
              <WorkWorth stats={work?.days.get(day.date)?.stats} className="truncate text-[10px]" />
              {day.allDay.map((e) => (
                <AllDayChip key={e.id} event={e} />
              ))}
              {deadlines.map((d) => (
                <DeadlineChip key={d.taskId} title={d.title} onOpen={() => onOpenTask(d.taskId)} />
              ))}
            </div>
          );
        })}
      </div>

      {/* The time grid */}
      <div ref={scrollRef} onScroll={onScroll} data-slot="calendar-time-scroll" className="flex-1 overflow-y-auto">
        <div
          ref={trackRef}
          className="relative mt-2 mb-2"
          style={{ height: trackHeight(bounds), '--hour-h': `${HOUR_REM}rem` } as CSSProperties}
        >
          {/* Hour gridlines, spanning the day columns */}
          {hours.map((m) => (
            <div
              key={m}
              className="absolute left-12 right-0 border-t border-border/40"
              style={{ top: `${minutePct(m, bounds)}%` }}
            />
          ))}
          {showNow && <NowAcross topPct={minutePct(nowMinute, bounds)} className="absolute left-12 right-0" />}

          <div className={cn('absolute inset-0 grid', GRID_COLS)}>
            {/* Hour labels in the gutter */}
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

            {/* One relative cell per day; everything inside is cell-percentage */}
            {packed.map(({ day, packed: p }) => {
              const isToday = day.date === today;
              return (
                <div
                  key={day.date}
                  className={cn('relative border-l border-border/30 min-w-0', isToday && 'bg-primary/[0.025]')}
                >
                  {/* Meetings keep their own area: all of the day, or two thirds beside the ribbon. */}
                  <div className={cn('absolute inset-y-0 left-px', work ? 'w-[64%]' : 'right-0')}>
                  {p.placed.map((placed) => (
                    <EventCard key={`${placed.event.id}-${placed.startMinute}`} placed={placed} bounds={bounds} hourRem={HOUR_REM} />
                  ))}
                  {p.overflow.map((group, gi) => {
                    const { topPct, heightPct } = windowPct(group, bounds);
                    return (
                      <Popover key={`ov-${day.date}-${gi}`}>
                        <PopoverTrigger asChild>
                          <button data-native-action="ri-calendar-overflow"
                            type="button"
                            className="absolute z-20 right-[3px] w-[calc(33.333%-3px)] min-h-4 px-1 text-[11px] text-muted-foreground hover:text-foreground transition-colors"
                            style={{ top: `${topPct}%`, height: `calc(${heightPct}% - 2px)` }}
                          >
                            +{group.events.length}
                          </button>
                        </PopoverTrigger>
                        <PopoverContent padding="xs" side="left" className="w-64">
                          {group.events.map((e) => (
                            <OverflowRow key={e.id} event={e} />
                          ))}
                        </PopoverContent>
                      </Popover>
                    );
                  })}
                  </div>
                  {work?.days.get(day.date) && (
                    <WorkRibbon day={work.days.get(day.date)!} layer={work} bounds={bounds} onOpenDay={() => onSelectDay(day.date)} />
                  )}
                  {showNow && isToday && <NowLine topPct={minutePct(nowMinute, bounds)} />}
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}

function OverflowRow({ event }: { event: CalendarEvent }) {
  return (
    <Popover>
      <PopoverTrigger asChild>
        <MenuAction density="compact"
          type="button"
          className="w-full flex items-center gap-2 text-left"
        >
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
