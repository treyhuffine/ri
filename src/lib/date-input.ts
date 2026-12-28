import { casual } from 'chrono-node/en';

/**
 * Read typed text ("fri", "nov 12", "11/12", "in 3 days") as a calendar date:
 * a bare `YYYY-MM-DD`, or null when nothing in it reads as a date. A date with
 * no year means the next one coming up, so "nov 1" typed on Nov 4 is next year.
 * Lives apart from `dates.ts`, which server code imports, so the parser only
 * loads where someone can type a date.
 */
export function parseTypedDate(text: string, now: Date = new Date()): string | null {
  const start = casual.parse(text, now, { forwardDate: true })[0]?.start;
  if (!start) return null;
  const part = (name: 'month' | 'day') => String(start.get(name)).padStart(2, '0');
  return `${start.get('year')}-${part('month')}-${part('day')}`;
}

const DURATION = /^(?:in\s+)?(\d+(?:\.\d+)?)\s*(m|mins?|minutes?|h|hrs?|hours?|d|days?)$/i;

export const DURATION_UNITS = ['minutes', 'hours', 'days'] as const;
export type DurationUnit = (typeof DURATION_UNITS)[number];
const UNIT_MS = { minutes: 60_000, hours: 3_600_000, days: 86_400_000 };

/** A duration is elapsed time. "1 day" is 24 hours, distinct from "until tomorrow". */
export function durationFromNow(amount: number, unit: DurationUnit, now: Date = new Date()): Date | null {
  const at = new Date(now.getTime() + amount * UNIT_MS[unit]);
  return at > now ? at : null;
}

/**
 * Read typed text as a moment to wait until ("3pm", "2h", "in 90 min",
 * "tomorrow 9am", "fri", "tonight"), or null when nothing in it reads as a
 * time still ahead. A day with no time means the start of that day, so
 * "fri" is back on Friday morning. Today with an implied time keeps it
 * ("tonight" is 10 PM).
 */
export function parseTypedMoment(text: string, now: Date = new Date()): Date | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  const duration = DURATION.exec(trimmed);
  if (duration) {
    const amount = Number(duration[1]);
    const unit = duration[2][0].toLowerCase();
    return durationFromNow(amount, unit === 'm' ? 'minutes' : unit === 'h' ? 'hours' : 'days', now);
  }
  const start = casual.parse(trimmed, now, { forwardDate: true })[0]?.start;
  if (!start) return null;
  let at = start.date();
  const sameDay = at.toDateString() === now.toDateString();
  if (!start.isCertain('hour') && !sameDay) at = new Date(at.getFullYear(), at.getMonth(), at.getDate());
  return at.getTime() > now.getTime() ? at : null;
}
