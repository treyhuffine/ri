/**
 * Pages visited in one browser profile, for the address bar and the History
 * list. A small file beside the profile (`ri-history.json`), never cookies or
 * page content. Tabs aren't here: Chromium reopens its own.
 */
import fs from 'node:fs';
import path from 'node:path';
import { atomicWriteFileAsync } from '@/lib/config/atomic-write';
import { getBrowserProfileDir } from '@/lib/config/paths';
import { processState } from '@/lib/process-state';
import { untraced } from '@/lib/utils/untraced';
import { INCOGNITO } from './agent-profile';
import { resolveProfile } from './config';

export interface BrowserHistoryEntry {
  url: string;
  title: string;
  lastVisited: string;
}

interface Store {
  file: string;
  /** Newest last, by URL. */
  entries: Map<string, BrowserHistoryEntry>;
  timer: ReturnType<typeof setTimeout> | null;
  writing: Promise<void>;
}

const MAX_ENTRIES = 500;
const MAX_URL_CHARS = 8192;
const MAX_TITLE_CHARS = 512;
const SAVE_DELAY_MS = 300;
const stores = processState('browser.history', () => new Map<string, Store>());

function webUrl(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > MAX_URL_CHARS) return null;
  try {
    const url = new URL(value);
    return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password ? url.href : null;
  } catch { return null; }
}

const pageTitle = (value: unknown) => (typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, MAX_TITLE_CHARS) : '');

function readEntries(file: string): Map<string, BrowserHistoryEntry> {
  try {
    const saved = JSON.parse(fs.readFileSync(/* turbopackIgnore: true */ file, 'utf8')) as { history?: unknown };
    const entries = (Array.isArray(saved?.history) ? saved.history : []).flatMap((item: Partial<BrowserHistoryEntry> | null) => {
      const url = webUrl(item?.url);
      const visited = Date.parse(String(item?.lastVisited));
      return url && Number.isFinite(visited) ? [{ url, title: pageTitle(item?.title), lastVisited: new Date(visited).toISOString() }] : [];
    });
    return new Map(entries.sort((a, b) => a.lastVisited.localeCompare(b.lastVisited)).slice(-MAX_ENTRIES).map(entry => [entry.url, entry]));
  } catch { return new Map(); }
}

function storeFor(profile: string): Store {
  const file = path.join(/* turbopackIgnore: true */ getBrowserProfileDir(resolveProfile(profile)), 'ri-history.json');
  let store = stores.get(file);
  if (!store) {
    store = { file, entries: readEntries(file), timer: null, writing: Promise.resolve() };
    stores.set(file, store);
  }
  return store;
}

function save(store: Store): Promise<void> {
  if (store.timer) clearTimeout(store.timer);
  store.timer = null;
  const work = store.writing.catch(() => {}).then(() =>
    atomicWriteFileAsync(untraced(store.file), JSON.stringify({ version: 1, history: [...store.entries.values()] })));
  store.writing = work;
  return work;
}

/** Call when a page is reached or its title changes, never per picture. */
export function recordBrowserVisit(profile: string, url: string, title: string, now = Date.now()): void {
  const normalized = webUrl(url);
  if (!normalized || profile === INCOGNITO) return;
  const store = storeFor(profile);
  const previous = store.entries.get(normalized);
  store.entries.delete(normalized);
  store.entries.set(normalized, { url: normalized, title: pageTitle(title) || previous?.title || '', lastVisited: new Date(now).toISOString() });
  for (const oldest of store.entries.keys()) {
    if (store.entries.size <= MAX_ENTRIES) break;
    store.entries.delete(oldest);
  }
  if (store.timer) return;
  store.timer = setTimeout(() => void save(store).catch(() => console.warn('[browser] Browsing history could not be saved.')), SAVE_DELAY_MS);
  store.timer.unref?.();
}

export function listBrowserHistory(profile: string, query = '', limit = 50): BrowserHistoryEntry[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return [...storeFor(profile).entries.values()].reverse()
    .filter(({ url, title }) => { const text = `${title}\n${url}`.toLowerCase(); return words.every(word => text.includes(word)); })
    .slice(0, limit);
}

export async function clearBrowserHistory(profile: string): Promise<void> {
  const store = storeFor(profile);
  store.entries.clear();
  await save(store);
}

/** Its profile was deleted, and the file goes with it. */
export function forgetBrowserHistory(profile: string): void {
  const store = storeFor(profile);
  if (store.timer) clearTimeout(store.timer);
  stores.delete(store.file);
}

/** Await this before the browser closes, when a pending visit must be on disk. */
export async function flushBrowserHistory(profile: string): Promise<void> {
  const store = storeFor(profile);
  if (store.timer) await save(store);
  else await store.writing.catch(() => {});
}
