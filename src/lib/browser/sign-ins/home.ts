/**
 * The Home's side of sharing sign-ins. The person's own browser here is kept
 * in step with the record, and so is every agent's, unless the person gave
 * that agent sign-ins of its own.
 */
import type { CDPSession, Page } from 'playwright-core';
import { getWorkspace } from '@/lib/db/queries';
import { isTeamAuthority } from '@/lib/home/authority';
import { perfScope } from '@/lib/perf/recorder';
import { processState } from '@/lib/process-state';
import { AGENT_PREFIX, UNASSIGNED_PROFILE } from '../agent-profile';
import { getDefaultProfile } from '../config';
import { sessionIfOpen, type BrowserSession } from '../runtime';
import { createSignInJar, HIDDEN_PAGE, type HiddenPage, type SignInJar } from './jar';
import { hostOfKey, isCookieKey, isOver, looksLikeSignIn, readCookie, type SignInKey } from './model';
import { createReplica, newReplica, type Replica } from './replica';
import { ensureRecord } from './record';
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

/**
 * Whose sign-ins a browser has. `yours`: the person's, as in their own browser.
 * `own`: an agent they gave its own. `apart`: one an agent asked for by name,
 * to be someone else in for a while.
 */
function whoseSignIns(profile: string): 'yours' | 'own' | 'apart' {
  if (profile === getDefaultProfile() || (profile === UNASSIGNED_PROFILE && !isTeamAuthority())) return 'yours';
  if (!profile.startsWith(AGENT_PREFIX) || isTeamAuthority()) return 'apart';
  return getWorkspace(profile.slice(AGENT_PREFIX.length))?.ownSignIns ? 'own' : 'yours';
}

/** Signing in here signs the person in everywhere, in their own browser and every agent's. */
export const sharesSignIns = (profile: string): boolean => whoseSignIns(profile) === 'yours';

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
 * Tabs that went out with a sign-in that's about to change: ones a browser
 * just reopened, on a site where they signed in or out elsewhere since, or
 * every one, when it's changing whose sign-ins it has. The site's answer would
 * count as the newest there is. So they're stopped, and fetched again once
 * it's right. The address only, never a form that was sent.
 */
async function holdTabs(session: BrowserSession, affected: (host: string) => boolean): Promise<() => Promise<unknown>> {
  const pages = session.agent.context.pages().filter(page => page.url() !== HIDDEN_PAGE);
  const held = await Promise.all(pages.map(async page => {
    const cdp = await session.agent.context.newCDPSession(page);
    const { currentIndex, entries } = await cdp.send('Page.getNavigationHistory');
    const url = entries[currentIndex]?.url ?? '';
    // Never waited for: a page that's slow to let go would hold the whole browser up.
    if (!/^https?:/.test(url) || !affected(new URL(url).hostname)) return void cdp.detach().catch(() => {});
    await cdp.send('Page.stopLoading');
    void cdp.detach().catch(() => {});
    return { page, url };
  }).map(work => work.catch(() => undefined)));
  // Waited for until they're there, or an agent going somewhere next would be told another page got in its way.
  return () => Promise.all(held.map(async tab => {
    if (tab && !SIGNS_OUT.test(tab.url)) await tab.page.goto(tab.url, { waitUntil: 'commit', timeout: OPENING_MS }).catch(() => {});
  }));
}

/** On a site where something changed since this browser last looked. */
function movedSince(store: SignInStore, profile: string): (host: string) => boolean {
  const known = store.replicas[profile]?.rev ?? 0;
  const moved = new Set([...store.entries].flatMap(([key, { rev }]) => (rev > known ? [hostOfKey(key)] : [])));
  const siteFrom = moved.size ? sitesIn(store.entries) : null;
  return host => { const site = siteFrom?.(host); return !!site && [...moved].some(other => inSite(other, site)); };
}

/** Call once a browser is open, and again when the person changes whose sign-ins it has. */
export async function shareSignIns(session: BrowserSession, started = false): Promise<void> {
  shared.get(session.id)?.stop();
  const store = signInStore(getDefaultProfile());
  const mine = session.id === getDefaultProfile();
  const whose = whoseSignIns(session.id);
  const joined = store.replicas[session.id];
  const shares = (host: string) => !store.kept[session.id]?.some(site => inSite(host, site));
  if (whose !== 'yours') {
    // It was signed in as the person until now. Signed out of here only: at the site, it would end theirs.
    if (joined && whose === 'own') {
      const release = await holdTabs(session, shares);
      await forget(session, Object.keys(joined.marks), shares);
      delete store.replicas[session.id];
      delete store.kept[session.id];
      store.save();
      await release();
    }
    return;
  }
  let release: (() => Promise<unknown>) | null = null;
  if (!mine) {
    if (!joined) await within(ensureRecord(), OPENING_MS);
    // They chose to have it signed in as them, so whoever it was before goes.
    const chosen = session.id.startsWith(AGENT_PREFIX) && getWorkspace(session.id.slice(AGENT_PREFIX.length))?.ownSignIns === false;
    if (chosen && (!joined || store.kept[session.id])) {
      release = await holdTabs(session, () => true);
      await forget(session, Object.keys(joined?.marks ?? {}), () => true);
      delete store.kept[session.id];
      delete store.replicas[session.id];
    } else if (!joined) {
      const sites = await signedInSites(session, store);
      if (sites.length) store.kept[session.id] = sites;
    }
  }
  if (started && !release) { const moved = movedSince(store, session.id); release = await holdTabs(session, host => shares(host) && moved(host)); }

  const cdp: CDPSession = await session.agent.browser.newBrowserCDPSession();
  const jar = createSignInJar({
    cookies: {
      read: async () => (await cdp.send('Storage.getCookies')).cookies as never,
      write: cookies => cdp.send('Storage.setCookies', { cookies: cookies as never }),
    },
    page: () => hiddenPage(session),
    skip: host => !shares(host),
  });
  const replica = createReplica({
    jar, state: (store.replicas[session.id] ??= newReplica()), save: store.save,
    upToDate: () => store.replicas[session.id]?.rev === store.rev,
    exchange: async request => {
      const answer = exchangeSignIns(store, request);
      return store.kept[session.id] ? { ...answer, changes: answer.changes.filter(({ key }) => shares(hostOfKey(key))) } : answer;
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

// ── Whose they are ──────────────────────────────────────────────────────────

type Entries = Iterable<readonly [SignInKey, { value: string | null }]>;

/**
 * The whole of a site, from one address of it. A browser never keeps a cookie
 * for all of `.com` or `.co.uk`, so the widest one there is marks where the
 * site begins.
 */
export function sitesIn(entries: Entries): (host: string) => string {
  const wide = new Set([...entries].flatMap(([key, { value }]) => { const domain = value === null ? '' : readCookie(key, value)?.domain ?? ''; return domain.startsWith('.') ? [domain.slice(1)] : []; }));
  return host => {
    const parts = host.toLowerCase().replace(/^www\./, '').replace(/:\d+$/, '').split('.');
    for (let from = parts.length - 2; from > 0; from--) {
      const parent = parts.slice(from).join('.');
      if (wide.has(parent)) return parent;
    }
    return parts.join('.');
  };
}

/** Sites give strangers a session too, so this can say yes when nobody is signed in. What a site keeps in its pages was picked for looking like a sign-in already. */
function couldBeSignIn(key: SignInKey, value: string | null, now = Date.now()): boolean {
  if (value === null || !isCookieKey(key)) return value !== null;
  const cookie = readCookie(key, value);
  return !!cookie?.value && !isOver(cookie.expires, now) && (cookie.httpOnly || looksLikeSignIn(cookie.name, cookie.value));
}

/** Everything a browser has, whether it shares it or not, with what the sites it's on keep in their pages. */
async function wholeJar<T>(session: BrowserSession, work: (jar: SignInJar) => Promise<T>): Promise<T> {
  const cdp = await session.agent.browser.newBrowserCDPSession();
  try {
    const jar = createSignInJar({
      cookies: { read: async () => (await cdp.send('Storage.getCookies')).cookies as never, write: cookies => cdp.send('Storage.setCookies', { cookies: cookies as never }) },
      page: () => hiddenPage(session),
    });
    for (const page of session.agent.context.pages()) jar.touch(page.url());
    return await work(jar);
  } finally { await cdp.detach().catch(() => {}); }
}

/** Where an agent could be signed in as someone already, before it shares the person's. */
async function signedInSites(session: BrowserSession, store: SignInStore): Promise<string[]> {
  const { entries } = await wholeJar(session, jar => jar.read());
  const site = sitesIn([...store.entries, ...[...entries].map(([key, value]) => [key, { value }] as const)]);
  return [...new Set([...entries].filter(([key, value]) => couldBeSignIn(key, value)).map(([key]) => site(hostOfKey(key))))];
}

/** Start clean, in this browser only: a sign-in made of two halves is none. `known` names what pages keep, which can't be listed. */
async function forget(session: BrowserSession, known: SignInKey[], where: (host: string) => boolean): Promise<void> {
  await wholeJar(session, async jar => {
    const { entries } = await jar.read();
    const gone = [...entries.keys(), ...known.filter(key => !isCookieKey(key))].filter(key => where(hostOfKey(key)));
    await jar.write(new Map(gone.map(key => [key, null])));
  });
}

/**
 * An agent is asking to be signed in. Where it had kept an account of its own,
 * that one is over, and from here on it has what the person has. True when
 * they could be signed in there, so it looks again before anyone is asked.
 * `urls`: the page that asks, and the one it was going to. Some sites have
 * people sign in at another address.
 */
export async function takeYours(session: BrowserSession, urls: string[]): Promise<boolean> {
  const store = signInStore(getDefaultProfile());
  const hosts = urls.map(url => new URL(url).hostname);
  const sites = store.kept[session.id]?.filter(site => hosts.some(host => inSite(host, site))) ?? [];
  if (!sites.length) return false;
  const here = (host: string) => sites.some(site => inSite(host, site));
  const theirs = [...store.entries].some(([key, { value }]) => here(hostOfKey(key)) && couldBeSignIn(key, value));
  // They may have just signed it in somewhere else, and that has to be told before it starts over.
  await settleSignIns(session.id);
  shared.get(session.id)?.stop();
  const release = await holdTabs(session, here);
  await forget(session, [...store.entries.keys()], here);
  const left = store.kept[session.id].filter(site => !sites.includes(site));
  if (left.length) store.kept[session.id] = left; else delete store.kept[session.id];
  // Read from the start, since what these sites had was passed over until now.
  store.replicas[session.id] = newReplica();
  store.save();
  await shareSignIns(session);
  await release();
  return theirs;
}

/** The person chose whose sign-ins an agent has. One that isn't open finds out when it next opens. */
export async function signInsChanged(profile: string): Promise<void> {
  const session = sessionIfOpen(profile);
  if (session?.agent.browser.isConnected()) await shareSignIns(session).catch(error => console.warn('[browser] Whose sign-ins these are could not be changed:', error instanceof Error ? error.message : error));
}
