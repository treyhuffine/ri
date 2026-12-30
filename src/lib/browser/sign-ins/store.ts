/**
 * The Home's record of the person's sign-ins: what their browser here and the
 * ones in their desktop apps agree on. It's a private file in the browser
 * profile it belongs to, beside Chromium's own, so forgetting the profile
 * forgets it, and it stays out of backups like the rest of `.config`. It's
 * locked with this Home's own key, so a copy of the file says nothing.
 */
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { atomicWriteFileAsync } from '@/lib/config/atomic-write';
import { getBrowserProfileDir } from '@/lib/config/paths';
import { processState } from '@/lib/process-state';
import { untraced } from '@/lib/utils/untraced';
import { homeKeys } from './home-keys';
import { lock, secretAtHome, unlock } from './lock';
import { acceptable, isOver, readCookie, type SignInKey } from './model';
import type { ReplicaState, SignInAnswer, SignInRequest } from './replica';

interface Stored {
  /** Null for something that's gone, so a browser that was away finds out. */
  value: string | null;
  rev: number;
  /** When it changed, as well as anyone knew. */
  at: number;
}

export interface SignInStore {
  id: string;
  rev: number;
  entries: Map<SignInKey, Stored>;
  /** What the browser it belongs to last agreed on. The desktop app keeps its own. */
  replica: ReplicaState | null;
  listeners: Set<() => void>;
  /** Write it down soon. */
  save: () => void;
  flush: () => Promise<void>;
}

/** As long as a browser keeps any cookie. */
const KEPT_MS = 400 * 24 * 60 * 60_000;
const MAX_ENTRIES = 20_000;
const ANSWER_CHARS = 1024 * 1024;
/** Everything is written each time, so not for every cookie. What a crash loses, the browsers still have. */
const SAVE_DELAY_MS = 3_000;
const PRUNE_MS = 60 * 60_000;
/** What the lock on the file is for. */
const RECORD = 'the record';
const stores = processState('browser.sign-in-stores', () => new Map<string, SignInStore>());

const fileOf = (profile: string) => path.join(/* turbopackIgnore: true */ getBrowserProfileDir(profile), 'ri-sign-ins.json');

export function signInStore(profile: string): SignInStore {
  const file = fileOf(profile);
  let store = stores.get(file);
  if (!store) {
    const opened = open(file);
    let timer: ReturnType<typeof setTimeout> | null = null;
    let writing: Promise<void> = Promise.resolve();
    let pruned = 0;
    const flush = async () => {
      if (timer) {
        clearTimeout(timer);
        timer = null;
        if (Date.now() - pruned > PRUNE_MS) { pruned = Date.now(); prune(opened); }
        const { id, rev, entries, replica } = opened;
        const text = JSON.stringify({ version: 2, locked: lock(secretAtHome(homeKeys()), RECORD, JSON.stringify({ id, rev, replica, entries: [...entries].map(([key, { value, rev, at }]) => [key, value, rev, at]) })) });
        writing = writing.catch(() => {}).then(() => atomicWriteFileAsync(untraced(file), text));
      }
      return writing;
    };
    store = Object.assign(opened, {
      listeners: new Set<() => void>(),
      save: () => {
        if (timer) return;
        timer = setTimeout(() => void flush().catch(error => console.warn('[browser] Sign-ins could not be saved:', error instanceof Error ? error.message : error)), SAVE_DELAY_MS);
        timer.unref?.();
      },
      flush,
    });
    stores.set(file, store);
    // One from before it was locked doesn't stay readable until something changes.
    if (opened.plain) store.save();
  }
  return store;
}

/** Its profile was deleted, and the file goes with it. */
export async function forgetSignInStore(profile: string): Promise<void> {
  const store = stores.get(fileOf(profile));
  stores.delete(fileOf(profile));
  await store?.flush().catch(() => {});
}

interface Saved { id: string; rev: number; replica?: ReplicaState; replicas?: Record<string, ReplicaState>; entries: Array<[string, string | null, number, number]> }

function open(file: string): Omit<SignInStore, 'listeners' | 'save' | 'flush'> & { plain?: boolean } {
  try {
    const kept = JSON.parse(fs.readFileSync(/* turbopackIgnore: true */ file, 'utf8')) as Saved | { locked: string };
    const plain = !('locked' in kept);
    const saved = plain ? kept : JSON.parse(unlock(secretAtHome(homeKeys()), RECORD, kept.locked)) as Saved;
    if (typeof saved.id !== 'string' || !Number.isSafeInteger(saved.rev)) throw new Error('Not a record of sign-ins');
    return { plain, id: saved.id, rev: saved.rev, replica: saved.replica ?? saved.replicas?.[path.basename(path.dirname(file))] ?? null, entries: new Map(saved.entries.map(([key, value, rev, at]) => [key, { value, rev, at }])) };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') console.warn('[browser] Sign-ins could not be read, so they start again from the browsers that have them.');
    // A new name makes every browser compare all it has, instead of trusting marks made against the old one.
    return { id: randomUUID(), rev: 0, replica: null, entries: new Map() };
  }
}

function prune(store: Pick<SignInStore, 'entries'>, now = Date.now()): void {
  for (const [key, { value, at }] of store.entries) {
    if (now - at > KEPT_MS || (value !== null && isOver(readCookie(key, value)?.expires ?? null, now))) store.entries.delete(key);
  }
  if (store.entries.size <= MAX_ENTRIES) return;
  for (const [key] of [...store.entries].sort((a, b) => a[1].at - b[1].at).slice(0, store.entries.size - MAX_ENTRIES)) store.entries.delete(key);
}

/** One browser telling what changed there, and hearing what changed elsewhere. */
export function exchangeSignIns(store: SignInStore, request: SignInRequest, now = Date.now()): SignInAnswer {
  if (request.store !== store.id) return { store: store.id, rev: 0, more: false, changes: [] };
  const before = store.rev;
  for (const { key, value, age, fresh } of request.changes) {
    if (!acceptable(key, value)) continue;
    const at = age === null ? null : now - Math.max(0, age);
    const known = store.entries.get(key);
    if (known ? known.value === value : value === null) continue;
    // Changed elsewhere since this browser last looked. The later one stands. One nobody saw happen isn't later, and nor is the first one here.
    if (known && known.rev > request.seen && (at === null || known.at >= at || (fresh && known.value !== null))) continue;
    store.entries.set(key, { value, rev: ++store.rev, at: at ?? now });
  }
  if (store.rev !== before) {
    store.save();
    for (const listener of [...store.listeners]) listener();
  }
  const { from } = request;
  if (from === null) return { store: store.id, rev: request.seen, more: false, changes: [] };
  const news = [...store.entries].filter(([, { rev }]) => rev > from).sort((a, b) => a[1].rev - b[1].rev);
  let size = 0;
  let count = 0;
  while (count < news.length && (!count || size < ANSWER_CHARS)) { size += news[count][0].length + (news[count][1].value?.length ?? 0); count++; }
  const more = count < news.length;
  return { store: store.id, rev: more ? news[count - 1][1].rev : store.rev, more, changes: news.slice(0, count).map(([key, { value }]) => ({ key, value })) };
}

export function watchSignIns(store: SignInStore, listener: () => void): () => void {
  store.listeners.add(listener);
  return () => { store.listeners.delete(listener); };
}
