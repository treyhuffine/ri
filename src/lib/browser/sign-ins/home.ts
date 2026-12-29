/**
 * The Home's side of sharing sign-ins with the desktop app's own browser. Each
 * profile the person has in both is kept in step with its own record.
 */
import type { CDPSession, Page } from 'playwright-core';
import { perfScope } from '@/lib/perf/recorder';
import { processState } from '@/lib/process-state';
import { isInApp } from '../profiles';
import type { OpenBrowser } from '../runtime';
import { createSignInJar, HIDDEN_PAGE, type HiddenPage, type SignInJar } from './jar';
import { hostOfKey, readCookie, SIGNS_OUT } from './model';
import { createReplica, newReplica, type Replica } from './replica';
import { exchangeSignIns, forgetSignInStore, signInStore, watchSignIns, type SignInStore } from './store';

/** While the desktop app is there, a sign-in here should be there by the time they look. */
const SHARED_MS = 5_000;
const ALONE_MS = 60_000;
/** Sites open right now are looked at again this often, since signing in needn't load a page. */
const OPEN_SITES_MS = 30_000;
/** Opening the browser doesn't wait longer than this for sign-ins from elsewhere. */
const OPENING_MS = 8_000;
const CLOSING_MS = 4_000;

interface Shared {
  jar: SignInJar;
  replica: Replica;
  touchOpenSites: () => void;
  soon: () => void;
  stop: () => void;
}

/** The browsers that are sharing, while they're open, by profile. */
const sharing = processState('browser.sign-ins', () => new Map<string, Shared>());
/** Desktop apps listening right now, by profile. */
const listening = processState('browser.sign-in-listeners', () => new Map<string, Set<() => void>>());

/**
 * The hidden page, made when it's first needed and kept until the browser
 * closes. Spoken to through the browser, since Playwright doesn't always know
 * about a page that has no tab.
 */
async function hiddenPage(open: OpenBrowser): Promise<HiddenPage> {
  if (open.hiddenPage) return open.hiddenPage;
  const cdp = await open.agent.browser.newBrowserCDPSession();
  try {
    const { targetId } = await cdp.send('Target.createTarget', { url: HIDDEN_PAGE, background: true, hidden: true });
    const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: false });
    const waiting = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void }>();
    const listeners = new Set<Parameters<HiddenPage['on']>[0]>();
    let last = 0;
    const gone = () => {
      if (open.hiddenPage === page) open.hiddenPage = undefined;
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
    open.agent.browser.once('disconnected', gone);
    const page: HiddenPage = {
      send: (method, params) => new Promise((resolve, reject) => {
        const id = ++last;
        waiting.set(id, { resolve, reject });
        cdp.send('Target.sendMessageToTarget', { sessionId, message: JSON.stringify({ id, method, params: params ?? {} }) }).catch(error => { waiting.delete(id); reject(error); });
      }),
      on: listener => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    };
    open.hiddenPage = page;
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

/**
 * The whole of a site, from one address of it. A browser never keeps a cookie
 * for all of `.com` or `.co.uk`, so the widest one there is marks where the
 * site begins.
 */
function siteOf(store: Pick<SignInStore, 'entries'>, host: string): string {
  const parts = host.toLowerCase().replace(/^www\./, '').replace(/:\d+$/, '').split('.');
  const wide = new Set([...store.entries].flatMap(([key, { value }]) => { const domain = value === null ? '' : readCookie(key, value)?.domain ?? ''; return domain.startsWith('.') ? [domain.slice(1)] : []; }));
  for (let from = parts.length - 2; from > 0; from--) {
    const parent = parts.slice(from).join('.');
    if (wide.has(parent)) return parent;
  }
  return parts.join('.');
}

/**
 * Tabs a browser reopened on a site where they signed in or out elsewhere
 * since. Those go out with last time's sign-in, and the site's answer to it
 * would count as the newest there is. So they're stopped, and fetched again
 * once it's right. The address only, never a form that was sent.
 */
async function holdTabs({ agent }: OpenBrowser, store: SignInStore): Promise<() => Promise<unknown>> {
  const known = store.replica?.rev ?? 0;
  const moved = new Set([...store.entries].flatMap(([key, { rev }]) => (rev > known ? [hostOfKey(key)] : [])));
  if (!moved.size) return async () => {};
  const pages = agent.context.pages().filter(page => page.url() !== HIDDEN_PAGE);
  const held = await Promise.all(pages.map(async page => {
    const cdp = await agent.context.newCDPSession(page);
    const { currentIndex, entries } = await cdp.send('Page.getNavigationHistory');
    const url = entries[currentIndex]?.url ?? '';
    const site = /^https?:/.test(url) && siteOf(store, new URL(url).hostname);
    // Never waited for: a page that's slow to let go would hold the whole browser up.
    if (!site || ![...moved].some(host => inSite(host, site))) return void cdp.detach().catch(() => {});
    await cdp.send('Page.stopLoading');
    void cdp.detach().catch(() => {});
    return { page, url };
  }).map(work => work.catch(() => undefined)));
  // Waited for until they're there, or an agent going somewhere next would be told another page got in its way.
  return () => Promise.all(held.map(async tab => {
    if (tab && !SIGNS_OUT.test(tab.url)) await tab.page.goto(tab.url, { waitUntil: 'commit', timeout: OPENING_MS }).catch(() => {});
  }));
}

/** Call once a browser is open. One the desktop app doesn't have keeps its sign-ins to itself. */
export async function shareSignIns(open: OpenBrowser, started = false): Promise<void> {
  if (!isInApp(open.profile)) return;
  sharing.get(open.profile)?.stop();
  const store = signInStore(open.profile);
  const { browser, context } = open.agent;
  const release = started ? await holdTabs(open, store) : null;

  const cdp: CDPSession = await browser.newBrowserCDPSession();
  const jar = createSignInJar({
    cookies: {
      read: async () => (await cdp.send('Storage.getCookies')).cookies as never,
      write: cookies => cdp.send('Storage.setCookies', { cookies: cookies as never }),
    },
    page: () => hiddenPage(open),
  });
  const replica = createReplica({
    jar, state: (store.replica ??= newReplica()), save: store.save,
    upToDate: () => store.replica?.rev === store.rev,
    exchange: async request => exchangeSignIns(store, request),
  });

  let timer: ReturnType<typeof setTimeout> | undefined;
  let lookedAt = 0;
  let over = false;
  const alive = () => !over && browser.isConnected();
  const touchOpenSites = () => { for (const page of context.pages()) jar.touch(page.url()); };
  const run = () => perfScope('timer:browser-sign-ins', () => replica.sync().catch(error => {
    if (alive()) console.warn('[browser] Sign-ins are out of step for now:', error instanceof Error ? error.message : error);
  }));
  const after = (ms: number) => {
    clearTimeout(timer);
    if (!alive()) return;
    timer = setTimeout(() => {
      if (Date.now() - lookedAt >= OPEN_SITES_MS) { lookedAt = Date.now(); touchOpenSites(); }
      void run().finally(() => after(listening.get(open.profile)?.size ? SHARED_MS : ALONE_MS));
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
    if (sharing.get(open.profile)?.jar === jar) sharing.delete(open.profile);
  };
  browser.once('disconnected', stop);
  sharing.set(open.profile, { jar, replica, touchOpenSites, soon, stop });
  await within(run(), OPENING_MS);
  await release?.();
  after(SHARED_MS);
}

const lastUrl = processState('browser.sign-in-pages', () => new WeakMap<Page, string>());

/** A page went somewhere. What its site keeps may have changed, and so may the one it left. */
export function pageMoved(profile: string, page: Page): void {
  const now = sharing.get(profile);
  const left = lastUrl.get(page);
  lastUrl.set(page, page.url());
  if (!now) return;
  if (left) now.jar.touch(left);
  now.jar.touch(page.url());
  // It may have signed them in, and they may be on their way to the same site in the app.
  if (listening.get(profile)?.size) now.soon();
}

/** Before a browser closes: whatever happened in it since the last look, a sign-out most of all. */
export async function settleSignIns(profile: string): Promise<void> {
  if (!isInApp(profile)) return;
  const now = sharing.get(profile);
  if (now) {
    now.touchOpenSites();
    await within(now.replica.sync().catch(() => {}), CLOSING_MS);
  }
  await signInStore(profile).flush().catch(() => {});
}

/** A desktop app is there, so what happens here should reach it soon. `ended`: the profile was deleted. */
export function listenToSignIns(profile: string, tell: (state: { store: string; rev: number }) => void, ended: () => void): () => void {
  const store = signInStore(profile);
  const apps = listening.get(profile) ?? new Set();
  listening.set(profile, apps);
  const say = () => tell({ store: store.id, rev: store.rev });
  apps.add(ended);
  const unwatch = watchSignIns(store, say);
  sharing.get(profile)?.soon();
  say();
  let over = false;
  return () => { if (!over) { over = true; apps.delete(ended); unwatch(); } };
}

/** Its profile was deleted. Each app that listens finds out as it asks again. */
export async function forgetSignIns(profile: string): Promise<void> {
  for (const ended of [...listening.get(profile) ?? []]) ended();
  listening.delete(profile);
  await forgetSignInStore(profile);
}
