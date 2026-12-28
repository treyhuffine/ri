import { describe, expect, it } from 'vitest';
import {
  closeCalendarModal,
  getCalendarModalState,
  openCalendarModal,
  toggleCalendarModal,
} from './calendar-modal';

describe('calendar modal store', () => {
  it('opens with the requested view and date, and a fresh open id each time', () => {
    openCalendarModal({ view: 'day', date: '2026-10-05' });
    const first = getCalendarModalState();
    expect(first).toMatchObject({ open: true, view: 'day', date: '2026-10-05' });

    // Each ordinary open starts on the current week, even after opening a day.
    openCalendarModal();
    expect(getCalendarModalState()).toMatchObject({ open: true, view: 'week', date: null });
    expect(getCalendarModalState().openId).toBeGreaterThan(first.openId);
  });

  it('opens the week containing a requested date when no view is specified', () => {
    openCalendarModal({ date: '2026-10-05' });
    expect(getCalendarModalState()).toMatchObject({ open: true, view: 'week', date: '2026-10-05' });
  });

  it('the calendar shortcut closes a day and reopens on the current week', () => {
    openCalendarModal({ view: 'day', date: '2026-10-05' });
    toggleCalendarModal();
    expect(getCalendarModalState().open).toBe(false);
    toggleCalendarModal();
    expect(getCalendarModalState()).toMatchObject({ open: true, view: 'week', date: null });
  });

  it('closes, and a second close changes nothing', () => {
    openCalendarModal({ view: 'week' });
    closeCalendarModal();
    const closed = getCalendarModalState();
    expect(closed.open).toBe(false);
    closeCalendarModal();
    expect(getCalendarModalState()).toBe(closed);
  });
});
