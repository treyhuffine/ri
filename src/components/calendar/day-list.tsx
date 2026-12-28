"use client";

import { Button } from '@/components/system/button';
/**
 * One day as a list, the List tab in Day: what the hour grid can't fit. Each
 * meeting with its whole time range, calendar (its color down the left edge),
 * location and Join, the free stretches between them, and where now falls.
 * All-day events and deadlines sit at the top. Click a meeting for its
 * details, as everywhere else.
 */

import { MapPin, Video } from 'lucide-react';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/system/popover';
import { eventWindowOnDate } from '@/lib/calendar/layout';
import type { CalendarDay, CalendarEvent } from '@/lib/calendar/types';
import { formatMinutes, minutesToLabel } from '@/lib/deck/calendar';
import { cn } from '@/lib/utils';
import { eventColorStyle } from './event-color';
import { DeadlineChip } from './event-card';
import { EventPopoverContent } from './event-popover';
import type { DeadlineMarker } from './week-view';
import { CalendarEventsLoading } from './calendar-events-loading';

/** A free stretch shorter than this isn't worth a row. */
const MIN_GAP_MINUTES = 30;

type Row =
  | { kind: 'event'; at: number; end: number; event: CalendarEvent }
  | { kind: 'gap'; at: number; minutes: number }
  | { kind: 'now'; at: number };

export function DayList({
  day,
  deadlines,
  onOpenTask,
  isToday,
  showGaps,
  loading = false,
}: {
  day: CalendarDay | undefined;
  deadlines: readonly DeadlineMarker[];
  onOpenTask: (taskId: string) => void;
  isToday: boolean;
  /** Free time means nothing without a calendar connected. */
  showGaps: boolean;
  loading?: boolean;
}) {
  if (!day) return null;
  const rows: Row[] = [];
  for (const event of day.events) {
    const w = eventWindowOnDate(event, day.date);
    if (w) rows.push({ kind: 'event', at: w.startMinute, end: w.endMinute, event });
  }
  if (showGaps && day.complete) {
    for (const g of day.gaps) if (g.minutes >= MIN_GAP_MINUTES) rows.push({ kind: 'gap', at: g.startMinute, minutes: g.minutes });
  }
  if (isToday) {
    const now = new Date();
    rows.push({ kind: 'now', at: now.getHours() * 60 + now.getMinutes() });
  }
  // Events before a gap at the same minute, and now after anything that starts then.
  const order = { event: 0, gap: 1, now: 2 } as const;
  rows.sort((a, b) => a.at - b.at || order[a.kind] - order[b.kind]);
  const hasEvents = rows.some((r) => r.kind === 'event');

  return (
    <div className="h-full overflow-y-auto pb-6 pr-1" aria-busy={loading}>
      <div className="max-w-3xl space-y-3">
        {(day.allDay.length > 0 || deadlines.length > 0) && (
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="w-28 shrink-0 text-[11px] text-muted-foreground">All day</span>
            {day.allDay.map((e) => (
              <Popover key={e.id}>
                <PopoverTrigger asChild>
                  <button data-slot="calendar-event"
                    data-counted={e.countsAsBusy ? undefined : 'false'}
                    type="button"
                    className="flex h-5 max-w-64 min-w-0 items-center px-1.5 text-left text-[11px] font-medium transition-colors"
                    style={eventColorStyle(e.color)}
                  >
                    <span className="truncate">{e.title}</span>
                  </button>
                </PopoverTrigger>
                <PopoverContent padding="none" side="bottom" align="start" className="w-auto">
                  <EventPopoverContent event={e} />
                </PopoverContent>
              </Popover>
            ))}
            {deadlines.map((d) => (
              <DeadlineChip key={d.taskId} title={d.title} onOpen={() => onOpenTask(d.taskId)} className="max-w-64" />
            ))}
          </div>
        )}

        {loading && <div className="py-4"><CalendarEventsLoading /></div>}
        {!loading && !day.complete && <p className="py-2 text-xs text-muted-foreground">Availability unknown</p>}
        {!hasEvents && !loading && day.eventsComplete ? (
          <p className="py-8 text-sm text-muted-foreground">Nothing booked.</p>
        ) : hasEvents ? (
          <ol className="space-y-1">
            {rows.map((row) =>
              row.kind === 'event' ? (
                <li key={`e-${row.event.id}-${row.at}`}>
                  <EventRow event={row.event} start={row.at} end={row.end} />
                </li>
              ) : row.kind === 'gap' ? (
                <li key={`g-${row.at}`} className="flex items-center gap-3 py-1 text-[11px] text-muted-foreground/70">
                  <span className="w-28 shrink-0 tabular-nums">{minutesToLabel(row.at)}</span>
                  <span className="h-px flex-1 border-t border-dashed border-border" aria-hidden />
                  <span>{formatMinutes(row.minutes)} free</span>
                </li>
              ) : (
                <li key="now" className="flex items-center gap-3 py-0.5 text-[11px] font-medium text-[var(--calendar-now)]" aria-label="Now">
                  <span className="w-28 shrink-0 tabular-nums">{minutesToLabel(row.at)}</span>
                  <span className="h-px flex-1 bg-[var(--calendar-now)]" aria-hidden />
                  <span>Now</span>
                </li>
              ),
            )}
          </ol>
        ) : null}
      </div>
    </div>
  );
}

function EventRow({ event, start, end }: { event: CalendarEvent; start: number; end: number }) {
  const declined = event.rsvp === 'declined';
  return (
    <div className="flex items-stretch gap-3">
      <div className="w-28 shrink-0 pt-1.5 text-[11px] tabular-nums leading-tight">
        <p className={event.countsAsBusy ? 'text-foreground' : 'text-muted-foreground'}>{minutesToLabel(start)}</p>
        <p className="text-muted-foreground">to {minutesToLabel(end)}</p>
      </div>
      <Popover>
        <PopoverTrigger asChild>
          <button data-slot="calendar-event"
            data-counted={event.countsAsBusy ? undefined : 'false'}
            type="button"
            className="flex min-w-0 flex-1 items-center gap-3 py-1.5 pr-2 pl-2.5 text-left transition-colors"
            style={eventColorStyle(event.color)}
          >
            <span className="min-w-0 flex-1">
              <span className={cn('block truncate text-sm font-medium', declined && 'line-through')}>{event.title}</span>
              <span className="flex min-w-0 items-center gap-2 text-[11px] opacity-75">
                {event.calendar && <span className="truncate">{event.calendar.name}</span>}
                {event.location && (
                  <span className="flex min-w-0 items-center gap-1">
                    <MapPin size={10} className="shrink-0" />
                    <span className="truncate">{event.location}</span>
                  </span>
                )}
              </span>
            </span>
          </button>
        </PopoverTrigger>
        <PopoverContent padding="none" side="right" align="start" className="w-auto">
          <EventPopoverContent event={event} />
        </PopoverContent>
      </Popover>
      {/* Always the same width, so every card ends at the same edge. */}
      <div className="flex w-16 shrink-0 items-center justify-end">
        {event.joinUrl && !declined && (
          <Button asChild variant="secondary" size="sm" className="flex items-center gap-1.5"><a href={event.joinUrl}
            target="_blank"
            rel="noreferrer">
            <Video size={12} />
            Join
          </a></Button>
        )}
      </div>
    </div>
  );
}
