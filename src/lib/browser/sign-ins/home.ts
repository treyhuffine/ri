/**
 * The Home's side of sharing sign-ins. The person's own browser here is kept
 * in step with the record, and so is an agent's, for the sites whose sign-in
 * the person let it use.
 */
import type { CDPSession, Page } from 'playwright-core';
import { perfScope } from '@/lib/perf/recorder';
import { processState } from '@/lib/process-state';
import { getDefaultProfile } from '../config';
import type { BrowserSession } from '../runtime';
import { createSignInJar, HIDDEN_PAGE, type HiddenPage, type SignInJar } from './jar';
import { hostOfKey, isOver, readCookie } from './model';
import { createReplica, newReplica, type Replica } from './replica';
import { exchangeSignIns, signInStore, watchSignIns, type SignInStore } from './store';

/** While another browser shares them, a sign-in here should be there by the time they look. */
const SHARED_MS = 5_000;
const ALONE_MS = 60_000;
/** Sites open right now are looked at again this often, since signing in needn't load a page. */
const OPEN_SITES_MS = 30_000;
/** Opening the browser doesn't wait longer than this for sign-ins from elsewhere. */
const OPENING_MS = 8_000;
const CLOSING_MS = 4_000;

interface Shared {
  session: BrowserSession;
  jar: SignInJar;
  replica: Replica;
  touchOpenSites: () => void;
  soon: () => void;
  stop: () => void;
}

const shared = processState('browser.sign-ins', () => new Map<string, Shared>());
/** Desktop apps listening right now. */
const listening = processState('browser.sign-in-listeners', () => ({ count: 0 }));

/**
 * The hidden page, made when it's first needed and kept until the browser
 * closes. Spoken to through the browser, since Playwright doesn't always know
 * about a page that has no tab.
 */
async function hiddenPage(session: BrowserSession): Promise<HiddenPage> {
  if (session.hiddenPage) return session.hiddenPage;
  const cdp = await session.agent.browser.newBrowserCDPSession();
  try {
    const { targetId } = await cdp.send('Target.createTarget', { url: HIDDEN_PAGE, background: true, hidden: true });
    const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: false });
    const waiting = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void }>();
    const listeners = new Set<Parameters<HiddenPage['on']>[0]>();
    let last = 0;
    const gone = () => {
      if (session.hiddenPage === page) session.hiddenPage = undefined;
      for (const { reject } of waiting.values()) reject(new Error('The hidden page went away'));
      waiting.clear();
    };
    cdp.on('Target.receivedMessageFromTarget', ({ sessionId: from, message }) => {
      if (from !== sessionId) return;
      const { id, method, params, result, error } = JSON.parse(message) as { id?: number; method?: string; params?: unknown; result?: unknown; error?: { message: string } };
      if (id === undefined) return void [...listeners].forEach(listener => listener(method!, params));
      const asked = waiting.get(id);
      waiting.delete(id);
      if (error) asked?.reject(new Error(error.message)); else asked?.resolve(result);
    });
    cdp.on('Target.detachedFromTarget', ({ sessionId: from }) => { if (from === sessionId) gone(); });
    session.agent.browser.once('disconnected', gone);
    const page: HiddenPage = {
      send: (method, params) => new Promise((resolve, reject) => {
        const id = ++last;
        waiting.set(id, { resolve, reject });
        cdp.send('Target.sendMessageToTarget', { sessionId, message: JSON.stringify({ id, method, params: params ?? {} }) }).catch(error => { waiting.delete(id); reject(error); });
      }),
      on: listener => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    };
    session.hiddenPage = page;
    return page;
  } catch (error) {
    await cdp.detach().catch(() => {});
    throw error;
  }
}

const within = async (work: Promise<unknown>, ms: number): Promise<void> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([work, new Promise(resolve => { timer = setTimeout(resolve, ms); })]);
  clearTimeout(timer);
};
const inSite = (host: string, site: string) => host === site || host.endsWith(`.${site}`);

/** Fetching a page like this again would sign them out of what they just signed in to. */
const SIGNS_OUT = /(log|sign)[-_]?(out|off)/i;

/**
 * Tabs a browser reopened on a site where they signed in or out elsewhere
 * since. Those go out with last time's sign-in, and the site's answer to it
 * would count as the newest there is. So they're stopped, and fetched again
 * once it's right. The address only, never a form that was sent.
 */
async function holdTabs(session: BrowserSession, store: SignInStore): Promise<() => Promise<unknown>> {
  const known = store.replicas[session.id]?.rev ?? 0;
  const moved = new Set([...store.entries].flatMap(([key, { rev }]) => (rev > known ? [hostOfKey(key)] : [])));
  if (!moved.size) return async () => {};
  const pages = session.agent.context.pages().filter(page => page.url() !== HIDDEN_PAGE);
  const held = await Promise.all(pages.map(async page => {
    const cdp = await session.agent.context.newCDPSession(page);
    const { currentIndex, entries } = await cdp.send('Page.getNavigationHistory');
    const url = entries[currentIndex]?.url ?? '';
    const site = /^https?:/.test(url) && siteOf(store, new URL(url).hostname);
    // Never waited for: a page that's slow to let go would hold the whole browser up.
    if (!site || ![...moved].some(host => inSite(host, site))) return void cdp.detach().catch(() => {});
    await cdp.send('Page.stopLoading');
    return { cdp, url };
  }).map(work => work.catch(() => undefined)));
  return () => Promise.all(held.map(async tab => {
    if (!tab) return;
    if (!SIGNS_OUT.test(tab.url)) await tab.cdp.send('Page.navigate', { url: tab.url }).catch(() => {});
    void tab.cdp.detach().catch(() => {});
  }));
}

/** Call once a browser is open. Agents have sign-ins of their own, except where the person lent theirs. */
export async function shareSignIns(session: BrowserSession, started = false): Promise<void> {
  shared.get(session.id)?.stop();
  const store = signInStore(getDefaultProfile());
  const mine = session.id === getDefaultProfile();
  if (!mine && !store.lent[session.id]?.length) return;
  const release = started ? await holdTabs(session, store) : null;
  const allowed = (host: string) => mine || !!store.lent[session.id]?.some(site => inSite(host, site));

  const cdp: CDPSession = await session.agent.browser.newBrowserCDPSession();
  const jar = createSignInJar({
    cookies: {
      read: async () => (await cdp.send('Storage.getCookies')).cookies as never,
      write: cookies => cdp.send('Storage.setCookies', { cookies: cookies as never }),
    },
    page: () => hiddenPage(session),
    skip: host => !allowed(host),
  });
  const replica = createReplica({
    jar, state: (store.replicas[session.id] ??= newReplica()), save: store.save,
    upToDate: () => store.replicas[session.id]?.rev === store.rev,
    exchange: async request => {
      const answer = exchangeSignIns(store, request);
      return mine ? answer : { ...answer, changes: answer.changes.filter(({ key }) => allowed(hostOfKey(key))) };
    },
  });

  let timer: ReturnType<typeof setTimeout> | undefined;
  let lookedAt = 0;
  let over = false;
  const alive = () => !over && session.agent.browser.isConnected();
  const touchOpenSites = () => { for (const page of session.agent.context.pages()) jar.touch(page.url()); };
  const run = () => perfScope('timer:browser-sign-ins', () => replica.sync().catch(error => {
    if (alive()) console.warn('[browser] Sign-ins are out of step for now:', error instanceof Error ? error.message : error);
  }));
  const after = (ms: number) => {
    clearTimeout(timer);
    if (!alive()) return;
    timer = setTimeout(() => {
      if (Date.now() - lookedAt >= OPEN_SITES_MS) { lookedAt = Date.now(); touchOpenSites(); }
      void run().finally(() => after(listening.count || shared.size > 1 ? SHARED_MS : ALONE_MS));
    }, ms);
    timer.unref?.();
  };
  const soon = () => after(300);
  const unwatch = watchSignIns(store, soon);
  const stop = () => {
    over = true;
    clearTimeout(timer);
    unwatch();
    void cdp.detach().catch(() => {});
    if (shared.get(session.id)?.jar === jar) shared.delete(session.id);
  };
  session.agent.browser.once('disconnected', stop);
  shared.set(session.id, { session, jar, replica, touchOpenSites, soon, stop });
  await within(run(), OPENING_MS);
  await release?.();
  after(SHARED_MS);
}

const lastUrl = processState('browser.sign-in-pages', () => new WeakMap<Page, string>());

/** A page went somewhere. What its site keeps may have changed, and so may the one it left. */
export function pageMoved(session: BrowserSession, page: Page): void {
  const jar = shared.get(session.id)?.jar;
  const left = lastUrl.get(page);
  lastUrl.set(page, page.url());
  if (!jar) return;
  if (left) jar.touch(left);
  jar.touch(page.url());
  // It may have signed them in, and they may be on their way to the same site somewhere else.
  if (listening.count || shared.size > 1) shared.get(session.id)?.soon();
}

/** Before a browser closes: whatever happened in it since the last look, a sign-out most of all. */
export async function settleSignIns(profile: string): Promise<void> {
  const open = shared.get(profile);
  if (open) {
    open.touchOpenSites();
    await within(open.replica.sync().catch(() => {}), CLOSING_MS);
  }
  await signInStore(getDefaultProfile()).flush().catch(() => {});
}

/** A desktop app is there, so what happens here should reach it soon. */
export function listenToSignIns(tell: (state: { store: string; rev: number }) => void): () => void {
  const store = signInStore(getDefaultProfile());
  const say = () => tell({ store: store.id, rev: store.rev });
  listening.count++;
  const unwatch = watchSignIns(store, say);
  shared.get(getDefaultProfile())?.soon();
  say();
  let over = false;
  return () => { if (!over) { over = true; listening.count--; unwatch(); } };
}

// ── Lending one to an agent ─────────────────────────────────────────────────

/**
 * The whole of a site, from one address of it. A browser never keeps a cookie
 * for all of `.com` or `.co.uk`, so the widest one there is marks where the
 * site begins.
 */
export function siteOf(store: Pick<SignInStore, 'entries'>, host: string): string {
  const parts = host.toLowerCase().replace(/^www\./, '').replace(/:\d+$/, '').split('.');
  const wide = new Set([...store.entries].flatMap(([key, { value }]) => { const domain = value === null ? '' : readCookie(key, value)?.domain ?? ''; return domain.startsWith('.') ? [domain.slice(1)] : []; }));
  for (let from = parts.length - 2; from > 0; from--) {
    const parent = parts.slice(from).join('.');
    if (wide.has(parent)) return parent;
  }
  return parts.join('.');
}

/** The site the person looks signed in to at this address, or null. Every site leaves cookies. A session is one that scripts can't read. */
export function signedInSite(host: string, now = Date.now()): string | null {
  const store = signInStore(getDefaultProfile());
  const site = siteOf(store, host);
  const signedIn = [...store.entries].some(([key, { value }]) => {
    if (value === null || !inSite(hostOfKey(key), site)) return false;
    const cookie = readCookie(key, value);
    return cookie ? cookie.httpOnly && !!cookie.value && !isOver(cookie.expires, now) : true;
  });
  return signedIn ? site : null;
}

/** Whether an agent's browser is using the person's sign-in on this page. */
export function isLent(profile: string, url: string): boolean {
  let host = '';
  try { host = new URL(url).hostname; } catch { return false; }
  return !!signInStore(getDefaultProfile()).lent[profile]?.some(site => inSite(host, site));
}

/** From here on the two are the same sign-in, so one signing out or renewing it reaches the other. */
export async function lendSignIn(session: BrowserSession, site: string): Promise<void> {
  const store = signInStore(getDefaultProfile());
  await forgetSite(session, site);
  store.lent[session.id] = [...new Set([...store.lent[session.id] ?? [], site])];
  // Read from the start, since what this site had was passed over until now.
  store.replicas[session.id] = newReplica();
  store.save();
  await shareSignIns(session);
}

export async function takeBackSignIn(session: BrowserSession, url: string): Promise<void> {
  const store = signInStore(getDefaultProfile());
  const { hostname } = new URL(url);
  const sites = (store.lent[session.id] ?? []).filter(site => inSite(hostname, site));
  if (!sites.length) return;
  // Stopped first, so its going away here isn't taken for signing out.
  shared.get(session.id)?.stop();
  const left = (store.lent[session.id] ?? []).filter(site => !sites.includes(site));
  if (left.length) store.lent[session.id] = left; else delete store.lent[session.id];
  store.replicas[session.id] = newReplica();
  if (!left.length) delete store.replicas[session.id];
  store.save();
  for (const site of sites) await forgetSite(session, site, [...store.entries.keys()]);
  await shareSignIns(session);
}

/** Start clean: a sign-in made of two halves is none. */
async function forgetSite(session: BrowserSession, site: string, known: string[] = []): Promise<void> {
  const cdp = await session.agent.browser.newBrowserCDPSession();
  try {
    const jar = createSignInJar({
      cookies: { read: async () => (await cdp.send('Storage.getCookies')).cookies as never, write: cookies => cdp.send('Storage.setCookies', { cookies: cookies as never }) },
      page: () => hiddenPage(session), skip: host => !inSite(host, site),
    });
    const { entries } = await jar.read();
    await jar.write(new Map([...entries.keys(), ...known.filter(key => !key.startsWith('c') && inSite(hostOfKey(key), site))].map(key => [key, null])));
  } finally { await cdp.detach().catch(() => {}); }
}
