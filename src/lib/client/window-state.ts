'use client';

import { useCallback, useSyncExternalStore } from 'react';

/**
 * How one window is laid out (docs/multi-window.md): whether its rail is wide,
 * which list the rail shows, whether the column beside the page is open and on
 * what, and its note tabs. Two windows side by side are laid out differently on
 * purpose, so a choice made in one never moves the other.
 *
 * A choice is also remembered as the last one made, which is what a new window
 * starts from. From its first look a window keeps its own copy, so what another
 * window chooses later doesn't reach it, not even after a reload.
 *
 * Where the copy lives depends on what comes back. The desktop app names each
 * window and reopens it under the same name, so there it's kept in localStorage
 * under that name. A browser tab keeps it in sessionStorage, which is its own.
 */
const WINDOW_KEY = 'ri.window:';
const NAME_KEY = 'ri.window-name';
/** Windows closed for good leave their layout behind. Keep the ones used last. */
const WINDOWS_KEPT = 20;

/** Null when a choice had never been made anywhere the first time this window looked. */
type Values = Record<string, string | null>;
interface Kept { at: number; values: Values }

/** The desktop app's name for this window. Null in a browser. */
export function desktopWindowId(): string | null {
  return typeof window === 'undefined' ? null : window.riDesktop?.windowId ?? null;
}

/** This window's name, the same after a reload. Null when a browser keeps nothing for it. */
export function windowName(): string | null {
  const id = desktopWindowId();
  if (id || typeof window === 'undefined') return id;
  try {
    const name = window.sessionStorage.getItem(NAME_KEY) ?? Math.random().toString(36).slice(2);
    window.sessionStorage.setItem(NAME_KEY, name);
    return name;
  } catch { return null; }
}

let cached: { id: string | null; values: Values } | null = null;

function readKept(raw: string | null): Kept | null {
  try {
    const kept = raw ? JSON.parse(raw) as Kept : null;
    return kept && typeof kept.values === 'object' && kept.values ? kept : null;
  } catch { return null; }
}

function own(): Values {
  const id = desktopWindowId();
  if (cached?.id === id) return cached.values;
  let values: Values = {};
  try {
    values = readKept(id ? window.localStorage.getItem(WINDOW_KEY + id) : window.sessionStorage.getItem(WINDOW_KEY))?.values ?? {};
    if (id) forgetOldWindows(id);
  } catch { /* Storage can be off. The window still keeps its layout until it closes. */ }
  cached = { id, values };
  return values;
}

function keep(): void {
  const id = desktopWindowId();
  const text = JSON.stringify({ at: Date.now(), values: own() } satisfies Kept);
  try {
    if (id) window.localStorage.setItem(WINDOW_KEY + id, text);
    else window.sessionStorage.setItem(WINDOW_KEY, text);
  } catch { /* As above. */ }
}

function forgetOldWindows(current: string): void {
  const others = Object.keys(window.localStorage)
    .filter((key) => key.startsWith(WINDOW_KEY) && key !== WINDOW_KEY + current)
    .map((key) => ({ key, at: readKept(window.localStorage.getItem(key))?.at ?? 0 }))
    .sort((a, b) => b.at - a.at);
  for (const { key } of others.slice(WINDOWS_KEPT - 1)) window.localStorage.removeItem(key);
}

/** This window's choice, starting from the last one made anywhere. */
export function readWindowChoice(key: string): string | null {
  if (typeof window === 'undefined') return null;
  const values = own();
  if (key in values) return values[key];
  let last: string | null = null;
  try { last = window.localStorage.getItem(key); } catch { /* As above. */ }
  values[key] = last;
  keep();
  return last;
}

export function writeWindowChoice(key: string, value: string): void {
  if (typeof window === 'undefined') return;
  own()[key] = value;
  keep();
  try { window.localStorage.setItem(key, value); } catch { /* As above. */ }
}

const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };

/** One of this window's choices, for a component. */
export function useWindowChoice(key: string, fallback: string): [string, (value: string) => void] {
  const value = useSyncExternalStore(subscribe, () => readWindowChoice(key) ?? fallback, () => fallback);
  const set = useCallback((next: string) => {
    writeWindowChoice(key, next);
    for (const listener of listeners) listener();
  }, [key]);
  return [value, set];
}

/**
 * What this window has open, such as its note tabs, which are nobody else's: a
 * new window of the desktop app starts without them, and a restart brings each
 * window's own back. A browser can't tell a restart from a new tab, so there
 * they start from the last ones.
 */
export function readWindowOpen(key: string): string | null {
  return desktopWindowId() ? own()[key] ?? null : readWindowChoice(key);
}

export function writeWindowOpen(key: string, value: string): void {
  if (!desktopWindowId()) { writeWindowChoice(key, value); return; }
  own()[key] = value;
  keep();
}

/** For tests: this page is a different window now. */
export function _resetWindowState(): void { cached = null; }
