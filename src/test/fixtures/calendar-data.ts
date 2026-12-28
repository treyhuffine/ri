import { addDaysLocal } from '@/lib/calendar/dates';
import { calendarCountsTime } from '@/lib/calendar/events';
import { buildCalendarDay } from '@/lib/calendar/day';
import type { CalendarEvent, CalendarRangeResult, CalendarReadCoverage } from '@/lib/calendar/types';
import type { WorkRange } from '@/lib/work/types';

export function calendarMeeting(date: string, title: string, extra: Partial<CalendarEvent> = {}): CalendarEvent {
  return {
    id: title, title, providerId: 'google', connectionId: 'fixture', uid: null,
    calendar: null, color: null, alsoOn: [], start: `${date}T09:00:00`, end: `${date}T10:00:00`,
    allDay: false, location: null, joinUrl: null, sourceUrl: null, rsvp: 'accepted',
    transparency: 'busy', countsAsBusy: true, ...extra,
  };
}

export function calendarRead(calendarId: string, events: CalendarEvent[] = [], status: CalendarReadCoverage['status'] = 'complete', busy = true): CalendarReadCoverage {
  const calendar = { id: calendarId, name: calendarId, color: null, primary: calendarId === 'primary', owned: busy };
  return {
    providerId: 'google', connectionId: 'fixture', calendarId, calendar,
    countsAsBusy: calendarCountsTime(calendar), status,
    events: events.map((event) => ({ ...event, calendar, countsAsBusy: busy && event.countsAsBusy })),
  };
}

export function calendarRange(start: string, days: number, events: CalendarEvent[] = [], age = 0, reads?: CalendarReadCoverage[]): CalendarRangeResult {
  const calendars = reads ?? [{ providerId: 'google', connectionId: 'fixture', calendarId: 'primary', calendar: null, countsAsBusy: true, status: 'complete' as const, events }];
  const workday = { start: '09:00', end: '18:00' };
  const complete = calendars.every((read) => !read.countsAsBusy || read.status === 'complete');
  const eventsComplete = calendars.every((read) => read.status === 'complete');
  return {
    status: eventsComplete ? 'ok' : 'degraded', asOf: new Date(Date.now() - age).toISOString(), providers: [], workday,
    coverage: { start, end: addDaysLocal(start, days), inventoryComplete: true, calendars },
    days: Array.from({ length: days }, (_, i) => buildCalendarDay(addDaysLocal(start, i), calendars.flatMap((read) => read.events), workday, complete, eventsComplete)),
  };
}

export function calendarWorkRange(start: string, days: number): WorkRange {
  return {
    start, days, generatedAt: new Date().toISOString(), dayList: [], agents: [], report: [`Report for ${start}`],
    totals: {
      handsOnMinutes: 0, agentMinutes: 0, whileAwayMinutes: 0, activeMinutes: 0, personHours: 0, codeHours: 0,
      codeAgentMinutes: 0, commits: 0, agents: 0, chats: 0, agentWords: 0, yourWords: 0, peak: null,
    },
  };
}
