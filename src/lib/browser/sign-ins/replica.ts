/**
 * One browser's side of a shared set of sign-ins. The Home's own browser and
 * the desktop app's run this same code against the Home's record
 * (`store.ts`), one in the same process and one over the network.
 *
 * Each remembers a mark for everything it last agreed on, so it can tell what
 * changed here from what changed elsewhere, however long it was away.
 * The newer change wins when both did.
 */
import { differs, isOver, markOf as makeMark, type SignInKey, type SignInMark } from './model';

export interface SignInChange {
  key: SignInKey;
  /** Null once it's gone: signed out, or deleted by the site. */
  value: string | null;
  /** How long ago it changed, in milliseconds. Null when nobody was watching. */
  age: number | null;
}

export interface SignInRequest {
  /** The record this browser last agreed with, or null the first time. */
  store: string | null;
  /** How far into the record it has read. */
  seen: number;
  /** Send what changed after this. Null when it only has things to tell. */
  from: number | null;
  changes: SignInChange[];
}

export interface SignInAnswer {
  store: string;
  /** How far what's here reaches. */
  rev: number;
  /** There's more after it. */
  more: boolean;
  changes: Array<{ key: SignInKey; value: string | null }>;
}

export interface Jar {
  /** Everything here now. `covers` says whether a key would have been found, so a missing one is known to be gone. */
  read(): Promise<{ entries: Map<SignInKey, string>; covers: (key: SignInKey) => boolean }>;
  /** Put these in place, and answer with what the browser made of them. It can shorten one, or refuse it. */
  write(changes: Map<SignInKey, string | null>): Promise<Map<SignInKey, string>>;
}

export interface ReplicaState {
  store: string | null;
  rev: number;
  marks: Record<SignInKey, SignInMark>;
  /** Changes the Home hasn't heard of, with when they were noticed. Zero when nobody was watching. */
  untold: Record<SignInKey, number>;
}

export const newReplica = (): ReplicaState => ({ store: null, rev: 0, marks: {}, untold: {} });

const BATCH_CHARS = 512 * 1024;
const BATCH_ENTRIES = 500;

export interface Replica {
  /** Tell and be told. One at a time: a call while one runs waits for the next, shared with every other. */
  sync(): Promise<void>;
}

export function createReplica(options: {
  jar: Jar;
  exchange: (request: SignInRequest) => Promise<SignInAnswer>;
  state: ReplicaState;
  save: () => void;
  /** Whether the Home is known to have nothing new, so there's no need to ask. */
  upToDate?: () => boolean;
  now?: () => number;
}): Replica {
  const { jar, exchange, state, save } = options;
  const now = options.now ?? Date.now;
  /** What has been in this browser since it started. Only something that was here can be known to have left. */
  const present = new Set<SignInKey>();
  /** Thousands of cookies are looked at every few seconds, and hardly any are new. */
  const made = new Map<SignInKey, { value: string; mark: SignInMark }>();
  const markOf = (key: SignInKey, value: string): SignInMark => {
    const known = made.get(key);
    if (known?.value === value) return known.mark;
    const mark = makeMark(key, value);
    made.set(key, { value, mark });
    return mark;
  };
  /** Nobody was watching before the first look. */
  let watching = false;
  /** Cookies that end with the browser are gone after a restart, so the first time it reads everything again. */
  let everything = true;
  let tail: Promise<unknown> = Promise.resolve();
  let queued: Promise<void> | null = null;

  function sync(): Promise<void> {
    if (!queued) {
      queued = tail.then(async () => { queued = null; if (await once()) await once(); });
      tail = queued.catch(() => {});
    }
    return queued;
  }

  /** True when the Home turned out to have another record, so it has to start over. */
  async function once(): Promise<boolean> {
    const here = await jar.read();
    const changes = noticed(here);
    if (!changes.length && !everything && options.upToDate?.()) return false;
    let answer: SignInAnswer;
    for (;;) {
      const batch = take(changes);
      answer = await exchange({ store: state.store, seen: state.rev, from: changes.length ? null : everything ? 0 : state.rev, changes: batch });
      if (answer.store !== state.store) {
        Object.assign(state, { ...newReplica(), store: answer.store });
        watching = false;
        everything = true;
        save();
        return true;
      }
      for (const { key, value } of batch) {
        if (value === null) { delete state.marks[key]; present.delete(key); } else state.marks[key] = markOf(key, value);
        delete state.untold[key];
      }
      if (batch.length) save();
      if (!changes.length) break;
    }
    const news = new Map(answer.changes.map(({ key, value }) => [key, value]));
    while (answer.more) {
      answer = await exchange({ store: state.store, seen: state.rev, from: answer.rev, changes: [] });
      for (const { key, value } of answer.changes) news.set(key, value);
    }
    const settled = await apply(here, news);
    if (state.rev !== answer.rev || settled) { state.rev = answer.rev; save(); }
    everything = false;
    return false;
  }

  function noticed(here: Awaited<ReturnType<Jar['read']>>): SignInChange[] {
    const at = now();
    const changes: SignInChange[] = [];
    const notice = (key: SignInKey, value: string | null) => {
      const since = (state.untold[key] ??= watching ? at : 0);
      changes.push({ key, value, age: since ? at - since : null });
    };
    for (const [key, value] of here.entries) {
      present.add(key);
      if (differs(state.marks[key], markOf(key, value), at)) notice(key, value);
      else delete state.untold[key];
    }
    for (const key of new Set([...Object.keys(state.marks), ...Object.keys(state.untold)])) {
      if (here.entries.has(key) || !here.covers(key)) continue;
      if (!state.marks[key] || isOver(state.marks[key][1], at)) { delete state.marks[key]; delete state.untold[key]; present.delete(key); continue; }
      if (present.has(key) || key in state.untold) notice(key, null);
    }
    watching = true;
    if (changes.length) save();
    return changes;
  }

  async function apply(before: Awaited<ReturnType<Jar['read']>>, news: Map<SignInKey, string | null>): Promise<boolean> {
    if (!news.size) return false;
    const at = now();
    // It can have changed while the Home was answering.
    const here = await jar.read();
    const mark = (entries: Map<SignInKey, string>, key: SignInKey) => { const value = entries.get(key); return value === undefined ? undefined : markOf(key, value); };
    const writes = new Map<SignInKey, string | null>();
    for (const [key, value] of news) {
      const local = mark(here.entries, key);
      if (differs(mark(before.entries, key), local, at)) continue;
      if (value === null) {
        if (local || (!here.covers(key) && state.marks[key])) writes.set(key, null);
        else { delete state.marks[key]; present.delete(key); }
        continue;
      }
      const wanted = markOf(key, value);
      if (isOver(wanted[1], at)) continue;
      // Not looked at this time, but it was already put here once.
      if (!differs(here.covers(key) ? local : state.marks[key], wanted, at)) { state.marks[key] = local ?? wanted; continue; }
      writes.set(key, value);
    }
    if (!writes.size) return true;
    const placed = await jar.write(writes);
    for (const [key, value] of writes) {
      const got = placed.get(key);
      delete state.untold[key];
      if (value === null) { delete state.marks[key]; present.delete(key); continue; }
      state.marks[key] = markOf(key, got ?? value);
      // One the browser refused was never here, so it can't be missed later.
      if (got === undefined) present.delete(key); else present.add(key);
    }
    return true;
  }

  return { sync };
}

function take(changes: SignInChange[]): SignInChange[] {
  let size = 0;
  let count = 0;
  while (count < changes.length && count < BATCH_ENTRIES && (!count || size + changes[count].key.length + (changes[count].value?.length ?? 0) <= BATCH_CHARS)) {
    size += changes[count].key.length + (changes[count].value?.length ?? 0);
    count++;
  }
  return changes.splice(0, count);
}
