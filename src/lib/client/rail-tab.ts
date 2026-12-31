'use client';

import { useCallback, useSyncExternalStore } from 'react';
import { readDocumentBinding } from '@/lib/home/document-binding';
import { homeStorageIdentity } from '@/lib/home/document-scope';
import { readWindowChoice, writeWindowChoice } from './window-state';

/**
 * Which list the rail shows under its tabs.
 *
 *   - `workspace` (Agents, the default): the agent tree, each agent with its
 *     executions.
 *   - `history` (Recent): every execution, active and archived, newest first
 *     in date groups. The only list that shows archived work.
 *
 * Each window's own (window-state.ts), shared by its wide rail and collapsed
 * rail's Agents flyout so both open on the list you left. A `status` value
 * from before the Status tab was removed (its buckets live on as the header's
 * pills) reads as the default.
 *
 * Read through `useSyncExternalStore` so server render and hydration see the
 * default and the client snapshot takes over without an effect or a mismatch.
 */

export type RailTab = 'workspace' | 'history';

export const RAIL_TAB_KEY = 'ri.rail.tab';
export const DEFAULT_RAIL_TAB: RailTab = 'workspace';

const CHANGE_EVENT = 'ri:rail-tab-changed';
function storageKey() {
  const team = typeof document !== 'undefined' && ['team', 'space'].includes(document.documentElement.dataset.riAuthority ?? '');
  return homeStorageIdentity(RAIL_TAB_KEY, team ? readDocumentBinding() : null);
}

/** Narrow an unknown stored value to a tab, defaulting anything else. */
export function parseRailTab(raw: unknown): RailTab {
  return raw === 'workspace' || raw === 'history' ? raw : DEFAULT_RAIL_TAB;
}

function read(): RailTab {
  if (typeof window === 'undefined') return DEFAULT_RAIL_TAB;
  return parseRailTab(readWindowChoice(storageKey()));
}

function subscribe(onChange: () => void): () => void {
  window.addEventListener(CHANGE_EVENT, onChange);
  return () => window.removeEventListener(CHANGE_EVENT, onChange);
}

function getServerSnapshot(): RailTab {
  return DEFAULT_RAIL_TAB;
}

export function setRailTab(next: RailTab): void {
  if (typeof window === 'undefined') return;
  writeWindowChoice(storageKey(), next);
  window.dispatchEvent(new Event(CHANGE_EVENT));
}

export function useRailTab(): { tab: RailTab; setTab: (next: RailTab) => void } {
  const tab = useSyncExternalStore(subscribe, read, getServerSnapshot);
  const setTab = useCallback((next: RailTab) => setRailTab(next), []);
  return { tab, setTab };
}
