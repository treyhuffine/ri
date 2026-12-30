/**
 * Reading and writing the sign-ins in a Chromium, through DevTools: the one on
 * the Home and the desktop app's own answer to the same commands.
 *
 * Cookies come all at once. What a site keeps for itself can only be reached
 * from a page at its address, so a hidden page goes there and is given an
 * empty one, without the site ever being asked.
 */
import { cookieKey, cookieValue, isOver, readCookie, readSiteKey, sharedCookie, sharedOrigin, signInsOf, siteKey, type JarCookie, type SignInKey, type SiteData } from './model';
import type { Jar } from './replica';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- DevTools answers with whatever the command does.
export type Send = (method: string, params?: object) => Promise<any>;

/** A page nobody sees, to visit a site's address with. */
export interface HiddenPage {
  send: Send;
  on: (listener: (method: string, params: unknown) => void) => () => void;
}

export interface CookieAccess {
  read: () => Promise<RawCookie[]>;
  write: (cookies: object[]) => Promise<unknown>;
}

interface RawCookie {
  name: string; value: string; domain: string; path: string; expires: number; session: boolean; httpOnly: boolean; secure: boolean;
  sameSite?: 'Strict' | 'Lax' | 'None'; partitionKey?: { topLevelSite: string; hasCrossSiteAncestor: boolean };
  partitionKeyOpaque?: boolean;
}

const VISIT_MS = 10_000;
/** Sites looked at in one go, so a restart with forty tabs doesn't hold up everything else. */
const VISITS_AT_ONCE = 20;
const MAX_TRIES = 3;

export interface SignInJar extends Jar {
  /** Someone is, or was, on this page, so what its site keeps may have changed. */
  touch(url: string): boolean;
}

export function createSignInJar({ cookies, page, skip }: {
  cookies: CookieAccess;
  page: () => Promise<HiddenPage>;
  /** An address that is never shared, such as the Home's own. */
  skip?: (host: string) => boolean;
}): SignInJar {
  /** What each site visited since this started had, as of the last look. */
  const sites = new Map<string, Map<SignInKey, string>>();
  const touched = new Map<string, number>();

  let told = false;
  /** A browser too old to make a hidden page still shares its cookies. */
  const reach = () => page().catch((error: unknown) => {
    if (!told) console.warn('[browser] Only cookies can be shared here:', error instanceof Error ? error.message : error);
    told = true;
    return null;
  });

  async function readCookies(): Promise<Map<SignInKey, JarCookie>> {
    const now = Date.now();
    const all = (await cookies.read()).filter(raw => !raw.partitionKeyOpaque).map(fromRaw);
    return new Map(all.filter(cookie => sharedCookie(cookie) && !isOver(cookie.expires, now) && !skip?.(cookie.domain.replace(/^\./, ''))).map(cookie => [cookieKey(cookie), cookie]));
  }

  async function look(): Promise<void> {
    if (!touched.size) return;
    const hidden = await reach();
    if (!hidden) return touched.clear();
    for (const [origin, tries] of [...touched].slice(0, VISITS_AT_ONCE)) {
      touched.delete(origin);
      try { sites.set(origin, signInsOf(origin, await visit(hidden, origin, []))); }
      catch { if (tries + 1 < MAX_TRIES && !touched.has(origin)) touched.set(origin, tries + 1); }
    }
  }

  return {
    touch(url) {
      const origin = sharedOrigin(url);
      if (!origin || skip?.(new URL(origin).hostname)) return false;
      touched.set(origin, 0);
      return true;
    },
    async read() {
      await look();
      const entries = new Map<SignInKey, string>();
      for (const [key, cookie] of await readCookies()) entries.set(key, cookieValue(cookie));
      for (const kept of sites.values()) for (const [key, value] of kept) entries.set(key, value);
      return { entries, covers: key => { const site = readSiteKey(key); return site ? sites.has(site.origin) : true; } };
    },
    async write(changes) {
      const made = new Map<SignInKey, string | null>();
      const sets: object[] = [];
      const bySite = new Map<string, SiteWrite[]>();
      const had = await readCookies();
      for (const [key, value] of changes) {
        const site = readSiteKey(key);
        if (site) { bySite.set(site.origin, [...bySite.get(site.origin) ?? [], { ...site, value }]); continue; }
        // One that ended in the past is how a browser is told to drop it, with everything else about it the same.
        const cookie = value === null ? had.get(key) : readCookie(key, value);
        if (cookie && skip?.(cookie.domain.replace(/^\./, ''))) continue;
        made.set(key, null);
        if (cookie) sets.push(toRaw(value === null ? { ...cookie, expires: 1 } : cookie));
      }
      if (sets.length) {
        // One it won't take makes it refuse them all, so then each goes alone.
        await cookies.write(sets).catch(async () => { for (const cookie of sets) await cookies.write([cookie]).catch(() => {}); });
        for (const [key, cookie] of await readCookies()) if (made.has(key)) made.set(key, cookieValue(cookie));
      }
      const hidden = bySite.size ? await reach() : null;
      for (const [origin, writes] of bySite) {
        if (!hidden || skip?.(new URL(origin).hostname)) continue;
        try {
          const kept = signInsOf(origin, await visit(hidden, origin, writes));
          sites.set(origin, kept);
          for (const { kind, name } of writes) { const key = siteKey(kind, origin, name); made.set(key, kept.get(key) ?? null); }
        } catch { /* told again the next time this browser starts */ }
      }
      return made;
    },
  };
}

export const fromRaw = (raw: RawCookie): JarCookie => ({
  name: raw.name, value: raw.value, domain: raw.domain, path: raw.path, httpOnly: raw.httpOnly, secure: raw.secure,
  expires: raw.session || raw.expires < 0 ? null : raw.expires, sameSite: raw.sameSite ?? null,
  partition: raw.partitionKey ? { topLevelSite: raw.partitionKey.topLevelSite, hasCrossSiteAncestor: raw.partitionKey.hasCrossSiteAncestor } : null,
});

export const toRaw = ({ expires, sameSite, partition, ...cookie }: JarCookie): object => ({
  ...cookie, ...(expires === null ? {} : { expires }), ...(sameSite ? { sameSite } : {}), ...(partition ? { partitionKey: partition } : {}),
});

type SiteWrite = { kind: 'item' | 'firebase'; name: string; value: string | null };

/** Everything the page asks for on its way is answered here with nothing, so no site sees a visit. */
export async function visit({ send, on }: HiddenPage, origin: string, writes: SiteWrite[]): Promise<SiteData> {
  const stop = on((method, params) => {
    if (method !== 'Fetch.requestPaused') return;
    void send('Fetch.fulfillRequest', {
      requestId: (params as { requestId: string }).requestId, responseCode: 200,
      responseHeaders: [{ name: 'content-type', value: 'text/html' }, { name: 'cache-control', value: 'no-store' }], body: '',
    }).catch(() => {});
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(`No page at ${origin}`)), VISIT_MS); });
  const work = (async () => {
    await send('Network.enable');
    await send('Network.setBypassServiceWorker', { bypass: true });
    await send('Fetch.enable', { patterns: [{ urlPattern: '*' }] });
    // Answered once the page is there, and it's empty, so there's nothing more to wait for.
    const { errorText } = await send('Page.navigate', { url: `${origin}/` }) as { errorText?: string };
    if (errorText) throw new Error(errorText);
    const { result, exceptionDetails } = await send('Runtime.evaluate', { expression: `(${inPage})(${JSON.stringify(origin)}, ${JSON.stringify(writes)})`, awaitPromise: true, returnByValue: true }) as { result: { value?: string }; exceptionDetails?: unknown };
    if (exceptionDetails || typeof result.value !== 'string') throw new Error(`Nothing to read at ${origin}`);
    return JSON.parse(result.value) as SiteData;
  })();
  work.catch(() => {});
  try { return await Promise.race([work, late]); }
  finally {
    clearTimeout(timer);
    // Nothing of the site's stays open behind a page nobody sees.
    await Promise.race([send('Page.navigate', { url: HIDDEN_PAGE }).catch(() => {}), new Promise(resolve => setTimeout(resolve, 1_000))]);
    stop();
    void send('Fetch.disable').catch(() => {});
  }
}

/** Where the hidden page waits, and how it's told from a tab. */
export const HIDDEN_PAGE = 'about:blank#ri-sign-ins';

/** Runs in the page, so it can't use anything from here. */
const inPage = `async (origin, writes) => {
  if (location.origin !== origin) throw new Error('Somewhere else');
  const NAME = 'firebaseLocalStorageDb', STORE = 'firebaseLocalStorage';
  const items = {}, firebase = {};
  for (const { kind, name, value } of writes) {
    if (kind !== 'item') continue;
    if (value === null) localStorage.removeItem(name); else localStorage.setItem(name, value);
  }
  for (let at = 0; at < localStorage.length; at++) {
    const name = localStorage.key(at), value = localStorage.getItem(name);
    if (value !== null && value.length <= 32768) items[name] = value;
  }
  const saves = writes.filter(({ kind, value }) => kind === 'firebase' && value !== null);
  const drops = writes.filter(({ kind, value }) => kind === 'firebase' && value === null);
  const there = typeof indexedDB === 'object' && (await indexedDB.databases()).some(({ name }) => name === NAME);
  if (there || saves.length) {
    const done = request => new Promise((resolve, reject) => { request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); request.onblocked = () => reject(new Error('blocked')); });
    const opening = there ? indexedDB.open(NAME) : indexedDB.open(NAME, 1);
    opening.onupgradeneeded = () => opening.result.createObjectStore(STORE, { keyPath: 'fbase_key' });
    const db = await done(opening);
    try {
      if (db.objectStoreNames.contains(STORE)) {
        const store = db.transaction(STORE, 'readwrite').objectStore(STORE);
        for (const { name, value } of saves) store.put({ fbase_key: name, value: JSON.parse(value) });
        for (const { name } of drops) store.delete(name);
        for (const { fbase_key: name, value } of await done(store.getAll())) if (/^firebase:authUser:/.test(name)) firebase[name] = JSON.stringify(value);
      }
    } finally { db.close(); }
  }
  return JSON.stringify({ items, firebase });
}`;
