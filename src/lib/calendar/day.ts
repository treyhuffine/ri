import { availableMinutes, computeFreeGaps, parseHhMm } from '@/lib/deck/calendar';
import { eventOverlapsDay, eventToBlock, mergeCopies } from './events';
import type { CalendarDay, CalendarEvent, CalendarReadCoverage } from './types';

/** Primary aliases remain stable when a calendar list is temporarily unavailable. */
export function calendarReadKey(read: CalendarReadCoverage): string {
  return read.calendar?.primary || read.calendarId === 'primary' || read.calendarId === 'default'
    ? `${read.providerId}:${read.connectionId}:primary`
    : `${read.providerId}:${read.connectionId}:${read.calendarId}`;
}

export function buildCalendarDay(
  date: string, observations: CalendarEvent[], workday: { start: string; end: string },
  complete: boolean, eventsComplete: boolean,
): CalendarDay {
  const events = mergeCopies(observations.filter((event) => eventOverlapsDay(event, date)))
    .sort((a, b) => new Date(a.start).getTime() - new Date(b.start).getTime());
  const timed = events.filter((event) => !event.allDay);
  const gaps = complete ? computeFreeGaps(timed.filter((event) => event.countsAsBusy).map(eventToBlock), {
    date, workdayStart: workday.start, workdayEnd: workday.end,
  }) : [];
  const freeMinutes = availableMinutes(gaps);
  return {
    date, allDay: events.filter((event) => event.allDay), events: timed, complete, eventsComplete,
    gaps, freeMinutes, largestGapMinutes: Math.max(0, ...gaps.map((gap) => gap.minutes)),
    busyMinutes: complete ? Math.max(0, parseHhMm(workday.end) - parseHhMm(workday.start) - freeMinutes) : 0,
  };
}
