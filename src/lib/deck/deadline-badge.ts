import type { DeadlineTask } from '@/db/types';
import { todayLocalDate } from '@/lib/deck/date';
import { calendarDaysUntil } from '@/lib/dates';

/**
 * The Deck badge: how many tasks are overdue or due today, on the top bar's
 * Deck button, the Home Deck tab and the phone's Deck tab (docs/deck-layout.md,
 * "Deadlines badge"). One count everywhere, by two rules:
 *
 * - A task snoozed past today (its "Snooze until") isn't counted. Snoozing is
 *   a decision about that task, so it stops nagging. The deadlines list still
 *   shows it, marked with the day it comes back.
 * - Hiding the badge quiets it on this device until a time, for the tasks it
 *   counted then. Any other task coming due brings it back at once, so a hide
 *   can never cover a new deadline. Hiding changes no task.
 */

/** A hide on this device: until when, and the tasks it covered. */
export interface DeadlineBadgeHide {
  /** ISO timestamp. */
  until: string;
  taskIds: string[];
}

export interface DeadlineBadge {
  /** Overdue or due today and not snoozed: what the badge counts. */
  counted: DeadlineTask[];
  /** Overdue or due today, snoozed past today. Listed, never counted. */
  snoozed: DeadlineTask[];
  overdue: number;
  dueToday: number;
  /** Something counts, and a hide on this device covers all of it. */
  hidden: boolean;
  /** What the badge shows: 0 while hidden or when nothing counts. */
  count: number;
  /** Red while anything counted is overdue, amber for due today only. */
  tone: 'late' | 'today' | null;
}

/** Snoozed past today: "Snooze until" is a later day than today. */
export function isSnoozedPastToday(task: Pick<DeadlineTask, 'resurfaceAfter'>, now: Date = new Date()): boolean {
  return !!task.resurfaceAfter && task.resurfaceAfter.slice(0, 10) > todayLocalDate(now);
}

/** Whether `hide` still covers every task in `counted`. */
export function hideCovers(hide: DeadlineBadgeHide | null, counted: readonly Pick<DeadlineTask, 'id'>[], now: Date = new Date()): boolean {
  if (!hide || counted.length === 0) return false;
  if (!(Date.parse(hide.until) > now.getTime())) return false;
  const covered = new Set(hide.taskIds);
  return counted.every((task) => covered.has(task.id));
}

export function deadlineBadge(
  deadlines: readonly DeadlineTask[] | undefined,
  hide: DeadlineBadgeHide | null,
  now: Date = new Date(),
): DeadlineBadge {
  const urgent = (deadlines ?? []).filter((task) => task.daysUntil <= 0);
  const snoozed = urgent.filter((task) => isSnoozedPastToday(task, now));
  const counted = urgent.filter((task) => !isSnoozedPastToday(task, now));
  const overdue = counted.filter((task) => task.overdue).length;
  const hidden = hideCovers(hide, counted, now);
  return {
    counted,
    snoozed,
    overdue,
    dueToday: counted.length - overdue,
    hidden,
    count: hidden ? 0 : counted.length,
    tone: counted.length === 0 ? null : overdue > 0 ? 'late' : 'today',
  };
}

/** "8 overdue, 1 due today", for labels and tooltips. */
export function deadlineBadgeSummary(badge: Pick<DeadlineBadge, 'overdue' | 'dueToday'>): string {
  return [badge.overdue > 0 && `${badge.overdue} overdue`, badge.dueToday > 0 && `${badge.dueToday} due today`]
    .filter(Boolean)
    .join(', ');
}

/** A stored hide, or null when it's missing or unreadable. */
export function parseDeadlineBadgeHide(raw: string | null | undefined): DeadlineBadgeHide | null {
  if (!raw) return null;
  try {
    const value: unknown = JSON.parse(raw);
    if (typeof value !== 'object' || value === null) return null;
    const { until, taskIds } = value as Record<string, unknown>;
    if (typeof until !== 'string' || Number.isNaN(Date.parse(until))) return null;
    if (!Array.isArray(taskIds) || !taskIds.every((id) => typeof id === 'string')) return null;
    return { until, taskIds };
  } catch {
    return null;
  }
}

/** The next moment the badge can change without new data: a hide ending or local midnight. */
export function nextBadgeChange(hide: DeadlineBadgeHide | null, now: Date = new Date()): Date {
  const midnight = startOfNextDay(now);
  const until = hide ? new Date(hide.until) : null;
  return until && until.getTime() > now.getTime() && until < midnight ? until : midnight;
}

export function startOfNextDay(now: Date = new Date()): Date {
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
}

const TIME: Intl.DateTimeFormatOptions = { hour: 'numeric', minute: '2-digit' };

function time(at: Date, short: boolean): string {
  const text = at.toLocaleTimeString('en-US', TIME);
  return short ? text.replace(':00', '') : text;
}

function isMidnight(at: Date): boolean {
  return at.getHours() === 0 && at.getMinutes() === 0;
}

/**
 * When a hide ends, in words. Long: "Until 3:00 PM today", "Until tomorrow",
 * "Until Fri, Dec 18 at 9:00 AM". Short, for the button that shows it:
 * "Until 3 PM", "Until tomorrow", "Until Fri".
 */
export function untilLabel(at: Date, now: Date = new Date(), { short = false }: { short?: boolean } = {}): string {
  const tomorrow = startOfNextDay(now);
  const dayAfter = startOfNextDay(tomorrow);
  if (at < tomorrow) return short ? `Until ${time(at, true)}` : `Until ${time(at, false)} today`;
  if (at < dayAfter) {
    if (isMidnight(at)) return 'Until tomorrow';
    return short ? `Until tomorrow ${time(at, true)}` : `Until tomorrow at ${time(at, false)}`;
  }
  const withinWeek = at.getTime() - now.getTime() < 6 * 86_400_000;
  const day = at.toLocaleDateString('en-US', withinWeek ? { weekday: 'short' } : { month: 'short', day: 'numeric' });
  if (short) return `Until ${day}`;
  const full = at.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
  return isMidnight(at) ? `Until ${full}` : `Until ${full} at ${time(at, false)}`;
}

/** The deadlines list's default window, in days ahead (`getDeadlineTasks`). */
const DEADLINE_WINDOW_DAYS = 7;

export type DeadlinePatch = { hardDeadline?: string | null; resurfaceAfter?: string | null };

/**
 * The deadlines list as it will be after `patch` lands on task `id`: a moved
 * deadline gets its new distance and place, one cleared or moved past the
 * window leaves, and a snooze is recorded. For the list's instant update
 * before the server's answer replaces it.
 */
export function applyDeadlinePatch(rows: readonly DeadlineTask[], id: string, patch: DeadlinePatch, now: Date = new Date()): DeadlineTask[] {
  const out: DeadlineTask[] = [];
  for (const row of rows) {
    if (row.id !== id) {
      out.push(row);
      continue;
    }
    let next: DeadlineTask = row;
    if ('resurfaceAfter' in patch) next = { ...next, resurfaceAfter: patch.resurfaceAfter ?? null };
    if ('hardDeadline' in patch) {
      const daysUntil = calendarDaysUntil(patch.hardDeadline, now);
      if (daysUntil === null || daysUntil > DEADLINE_WINDOW_DAYS) continue;
      next = { ...next, hardDeadline: patch.hardDeadline!, daysUntil, overdue: daysUntil < 0, dueToday: daysUntil === 0 };
    }
    out.push(next);
  }
  return 'hardDeadline' in patch ? out.sort((a, b) => a.hardDeadline.localeCompare(b.hardDeadline)) : out;
}
