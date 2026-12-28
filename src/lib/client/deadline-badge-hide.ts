'use client';

import { useMemo, useSyncExternalStore } from 'react';
import { parseDeadlineBadgeHide, type DeadlineBadgeHide } from '@/lib/deck/deadline-badge';

/**
 * Hiding the Deck badge is remembered on this device only (localStorage), so
 * a phone still shows the count after you hide it at your desk. Every badge
 * on the device (top bar, Home's Deck tab, the phone's Deck tab) reads the
 * same value, and other windows follow through the `storage` event.
 */
export const DEADLINE_BADGE_HIDE_KEY = 'ri.deck.deadlineBadgeHide';
const CHANGE_EVENT = 'ri:deadline-badge-hide-changed';

/** Holds the value for this page when storage is unavailable. */
let fallback: string | null = null;

function readRaw(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage.getItem(DEADLINE_BADGE_HIDE_KEY);
  } catch {
    return fallback;
  }
}

function writeRaw(raw: string | null): void {
  fallback = raw;
  try {
    if (raw === null) window.localStorage.removeItem(DEADLINE_BADGE_HIDE_KEY);
    else window.localStorage.setItem(DEADLINE_BADGE_HIDE_KEY, raw);
  } catch {
    /* storage unavailable: the fallback holds for this page */
  }
  window.dispatchEvent(new Event(CHANGE_EVENT));
}

function subscribe(onChange: () => void): () => void {
  const onStorage = (e: StorageEvent) => {
    if (e.key === DEADLINE_BADGE_HIDE_KEY || e.key === null) onChange();
  };
  window.addEventListener('storage', onStorage);
  window.addEventListener(CHANGE_EVENT, onChange);
  return () => {
    window.removeEventListener('storage', onStorage);
    window.removeEventListener(CHANGE_EVENT, onChange);
  };
}

/** Hide the badge until `until`, for the tasks it counts now. */
export function hideDeadlineBadge(until: Date, taskIds: readonly string[]): void {
  const hide: DeadlineBadgeHide = { until: until.toISOString(), taskIds: [...taskIds] };
  writeRaw(JSON.stringify(hide));
}

/** Show the badge again now. */
export function showDeadlineBadge(): void {
  writeRaw(null);
}

export function useDeadlineBadgeHide(): DeadlineBadgeHide | null {
  const raw = useSyncExternalStore(subscribe, readRaw, () => null);
  return useMemo(() => parseDeadlineBadgeHide(raw), [raw]);
}
