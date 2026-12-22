/**
 * Keeps the desktop app's own browser and the one on the Home signed in to the
 * same sites (docs/shared-home-browser.md, "One set of sign-ins").
 *
 * This is the only part of the app that touches them. They go from the
 * browser's own session straight to the Home with the person's key, and never
 * through a page, Ri's included. Only marks of them are kept on this computer.
 */
import { WebContentsView, type Session } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { createSignInJar, HIDDEN_PAGE, type HiddenPage, type Send, type SignInJar } from '../src/lib/browser/sign-ins/jar';
import { createReplica, newReplica, type Replica, type ReplicaState, type SignInAnswer } from '../src/lib/browser/sign-ins/replica';

const ENDPOINT = '/api/browser/sign-ins';
/** Sites set several cookies as someone signs in. */
const SETTLE_MS = 1_500;
/** Signing in needn't load a page, so the one in front is looked at again this often. */
const FRONT_MS = 30_000;
const ANSWER_MS = 30_000;
const MAX_WAIT_MS = 60_000;
/** The Home says something every 25 seconds, so a silence this long means the line is dead. */
const SILENCE_MS = 70_000;
const LEAVING_MS = 1_500;
const MAX_VISITS = 200;

export interface BrowserSignInsOptions {
  /** Where this computer keeps its marks, one file per Home. */
  directory: string;
  /** The page in front, while someone can see it. */
  front: () => string | null;
}

export interface SignInsHome {
  /** Names the file, and tells one Home from another. */
  id: string;
  session: Session;
  /** The Home's address, whose own sign-in is never shared. */
  origin: string;
  request: (path: string, init: RequestInit) => Promise<Response>;
}

export type BrowserSignIns = ReturnType<typeof createBrowserSignIns>;

export function createBrowserSignIns(options: BrowserSignInsOptions) {
  let current: ReturnType<typeof begin> | null = null;

  function begin(home: SignInsHome) {
    const file = path.join(options.directory, `${home.id}-sign-ins.json`);
    const state = readState(file);
    const over = new AbortController();
    let saving: ReturnType<typeof setTimeout> | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let due = Infinity;
    let visits = new Map<string, string>();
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
    const jar: SignInJar = createSignInJar({
      page,
      cookies: {
        read: async () => (await (await page()).send('Network.getAllCookies')).cookies,
        write: async cookies => (await page()).send('Network.setCookies', { cookies }),
      },
      skip: host => host === homeHost,
    });
    const replica: Replica = createReplica({
      jar, state, save: () => { saving ??= setTimeout(save, 1_000); },
      upToDate: () => !visits.size && heard?.store === state.store && heard.rev === state.rev,
      exchange: async request => {
        const seen = [...visits].slice(0, MAX_VISITS).map(([url, title]) => ({ url, title }));
        const response = await home.request(ENDPOINT, {
          method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...request, visits: seen }),
          signal: AbortSignal.any([over.signal, AbortSignal.timeout(ANSWER_MS)]),
        });
        if (!response.ok) throw new Error(`The Home answered ${response.status}`);
        for (const { url, title } of seen) if (visits.get(url) === title) visits.delete(url);
        return await response.json() as SignInAnswer;
      },
    });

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
          const response = await home.request(ENDPOINT, { signal: AbortSignal.any([over.signal, silent.signal]) });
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
        await pause(wait, over.signal);
      }
    }

    home.session.cookies.on('changed', changed);
    const front = setInterval(() => { const url = options.front(); if (url && jar.touch(url)) changed(); }, FRONT_MS);
    void follow();
    void sync();

    return {
      visited(url: string, title: string, from: string | null) {
        if (title || !visits.has(url)) { visits.delete(url); visits.set(url, title); }
        if (visits.size > MAX_VISITS) visits.delete(visits.keys().next().value!);
        // The page it left may have signed them in on the way out.
        if (from) jar.touch(from);
        jar.touch(url);
        changed();
      },
      sync,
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
    /** Start with a Home, or carry on with it after a reconnect. */
    start(home: SignInsHome): void {
      current?.stop();
      current = begin(home);
    },
    visited(url: string, title: string, from: string | null): void { current?.visited(url, title, from); },
    /** Tell the Home what happened just now, then stop. A Home that can't be reached hears it next time. */
    async close(): Promise<void> {
      const leaving = current;
      current = null;
      if (!leaving) return;
      await Promise.race([leaving.sync(), new Promise(resolve => setTimeout(resolve, LEAVING_MS))]);
      leaving.stop();
    },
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
