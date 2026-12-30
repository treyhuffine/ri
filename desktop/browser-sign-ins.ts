/**
 * Keeps one profile of the desktop app's own browser, and the same one on the
 * Home, signed in to the same sites (docs/shared-home-browser.md, "One set of
 * sign-ins"). With a Home on another computer that takes the person's yes
 * (browser-sharing.ts), and they're locked on the way. Without it, that Home
 * only hears which pages they visited, so Recent is one list.
 *
 * This is the only part of the app that touches them. They go from the
 * browser's own session straight to the Home with the person's key, and never
 * through a page, Ri's included. Only marks of them are kept on this computer.
 */
import { WebContentsView, type Session } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { giveSignIns, type GiveOptions } from '../src/lib/browser/import/give';
import { createSignInJar, HIDDEN_PAGE, type CookieAccess, type HiddenPage, type Send, type SignInJar } from '../src/lib/browser/sign-ins/jar';
import { askLocked, makeKeys, type LockedAnswer } from '../src/lib/browser/sign-ins/lock';
import type { JarCookie } from '../src/lib/browser/sign-ins/model';
import { createReplica, newReplica, type Replica, type ReplicaState, type SignInAnswer, type SignInRequest } from '../src/lib/browser/sign-ins/replica';

export const signInsEndpoint = (profile: string | null) => `/api/browser/sign-ins${profile ? `?profile=${profile}` : ''}`;
/** What the Home answers for a profile that was deleted. */
export const GONE = 410;
/** What it answers to something locked with a key that isn't its own any more. */
const WRONG_KEY = 412;
/** Sites set several cookies as someone signs in. */
const SETTLE_MS = 1_500;
/** Signing in needn't load a page, so the one in front is looked at again this often. */
const FRONT_MS = 30_000;
const ANSWER_MS = 30_000;
const MAX_WAIT_MS = 60_000;
/** The Home says something every 25 seconds, so a silence this long means the line is dead. */
const SILENCE_MS = 70_000;
/** Quitting waits this long for the Home. Each page that's open is a look at what its site keeps. */
const LEAVING_MS = 3_000;
const MAX_VISITS = 200;
/** What the Home takes (`serve.ts`). A diagram or a query can be an address of any length. */
const MAX_URL_CHARS = 8 * 1024;
const MAX_TITLE_CHARS = 1024;
/** Pages wait for the first exchange, but not on a Home that's slow to answer. */
const FIRST_MS = 5_000;

export interface BrowserSignInsOptions {
  /** One they made. Null is their own. */
  profile: string | null;
  /** They deleted it, here or on another device. */
  gone: () => void;
  /** Where this computer keeps its marks, one file per Home. */
  directory: string;
  /** The page in front, while someone can see it. */
  front: () => string | null;
  /** Every page that's open. */
  open: () => string[];
}

export interface SignInsHome {
  /** Names the file, and tells one Home from another. */
  id: string;
  session: Session;
  /** The Home's address, whose own sign-in is never shared. */
  origin: string;
  /** The two are one set of sign-ins. Otherwise it only hears where they've been. */
  shares: boolean;
  /** The key of a Home on another computer, for what goes there to be locked with. Null for one on this computer. */
  key: ((again?: boolean) => Promise<string>) | null;
  request: (path: string, init: RequestInit) => Promise<Response>;
}

export type BrowserSignIns = ReturnType<typeof createBrowserSignIns>;

export function createBrowserSignIns(options: BrowserSignInsOptions) {
  let current: ReturnType<typeof begin> | null = null;
  const endpoint = signInsEndpoint(options.profile);

  /** A cookie that ends with the browser is gone once the app has quit, but not when it only connects again. */
  const started = new Set<string>();

  function begin(home: SignInsHome) {
    let { request: reach, key: homeKey } = home;
    /** This side's half of the lock, made again each time and never kept. */
    const keys = makeKeys();
    const file = path.join(options.directory, `${home.id}-sign-ins.json`);
    const state = readState(file);
    const over = new AbortController();
    /** The app connected again, so there's no reason to wait any longer. */
    let again = new AbortController();
    let saving: ReturnType<typeof setTimeout> | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let due = Infinity;
    let visits = new Map<string, string>();
    /** The Home is being told something, visits included. */
    let telling: Promise<unknown> = Promise.resolve();
    /** The last thing the Home said it had. */
    let heard: { store: string; rev: number } | null = null;
    let failures = 0;
    let hidden: { view: WebContentsView; page: HiddenPage } | null = null;

    const save = () => {
      if (saving) clearTimeout(saving);
      saving = null;
      try {
        fs.mkdirSync(options.directory, { recursive: true, mode: 0o700 });
        fs.writeFileSync(`${file}.tmp`, JSON.stringify(state), { mode: 0o600 });
        fs.renameSync(`${file}.tmp`, file);
      } catch (error) { console.warn('[desktop] Could not save what the browsers agreed on:', message(error)); }
    };

    /** Speaks for the whole session. It's never on screen, and only ever visits empty pages. */
    async function page(): Promise<HiddenPage> {
      if (hidden && !hidden.view.webContents?.isDestroyed()) return hidden.page;
      const view = new WebContentsView({ webPreferences: { session: home.session, sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } });
      const { webContents: contents } = view;
      contents.setWindowOpenHandler(() => ({ action: 'deny' }));
      await contents.loadURL(HIDDEN_PAGE);
      contents.debugger.attach('1.3');
      const send: Send = (method, params) => contents.debugger.sendCommand(method, params);
      hidden = {
        view,
        page: {
          send,
          on: listener => {
            const on = (_event: unknown, method: string, params: unknown) => listener(method, params);
            contents.debugger.on('message', on);
            return () => { if (!contents.isDestroyed()) contents.debugger.off('message', on); };
          },
        },
      };
      return hidden.page;
    }

    const homeHost = new URL(home.origin).hostname;
    const cookies: CookieAccess = {
      read: async () => (await (await page()).send('Network.getAllCookies')).cookies,
      write: async some => (await page()).send('Network.setCookies', { cookies: some }),
    };
    const jar: SignInJar = createSignInJar({
      page, cookies,
      skip: host => !home.shares || host === homeHost,
    });
    const exchange = async (request: SignInRequest): Promise<SignInAnswer> => {
      const seen = [...visits].slice(0, MAX_VISITS).map(([url, title]) => ({ url, title }));
      const asked = { ...request, visits: seen };
      const tell = async (again: boolean) => {
        const locked = home.shares && homeKey ? askLocked(keys, await homeKey(again), options.profile, asked) : null;
        const response = await reach(endpoint, {
          method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(locked ? locked.request : asked),
          signal: AbortSignal.any([over.signal, AbortSignal.timeout(ANSWER_MS)]),
        });
        return { response, open: (answer: unknown) => (locked ? locked.open(answer as LockedAnswer) : answer) as SignInAnswer };
      };
      const told = tell(false).then(answer => (answer.response.status === WRONG_KEY ? tell(true) : answer));
      telling = told.catch(() => {});
      const { response, open } = await told;
      if (response.status === GONE) options.gone();
      if (!response.ok) throw new Error(`The Home answered ${response.status}`);
      for (const { url, title } of seen) if (visits.get(url) === title) visits.delete(url);
      return open(await response.json());
    };
    const replica: Replica = home.shares ? createReplica({
      jar, state, save: () => { saving ??= setTimeout(save, 1_000); }, dropped: !started.has(home.id),
      upToDate: () => !visits.size && heard?.store === state.store && heard.rev === state.rev,
      exchange,
    }) : { sync: async () => { if (visits.size) await exchange({ store: null, seen: 0, from: null, changes: [] }); } };

    async function sync(): Promise<void> {
      if (timer) clearTimeout(timer);
      timer = null;
      due = Infinity;
      if (over.signal.aborted) return;
      try { await replica.sync(); failures = 0; }
      catch (error) {
        if (over.signal.aborted) return;
        // Said once. A Home that's away or updating is nothing to fill a log with.
        if (!failures++) console.warn('[desktop] Sign-ins are out of step for now:', message(error));
        soon(Math.min(MAX_WAIT_MS, 2_000 * 2 ** Math.min(failures, 6)));
      }
    }
    /** The first of several reasons to look decides when. */
    function soon(ms = SETTLE_MS): void {
      const at = Date.now() + ms;
      if (over.signal.aborted || at >= due) return;
      if (timer) clearTimeout(timer);
      due = at;
      timer = setTimeout(() => void sync(), ms);
    }
    /** While the Home is away, what happens here waits for the next try. */
    const changed = () => { if (!failures) soon(); };

    async function follow(): Promise<void> {
      for (let wait = 1_000; !over.signal.aborted; wait = Math.min(MAX_WAIT_MS, wait * 2)) {
        const silent = new AbortController();
        let alarm: ReturnType<typeof setTimeout> | undefined;
        const listening = () => { clearTimeout(alarm); alarm = setTimeout(() => silent.abort(), SILENCE_MS); };
        try {
          listening();
          const response = await reach(endpoint, { signal: AbortSignal.any([over.signal, silent.signal]) });
          if (response.status === GONE) return options.gone();
          if (!response.ok || !response.body) throw new Error(`The Home answered ${response.status}`);
          const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
          for (let buffer = ''; ;) {
            const { done, value } = await reader.read();
            if (done) break;
            listening();
            wait = 1_000;
            buffer += value;
            for (let end; (end = buffer.indexOf('\n\n')) >= 0; buffer = buffer.slice(end + 2)) {
              if (!buffer.startsWith('data: ')) continue;
              heard = JSON.parse(buffer.slice(6, end)) as typeof heard;
              if (failures || heard!.store !== state.store || heard!.rev !== state.rev) soon(200);
            }
            if (buffer.length > 64_000) throw new Error('Not what the Home says');
          }
        } catch { /* it's tried again */ }
        clearTimeout(alarm);
        heard = null;
        await pause(wait, AbortSignal.any([over.signal, again.signal]));
      }
    }

    if (home.shares) home.session.cookies.on('changed', changed);
    const front = setInterval(() => { const url = options.front(); if (url && jar.touch(url)) changed(); }, FRONT_MS);
    started.add(home.id);
    // What they keep outside cookies counts too when two browsers meet, and only an open page can show it.
    for (const url of options.open()) jar.touch(url);
    if (home.shares) void follow();
    const first = sync();

    return {
      home,
      /** Once this browser has the sign-ins it should, or the Home has had long enough to say. */
      ready: Promise.race([first, new Promise<void>(resolve => setTimeout(resolve, FIRST_MS))]),
      /** The same Home, after a while without it. What happened here meanwhile is still remembered. */
      carryOn(next: SignInsHome): void {
        ({ request: reach, key: homeKey } = next);
        again.abort();
        again = new AbortController();
        failures = 0;
        // It may have moved on since. What's old here mustn't look like the latest.
        heard = null;
        soon(0);
      },
      visited(url: string, title: string, from: string | null) {
        if (url.length <= MAX_URL_CHARS && (title || !visits.has(url))) { visits.delete(url); visits.set(url, title.slice(0, MAX_TITLE_CHARS)); }
        if (visits.size > MAX_VISITS) visits.delete(visits.keys().next().value!);
        // The page it left may have signed them in on the way out.
        if (from) jar.touch(from);
        jar.touch(url);
        changed();
      },
      /** From another browser on this computer. A Home that shares has them too by the time they look. */
      async give(some: JarCookie[], from: GiveOptions): Promise<number> {
        // Until it's in step with the Home, what's put in it counts as old.
        await this.ready;
        const given = await giveSignIns(cookies, some, from);
        await home.session.cookies.flushStore();
        changed();
        return given;
      },
      /** The Home is about to clear them, and one that got there after would come back. */
      async forgetVisits(): Promise<void> { visits.clear(); await Promise.race([telling, new Promise(resolve => setTimeout(resolve, LEAVING_MS))]); },
      /**
       * Someone can sign out on a page without it going anywhere, so each one is
       * looked at. That takes a while with many open, so what's known goes first.
       */
      async settle(): Promise<void> {
        await sync();
        for (const url of options.open()) jar.touch(url);
        await sync();
      },
      stop() {
        over.abort();
        home.session.cookies.off('changed', changed);
        clearInterval(front);
        if (timer) clearTimeout(timer);
        save();
        if (hidden && !hidden.view.webContents?.isDestroyed()) hidden.view.webContents.close();
        hidden = null;
        visits = new Map();
      },
    };
  }

  return {
    /** Start with a Home, or carry on with it after a reconnect. Pages opened before it's done would be signed out of too much. */
    start(home: SignInsHome): Promise<void> {
      if (current && current.home.id === home.id && current.home.session === home.session && current.home.origin === home.origin && current.home.shares === home.shares) current.carryOn(home);
      else {
        current?.stop();
        current = begin(home);
      }
      return current.ready;
    },
    visited(url: string, title: string, from: string | null): void { current?.visited(url, title, from); },
    async forgetVisits(): Promise<void> { await current?.forgetVisits(); },
    async give(cookies: JarCookie[], from: GiveOptions): Promise<number> {
      if (!current) throw new Error('The browser opens once Ri is connected.');
      return current.give(cookies, from);
    },
    /** Tell the Home what happened just now, while the pages are still there. A Home that can't be reached hears it next time. */
    async settle(): Promise<void> {
      if (current) await Promise.race([current.settle(), new Promise(resolve => setTimeout(resolve, LEAVING_MS))]);
    },
    async close(): Promise<void> {
      const leaving = current;
      await this.settle();
      if (current === leaving) current = null;
      leaving?.stop();
    },
    /** Without a last look, for a profile that's gone or a Home they left. */
    stop(): void { current?.stop(); current = null; },
  };
}

function readState(file: string): ReplicaState {
  try { return { ...newReplica(), ...JSON.parse(fs.readFileSync(file, 'utf8')) as ReplicaState }; } catch { return newReplica(); }
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

const pause = (ms: number, signal: AbortSignal) => new Promise<void>(resolve => {
  const done = () => { clearTimeout(timer); signal.removeEventListener('abort', done); resolve(); };
  const timer = setTimeout(done, ms);
  signal.addEventListener('abort', done, { once: true });
  if (signal.aborted) done();
});
