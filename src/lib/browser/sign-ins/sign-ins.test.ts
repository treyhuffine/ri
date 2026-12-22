import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { getBrowserProfileDir } from '@/lib/config/paths';
import { cookieKey, cookieValue, differs, markOf, readCookie, sharedCookie, signInsOf, siteKey, type JarCookie } from './model';
import { createReplica, newReplica, type Jar, type SignInRequest } from './replica';
import { exchangeSignIns, signInStore, type SignInStore } from './store';
import { hasSignIn, siteOf } from './home';

let root: string;
let clock: number;
let profile = 0;
const before = process.env.RI_ROOT;
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'ri-sign-ins-')); process.env.RI_ROOT = root; clock = Date.now(); });
afterEach(() => { if (before === undefined) delete process.env.RI_ROOT; else process.env.RI_ROOT = before; fs.rmSync(root, { recursive: true, force: true }); });

const cookie = (name: string, value: string, extra: Partial<JarCookie> = {}): JarCookie => ({
  name, value, domain: '.northwind.example', path: '/', expires: null, httpOnly: true, secure: true, sameSite: 'Lax', partition: null, ...extra,
});

/** A browser that keeps what it's given, with the parts of one that matter here. */
function browser(store: SignInStore, state = newReplica()) {
  const entries = new Map<string, string>();
  let online = true;
  let meanwhile = () => {};
  const jar: Jar = {
    read: async () => ({ entries: new Map(entries), covers: () => true }),
    write: async changes => {
      for (const [key, value] of changes) if (value === null) entries.delete(key); else if (!value.includes('refused')) entries.set(key, value);
      return new Map([...entries].filter(([key]) => changes.has(key)));
    },
  };
  const start = () => createReplica({
    jar, state, save: () => {}, now: () => clock,
    exchange: async (request: SignInRequest) => {
      if (!online) throw new Error('offline');
      const answer = exchangeSignIns(store, JSON.parse(JSON.stringify(request)), clock);
      meanwhile(); meanwhile = () => {};
      return answer;
    },
  });
  let replica = start();
  return {
    entries, state,
    sync: () => replica.sync(),
    set: (...cookies: JarCookie[]) => { for (const one of cookies) entries.set(cookieKey(one), cookieValue(one)); },
    drop: (...cookies: JarCookie[]) => { for (const one of cookies) entries.delete(cookieKey(one)); },
    value: (one: JarCookie) => { const value = entries.get(cookieKey(one)); return value === undefined ? undefined : readCookie(cookieKey(one), value)!.value; },
    offline: (away: boolean) => { online = !away; },
    during: (work: () => void) => { meanwhile = work; },
    /** Quit and open again. Cookies that end with the browser are gone. */
    restart: () => { for (const [key, value] of entries) if (readCookie(key, value)?.expires === null) entries.delete(key); replica = start(); },
  };
}
const fresh = () => signInStore(`test-${profile++}`);
const SID = cookie('sid', 'one');

describe('sharing sign-ins', () => {
  it('takes a sign-in to the other browser, and a sign-out back', async () => {
    const store = fresh();
    const home = browser(store), desk = browser(store);
    desk.set(SID);
    await desk.sync(); await home.sync();
    expect(home.value(SID)).toBe('one');
    clock += 1_000;
    home.drop(SID);
    await home.sync(); await desk.sync();
    expect(desk.value(SID)).toBeUndefined();
  });

  it('puts together what each already had, and keeps what the Home has when both have the same one', async () => {
    const store = fresh();
    const home = browser(store), desk = browser(store);
    home.set(SID, cookie('home', 'h'));
    desk.set(cookie('sid', 'other'), cookie('desk', 'd'));
    await home.sync(); await desk.sync(); await home.sync();
    for (const one of [home, desk]) expect([one.value(SID), one.value(cookie('home', '')), one.value(cookie('desk', ''))]).toEqual(['one', 'h', 'd']);
  });

  it('brings back cookies that ended with the app, and never takes quitting for signing out', async () => {
    const store = fresh();
    const home = browser(store), desk = browser(store);
    desk.set(SID, cookie('stays', 'x', { expires: clock / 1000 + 86_400 }));
    await desk.sync(); await home.sync();
    desk.restart();
    expect(desk.value(SID)).toBeUndefined();
    await desk.sync(); await home.sync();
    expect([desk.value(SID), home.value(SID)]).toEqual(['one', 'one']);
  });

  it('tells what happened while it was away', async () => {
    const store = fresh();
    const home = browser(store), desk = browser(store);
    desk.set(SID, cookie('b', 'b', { expires: clock / 1000 + 86_400 }));
    await desk.sync(); await home.sync();
    desk.offline(true);
    clock += 1_000;
    desk.drop(cookie('b', ''));
    desk.set(cookie('sid', 'two'));
    await expect(desk.sync()).rejects.toThrow('offline');
    desk.restart();
    desk.set(cookie('sid', 'two'));
    desk.offline(false);
    clock += 60_000;
    await desk.sync(); await home.sync();
    expect([home.value(SID), home.value(cookie('b', ''))]).toEqual(['two', undefined]);
  });

  it('keeps the newer of two changes, whichever arrives first', async () => {
    const store = fresh();
    const home = browser(store), desk = browser(store);
    desk.set(SID);
    await desk.sync(); await home.sync();
    desk.offline(true);
    clock += 1_000;
    desk.set(cookie('sid', 'older'));
    await desk.sync().catch(() => {});
    clock += 10_000;
    home.set(cookie('sid', 'newer'));
    await home.sync();
    desk.offline(false);
    clock += 1_000;
    await desk.sync(); await home.sync();
    expect([desk.value(SID), home.value(SID)]).toEqual(['newer', 'newer']);
  });

  it('never puts an old value over one the site just renewed', async () => {
    const store = fresh();
    const home = browser(store), desk = browser(store);
    desk.set(SID);
    await desk.sync(); await home.sync();
    clock += 1_000;
    home.set(cookie('sid', 'from home'));
    await home.sync();
    clock += 1_000;
    desk.during(() => desk.set(cookie('sid', 'renewed here')));
    await desk.sync();
    expect(desk.value(SID)).toBe('renewed here');
    await desk.sync(); await home.sync();
    expect(home.value(SID)).toBe('renewed here');
  });

  it('goes quiet once they agree', async () => {
    const store = fresh();
    const home = browser(store), desk = browser(store);
    desk.set(SID, cookie('a', 'refused'), cookie('long', 'x', { expires: clock / 1000 + 86_400 * 3_000 }));
    for (let round = 0; round < 3; round++) { await desk.sync(); await home.sync(); }
    const { rev } = store;
    clock += 1_000;
    // Each visit moves a cookie's end a little. That's not worth a word.
    desk.set(cookie('long', 'x', { expires: clock / 1000 + 86_400 * 3_000 }));
    await desk.sync(); await home.sync(); await desk.sync();
    expect(store.rev).toBe(rev);
  });

  it('starts over when the Home has another record, losing nothing', async () => {
    const desk = browser(fresh());
    desk.set(SID);
    await desk.sync();
    const other = fresh();
    const home = browser(other);
    home.set(cookie('new', 'n'));
    await home.sync();
    const moved = browser(other, desk.state);
    moved.set(SID);
    await moved.sync(); await home.sync();
    expect([moved.value(cookie('new', '')), home.value(SID)]).toEqual(['n', 'one']);
  });

  it('sends a large set in parts', async () => {
    const store = fresh();
    const home = browser(store), desk = browser(store);
    desk.set(...Array.from({ length: 1_300 }, (_, at) => cookie(`c${at}`, 'x'.repeat(2_000))));
    await desk.sync(); await home.sync();
    expect(home.entries.size).toBe(1_300);
  });

  it('ends up the same everywhere, whatever happens in whatever order', async () => {
    let seed = 7;
    const random = (below: number) => { seed = (seed * 48271) % 2147483647; return seed % below; };
    for (let story = 0; story < 60; story++) {
      const store = fresh();
      const all = [browser(store), browser(store), browser(store)];
      let step = 0;
      for (; step < 40; step++) {
        clock += 1 + random(5_000);
        const one = all[random(3)];
        const about = cookie(`c${random(4)}`, `v${step}`, { expires: random(2) ? null : clock / 1000 + 86_400 });
        const act = random(8);
        if (act < 3) one.set(about); else if (act === 3) one.drop(about); else if (act === 4) one.offline(!!random(2)); else if (act === 5) one.restart();
        else if (act === 6) one.during(() => one.set(about));
        if (random(2)) await one.sync().catch(() => {});
      }
      for (const one of all) one.offline(false);
      for (let round = 0; round < 3; round++) for (const one of all) await one.sync();
      const [first, ...rest] = all.map(one => JSON.stringify([...one.entries].sort()));
      expect(rest, `story ${story}`).toEqual([first, first]);
      const { rev } = store;
      for (const one of all) await one.sync();
      expect(store.rev).toBe(rev);
    }
  });
});

describe('what is shared', () => {
  it('leaves out what belongs to one browser, one computer or this Ri', () => {
    expect(sharedCookie(SID)).toBe(true);
    for (const one of [cookie('cf_clearance', 'x'), cookie('_ga', 'x'), cookie('ri_session', 'x'), cookie('ri_team_abc', 'x'), cookie('sid', 'x', { domain: 'localhost' }), cookie('sid', 'x', { domain: '192.168.1.4' })]) expect(sharedCookie(one), one.name).toBe(false);
  });

  it('takes the sign-in out of what a site keeps, and nothing from Ri itself', () => {
    const jwt = `eyJ${'a'.repeat(20)}.${'b'.repeat(20)}.c`;
    const kept = signInsOf('https://a.example', { items: { 'sb-x-auth-token': '{}', theme: 'dark', draft: 'text', blob: `{"t":"${jwt}"}` }, firebase: { 'firebase:authUser:k': '{}' } });
    expect([...kept.keys()]).toEqual([siteKey('firebase', 'https://a.example', 'firebase:authUser:k'), siteKey('item', 'https://a.example', 'sb-x-auth-token'), siteKey('item', 'https://a.example', 'blob')]);
    expect(signInsOf('https://ri.example', { items: { 'ri.token': 'secret', session: 'x' }, firebase: {} }).size).toBe(0);
  });

  it('notices a cookie that would end much sooner', () => {
    const at = (days: number) => { const one = cookie('sid', 'x', { expires: clock / 1000 + days * 86_400 }); return markOf(cookieKey(one), cookieValue(one)); };
    expect([differs(at(30), at(29), clock), differs(at(30), at(7), clock)]).toEqual([false, true]);
  });

  it('refuses what no browser should have sent', () => {
    const store = fresh();
    const send = (key: string, value: string | null) => exchangeSignIns(store, { store: store.id, seen: 0, from: 0, changes: [{ key, value, age: 0 }] }, clock);
    send(cookieKey(cookie('ri_session', 'x')), cookieValue(cookie('ri_session', 'x')));
    send(siteKey('item', 'http://localhost:3000', 'token'), 'x');
    send('nonsense', 'x');
    expect(store.entries.size).toBe(0);
  });
});

describe('the record on the Home', () => {
  it('is a private file that comes back as it was', async () => {
    const store = signInStore('kept');
    const desk = browser(store);
    desk.set(SID);
    await desk.sync();
    await store.flush();
    const file = path.join(getBrowserProfileDir('kept'), 'ri-sign-ins.json');
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    expect([saved.id, saved.rev, saved.entries.length]).toEqual([store.id, store.rev, 1]);
  });

  it('knows a whole site from one of its addresses, and whether the person is signed in there', async () => {
    const store = signInStore('agent');
    const desk = browser(store);
    desk.set(SID, cookie('guest', 'x', { domain: 'shop.example', httpOnly: false }), cookie('sid', 'x', { domain: 'www.alone.co.example' }));
    await desk.sync();
    expect([siteOf(store, 'app.northwind.example'), siteOf(store, 'www.shop.example'), siteOf(store, 'other.example:8443')]).toEqual(['northwind.example', 'shop.example', 'other.example']);
    expect([hasSignIn('app.northwind.example'), hasSignIn('shop.example'), hasSignIn('alone.co.example'), hasSignIn('other.example')]).toEqual([true, false, true, false]);
  });
});
