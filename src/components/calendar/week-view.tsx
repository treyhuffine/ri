"use client";
/**
 * The dense week: seven real columns of facts. Per day — a slim capacity
 * header (from actual busy time), all-day chips, deadline markers (tasks
 * whose hard deadline lands that day: recorded facts, not estimates), and
 * the day's timed events as compact agenda rows. No verdicts, no scores —
 * judgment stays with the reader.
 *
 * Rendered in the full-screen calendar (it needs width); the in-panel
 * calendar is day-only.
 */

import { cn } from '@/lib/utils';
import { formatMinutes, minutesToLabel, parseHhMm } from '@/lib/deck/calendar';
import { eventWindowOnDate } from '@/lib/calendar/layout';
import { formatDayLabel } from '@/lib/calendar/dates';
import type { CalendarDay, CalendarEvent } from '@/lib/calendar/types';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/system/popover';
import { eventColorStyle } from './event-color';
import { AllDayChip, DeadlineChip } from './event-card';
import { EventPopoverContent } from './event-popover';
import { WorkWorth } from './work/work-worth';
import type { WorkLayer } from './work/work-style';
import { CalendarAvailabilityUnknown, CalendarEventsLoading } from './calendar-events-loading';

export interface DeadlineMarker {
  taskId: string;
  title: string;
}

export interface WeekViewProps {
  days: CalendarDay[];
  workday: { start: string; end: string };
  today: string;
  deadlinesByDate: Map<string, DeadlineMarker[]>;
  onSelectDay: (date: string) => void;
  onOpenTask: (taskId: string) => void;
  /** With agent work on, each day also says what its work was worth (docs/work-view.md). */
  work?: WorkLayer;
  /** Free time per day, which means nothing without a calendar connected. */
  showOpen?: boolean;
  loading?: boolean;
}

export function WeekView({ days, workday, today, deadlinesByDate, onSelectDay, onOpenTask, work, showOpen = true, loading = false }: WeekViewProps) {
  const span = Math.max(1, parseHhMm(workday.end) - parseHhMm(workday.start));

  return (
    <div className="grid grid-cols-7 gap-2 h-full min-h-0 overflow-y-auto" aria-busy={loading}>
      {days.map((day) => {
        const isToday = day.date === today;
        const busyPct = Math.min(100, (day.busyMinutes / span) * 100);
        const deadlines = deadlinesByDate.get(day.date) ?? [];
        const rows = agendaRows(day);

        return (
          <div
            key={day.date}
            className={cn(
              'flex flex-col gap-1.5 rounded-lg border p-2 min-w-0',
              isToday ? 'border-primary/40 bg-primary/5' : 'border-border',
            )}
          >
            {/* Day header — click to jump to that day's view */}
            <button
              type="button"
              onClick={() => onSelectDay(day.date)}
              className="flex flex-col gap-1.5 text-left group shrink-0"
            >
              <span
                className={cn(
                  'text-[11px] font-medium group-hover:underline',
                  isToday ? 'text-primary' : 'text-foreground',
                )}
              >
                {formatDayLabel(day.date)}
              </span>
              {!loading && showOpen && !day.complete && <CalendarAvailabilityUnknown />}
              {!loading && showOpen && day.complete && (
                <>
                  <span className="relative h-1.5 rounded-full bg-muted/50 overflow-hidden">
                    <span
                      className="absolute inset-y-0 left-0 bg-muted-foreground/40"
                      style={{ width: `${busyPct}%` }}
                    />
                  </span>
                  <span className="text-[10px] text-muted-foreground">
                    {formatMinutes(day.freeMinutes)} open
                  </span>
                </>
              )}
              <WorkWorth stats={work?.days.get(day.date)?.stats} className="truncate text-[10px]" />
            </button>

            {/* All-day chips */}
            {day.allDay.map((e) => (
              <AllDayChip key={e.id} event={e} />
            ))}

            {/* Deadline markers — obligations landing on this day */}
            {deadlines.map((d) => (
              <DeadlineChip key={d.taskId} title={d.title} onOpen={() => onOpenTask(d.taskId)} />
            ))}

            {loading && <CalendarEventsLoading />}

            {/* Timed events, compact agenda rows */}
            {rows.map(({ event, startMinute }) => (
              <Popover key={`${event.id}-${startMinute}`}>
                <PopoverTrigger asChild>
                  <button data-slot="calendar-event"
                    data-counted={event.countsAsBusy ? undefined : 'false'}
                    type="button"
                    className="flex shrink-0 flex-col px-1.5 py-1 text-left transition-colors"
                    style={eventColorStyle(event.color)}
                  >
                    <span className="text-[10px] tabular-nums opacity-75">
                      {minutesToLabel(startMinute)}
                    </span>
                    <span
                      className={cn(
                        'truncate text-[11px] font-medium leading-tight',
                        event.rsvp === 'declined' && 'line-through',
                      )}
                    >
                      {event.title}
                    </span>
                  </button>
                </PopoverTrigger>
                <PopoverContent padding="none" side="bottom" align="start" className="w-auto">
                  <EventPopoverContent event={event} />
                </PopoverContent>
              </Popover>
            ))}
          </div>
        );
      })}
    </div>
  );
}

/** A day's timed events in order, with their start minute on that day. */
export function agendaRows(day: CalendarDay): Array<{ event: CalendarEvent; startMinute: number }> {
  return day.events
    .map((event) => {
      const w = eventWindowOnDate(event, day.date);
      return w ? { event, startMinute: w.startMinute } : null;
    })
    .filter((x): x is { event: CalendarEvent; startMinute: number } => x != null)
    .sort((a, b) => a.startMinute - b.startMinute);
}
