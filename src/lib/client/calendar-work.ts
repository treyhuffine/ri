'use client';

import { useSyncExternalStore } from 'react';

/**
 * Where Ri shows work (docs/work-view.md), two switches that don't touch each
 * other, each on to start and remembered per browser:
 *
 * - **In the calendar** (`useCalendarWork`, its Agent work switch): when you
 *   and your agents worked and what it adds up to. Off, it's just a calendar.
 * - **In the top bar** (`useHudWork`, in Settings): today's hours of human
 *   work in a pill. Off hides only the pill.
 */

export const CALENDAR_WORK_KEY = 'ri.calendar.work';
export const HUD_WORK_KEY = 'ri.hud.work';

/** Anything but an explicit "0" is on. */
export function parseCalendarWork(raw: unknown): boolean {
  return raw !== '0';
}

/** A switch remembered per browser, under `key`. On to start unless `initially` says otherwise. */
export function workSwitch(key: string, initially = true) {
  const changeEvent = `ri:${key}-changed`;

  function read(): boolean {
    if (typeof window === 'undefined') return initially;
    try {
      const raw = window.localStorage.getItem(key);
      return raw === null ? initially : parseCalendarWork(raw);
    } catch {
      return initially;
    }
  }

  function subscribe(onChange: () => void): () => void {
    const onStorage = (e: StorageEvent) => {
      if (e.key === key || e.key === null) onChange();
    };
    window.addEventListener('storage', onStorage);
    window.addEventListener(changeEvent, onChange);
    return () => {
      window.removeEventListener('storage', onStorage);
      window.removeEventListener(changeEvent, onChange);
    };
  }

  function set(on: boolean): void {
    try {
      window.localStorage.setItem(key, on ? '1' : '0');
    } catch {
      /* storage unavailable: holds for this page */
    }
    window.dispatchEvent(new Event(changeEvent));
  }

  function use(): { on: boolean; setOn: (on: boolean) => void } {
    return { on: useSyncExternalStore(subscribe, read, () => initially), setOn: set };
  }

  return { set, use };
}

const calendarWork = workSwitch(CALENDAR_WORK_KEY);
const hudWork = workSwitch(HUD_WORK_KEY);

export const setCalendarWork = calendarWork.set;
export const setHudWork = hudWork.set;

export const useCalendarWork = calendarWork.use;
export const useHudWork = hudWork.use;
