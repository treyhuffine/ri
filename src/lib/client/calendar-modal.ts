'use client';

import { useSyncExternalStore } from 'react';

/**
 * Open/close store for the full-screen calendar (`CalendarModal`). Module-level
 * like the task board: it opens from the rail, the header's next-event peek,
 * the deck's day strip, the calendar panel and ⌘K, which share no parent short
 * of the dashboard.
 *
 * Each open says what to show first: a view and a date in it. Unsaid, the view
 * is week and the date is today. `openId` changes on every open so the modal
 * starts from the request, not from where it was left the last time.
 */

export type CalendarView = 'day' | 'week';

export const DEFAULT_CALENDAR_VIEW: CalendarView = 'week';

export interface CalendarModalState {
  open: boolean;
  openId: number;
  view: CalendarView;
  date: string | null;
}

const CLOSED: CalendarModalState = { open: false, openId: 0, view: DEFAULT_CALENDAR_VIEW, date: null };

let state: CalendarModalState = CLOSED;
const listeners = new Set<() => void>();

function emit() {
  for (const listener of listeners) listener();
}

export function openCalendarModal(request: { view?: CalendarView; date?: string } = {}): void {
  state = { open: true, openId: state.openId + 1, view: request.view ?? DEFAULT_CALENDAR_VIEW, date: request.date ?? null };
  emit();
}

export function closeCalendarModal(): void {
  if (!state.open) return;
  state = { ...state, open: false };
  emit();
}

/** The calendar key (\u2318\u21E7C): open it on today, or close it. */
export function toggleCalendarModal(): void {
  if (state.open) closeCalendarModal();
  else openCalendarModal();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getCalendarModalState(): CalendarModalState {
  return state;
}

export function useCalendarModal(): CalendarModalState {
  return useSyncExternalStore(subscribe, getCalendarModalState, () => CLOSED);
}
