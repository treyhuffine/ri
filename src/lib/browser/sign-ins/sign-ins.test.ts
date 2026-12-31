import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getBrowserProfileDir, getConfigDir } from '@/lib/config/paths';
import { cookieKey, cookieValue, differs, markOf, readCookie, sharedCookie, SIGNS_OUT, signInsOf, siteKey, type JarCookie } from './model';
import { createReplica, newReplica, type Jar, type SignInRequest } from './replica';
import { exchangeSignIns, signInStore, type SignInStore } from './store';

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
  let unreachable = '';
  const jar: Jar = {
    read: async () => ({ entries: new Map(entries), covers: () => true }),
    write: async changes => {
      const placed = new Map<string, string | null>();
      for (const [key, value] of changes) {
        if (unreachable && key.includes(unreachable)) continue;
        if (value === null) entries.delete(key); else if (!value.includes('refused')) entries.set(key, value);
        placed.set(key, entries.get(key) ?? null);
      }
      return placed;
    },
  };
  const start = (dropped = false) => createReplica({
    jar, state, save: () => {}, now: () => clock, dropped,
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
    cantReach: (site: string) => { unreachable = site; },
    /** Quit and open again. Cookies that end with the browser are gone. */
    restart: () => { for (const [key, value] of entries) if (readCookie(key, value)?.expires === null) entries.delete(key); replica = start(true); },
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

  it('puts together the sites each already had, and never half of one sign-in with half of another', async () => {
    const store = fresh();
    const home = browser(store), desk = browser(store);
    const at = (domain: string, name: string, value: string) => cookie(name, value, { domain });
    const all = (one: typeof home) => Object.fromEntries([...one.entries].map(([key, value]) => { const { domain, name, value: content } = readCookie(key, value)!; return [`${domain} ${name}`, content]; }));
    // Signed in to on both, as different people.
    home.set(at('.both.example', 'sid', 'Robin'), at('.both.example', 'token.0', 'Robin'));
    desk.set(at('.both.example', 'sid', 'Sam'), at('www.both.example', 'token.1', 'Sam'));
    // Only looked at on one, where a site gives strangers a session too.
    home.set(at('.looked.example', 'sid', 'stranger')); desk.set(at('.looked.example', 'sid', 'Sam'), at('.looked.example', 'user', 'Sam'));
    desk.set(at('.visited.example', 'sid', 'stranger')); home.set(at('.visited.example', 'sid', 'Robin'), at('.visited.example', 'user', 'Robin'));
    home.set(at('.home.example', 'sid', 'Robin')); desk.set(at('.desk.example', 'sid', 'Sam'));
    await home.sync(); await desk.sync(); await home.sync();
    expect(all(desk)).toEqual({
      '.both.example sid': 'Robin', '.both.example token.0': 'Robin', '.looked.example sid': 'Sam', '.looked.example user': 'Sam',
      '.visited.example sid': 'Robin', '.visited.example user': 'Robin', '.home.example sid': 'Robin', '.desk.example sid': 'Sam',
    });
    expect(all(home)).toEqual(all(desk));
    // From here on they're one, and the newest counts again.
    clock += 1_000;
    desk.set(at('.both.example', 'sid', 'Sam'));
    await desk.sync(); await home.sync();
    expect(all(home)['.both.example sid']).toBe('Sam');
  });

  /** What the sign-in pages of real sites give anyone, as they did in December 2026, and what signing in adds. A number is hours. */
  const PAGES: Array<{ site: string; anyone: Record<string, number | null>; member: string[] }> = [
    { site: 'github', anyone: { logged_in: 8760, _device_id: 8760, _gh_sess: null }, member: ['user_session', 'dotcom_user'] },
    { site: 'microsoft', anyone: { buid: 720, fpc: 720, 'esctx-0KlyDVUOoMQ': 0.2, stsservicecookie: null, esctx: null }, member: ['ESTSAUTHPERSISTENT'] },
    { site: 'linkedin', anyone: { UserMatchHistory: 720, bscookie: 8760, JSESSIONID: null }, member: ['li_at', 'li_rm'] },
    { site: 'vercel', anyone: { vercel_session_id: null }, member: ['authorization'] },
  ];

  it.each(PAGES)('never signs them out of $site because an agent only opened its sign-in page', async ({ site, anyone, member }) => {
    const domain = `.${site}.example`;
    const on = (name: string, who: string, hours: number | null) => cookie(name, who, { domain, expires: hours === null ? null : clock / 1000 + hours * 3600 });
    const visitor = Object.entries(anyone).map(([name, hours]) => on(name, 'nobody', hours));
    // Signed in days ago, and that browser was closed since.
    const signedIn = [...Object.entries(anyone).flatMap(([name, hours]) => (hours !== null && hours > 24 ? [on(name, 'Sam', hours)] : [])), ...member.map(name => on(name, 'Sam', 2160))];
    for (const [here, there] of [[signedIn, visitor], [visitor, signedIn]]) {
      const store = fresh();
      const home = browser(store), desk = browser(store);
      home.set(...there); desk.set(...here);
      await home.sync(); await desk.sync(); await home.sync();
      for (const one of [home, desk]) expect(signedIn.map(kept => one.value(kept))).toEqual(signedIn.map(() => 'Sam'));
      expect(home.entries).toEqual(desk.entries);
    }
  });

  it('settles a site the same way when it was stopped halfway, and again after they went apart', async () => {
    const store = fresh();
    const home = browser(store);
    home.set(SID, cookie('token.0', 'one')); await home.sync();
    const desk = browser(store);
    desk.set(cookie('sid', 'other'), cookie('token.1', 'other'));
    // It knows which record it is by now, and nothing more.
    desk.during(() => desk.offline(true));
    await expect(desk.sync()).rejects.toThrow('offline');
    desk.offline(false);
    desk.restart();
    desk.set(cookie('sid', 'other'), cookie('token.1', 'other'));
    await desk.sync(); await home.sync();
    for (const one of [desk, home]) expect([one.value(SID), one.value(cookie('token.0', '')), one.value(cookie('token.1', ''))]).toEqual(['one', 'one', undefined]);
    expect(desk.state.meeting).toBeUndefined();
    // Kept apart for a while: signed out there, and still signed in here. Joining again doesn't sign them out.
    clock += 1_000;
    home.drop(SID, cookie('token.0', '')); await home.sync();
    const again = browser(store);
    again.set(SID);
    await again.sync(); await home.sync();
    expect([again.value(SID), home.value(SID)]).toEqual(['one', 'one']);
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

  it('never takes a site\'s answer to a stranger for the person signing in, right after it opens', async () => {
    const store = fresh();
    const home = browser(store), desk = browser(store);
    desk.set(SID);
    await desk.sync(); await home.sync();
    desk.restart();
    desk.set(cookie('sid', 'guest'));
    await desk.sync(); await home.sync();
    expect([desk.value(SID), home.value(SID)]).toEqual(['one', 'one']);
    // From then on it's them.
    clock += 1_000;
    desk.set(cookie('sid', 'two'));
    await desk.sync(); await home.sync();
    expect(home.value(SID)).toBe('two');
    // Signed out elsewhere meanwhile, so the stranger's isn't kept either.
    desk.restart();
    clock += 1_000;
    home.drop(SID);
    await home.sync();
    desk.set(cookie('sid', 'guest'));
    await desk.sync(); await home.sync();
    expect([desk.value(SID), home.value(SID)]).toEqual([undefined, undefined]);
  });

  it('keeps a sign-in on its way here from being taken for older than what the site gives a stranger', async () => {
    const store = fresh();
    const home = browser(store), desk = browser(store);
    await desk.sync();
    home.set(SID);
    await home.sync();
    // They went there before this one had heard, or just as it does.
    clock += 1_000;
    desk.set(cookie('sid', 'guest'));
    await desk.sync(); await home.sync();
    expect([desk.value(SID), home.value(SID)]).toEqual(['one', 'one']);
    const OTHER = cookie('other', 'o');
    home.set(OTHER);
    await home.sync();
    clock += 1_000;
    desk.during(() => desk.set(cookie('other', 'guest')));
    await desk.sync(); await desk.sync(); await home.sync();
    expect([desk.value(OTHER), home.value(OTHER)]).toEqual(['o', 'o']);
    // Signed out in both, then in again here while the Home was away.
    home.drop(SID);
    await home.sync(); await desk.sync();
    desk.offline(true);
    clock += 1_000;
    desk.set(cookie('sid', 'again'));
    await desk.sync().catch(() => {});
    desk.offline(false);
    await desk.sync(); await home.sync();
    expect(home.value(SID)).toBe('again');
  });

  it('goes by the last of several changes made while the Home was away', async () => {
    const store = fresh();
    const home = browser(store), desk = browser(store);
    desk.set(SID);
    await desk.sync(); await home.sync();
    desk.offline(true);
    clock += 1_000;
    desk.set(cookie('sid', 'first'));
    await desk.sync().catch(() => {});
    clock += 1_000;
    home.set(cookie('sid', 'between'));
    await home.sync();
    clock += 1_000;
    desk.set(cookie('sid', 'last'));
    await desk.sync().catch(() => {});
    desk.offline(false);
    clock += 1_000;
    await desk.sync(); await home.sync();
    expect([desk.value(SID), home.value(SID)]).toEqual(['last', 'last']);
  });

  it('comes back to a site it couldn\'t reach, the next time it opens', async () => {
    const store = fresh();
    const home = browser(store), desk = browser(store);
    const kept = cookie('kept', 'k', { expires: clock / 1000 + 86_400 });
    desk.set(SID, kept);
    await desk.sync(); await home.sync();
    const NEW = cookie('new', 'n', { domain: '.away.example' });
    clock += 1_000;
    home.set(NEW);
    await home.sync();
    desk.cantReach('away.example');
    await desk.sync(); await desk.sync(); await home.sync();
    expect([desk.value(NEW), home.value(NEW)]).toEqual([undefined, 'n']);
    desk.cantReach('');
    desk.restart();
    await desk.sync();
    expect(desk.value(NEW)).toBe('n');
    // And a sign-out that couldn't be carried out isn't undone.
    clock += 1_000;
    home.drop(kept);
    await home.sync();
    desk.cantReach('northwind.example');
    await desk.sync(); await home.sync();
    expect([desk.value(kept), home.value(kept)]).toEqual(['k', undefined]);
    desk.cantReach('');
    desk.restart();
    await desk.sync(); await home.sync();
    expect([desk.value(kept), home.value(kept)]).toEqual([undefined, undefined]);
  });

  it('works with a clock that was set back', async () => {
    const store = fresh();
    const ages: Array<number | null> = [];
    const entries = new Map([[cookieKey(SID), cookieValue(SID)]]);
    let away = true;
    const replica = createReplica({
      jar: { read: async () => ({ entries: new Map(entries), covers: () => true }), write: async () => new Map() }, state: newReplica(), save: () => {}, now: () => clock,
      exchange: async request => { ages.push(...request.changes.map(({ age }) => age)); if (away && request.store) throw new Error('offline'); return exchangeSignIns(store, request, clock); },
    });
    await replica.sync().catch(() => {});
    entries.set(cookieKey(SID), cookieValue(cookie('sid', 'two')));
    await replica.sync().catch(() => {});
    clock -= 60_000;
    away = false;
    await replica.sync();
    expect(ages.every(age => age === null || age >= 0)).toBe(true);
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

  it.each([[false], [true]])('ends up as one person when both sign in at once (away from each other: %s)', async away => {
    const store = fresh();
    const home = browser(store), desk = browser(store);
    const who = (one: typeof home) => [one.value(SID), one.value(cookie('token', ''))];
    const both = async (first: [typeof home, string], last: [typeof home, string]) => {
      desk.offline(away);
      for (const [one, name] of [first, last]) {
        clock += 2_000;
        one.set(cookie('sid', name), cookie('token', name));
        await one.sync().catch(() => {});
      }
      desk.offline(false);
      clock += 5_000;
      for (let round = 0; round < 2; round++) { await desk.sync(); await home.sync(); }
      expect(who(desk)).toEqual(who(home));
      return who(home);
    };
    await home.sync(); await desk.sync();
    // Neither had been there. A site gives strangers one too, so the first the Home hears of stays, and all of it.
    expect(await both([home, 'Robin'], [desk, 'Sam'])).toEqual(['Robin', 'Robin']);
    // Signed in before, so a new one is them, and the last one counts.
    expect(await both([home, 'Alex'], [desk, 'Sam'])).toEqual(['Sam', 'Sam']);
    expect(await both([desk, 'Kim'], [home, 'Lee'])).toEqual(['Lee', 'Lee']);
  });

  it('wakes up days later with what the Home has by then, and signs nobody out', async () => {
    const store = fresh();
    const home = browser(store), desk = browser(store);
    const KEPT = (value: string) => cookie('remember', value, { expires: clock / 1000 + 86_400 * 30 });
    desk.set(SID, KEPT('day 0'), cookie('left', 'x', { domain: '.wingtip.example' }));
    await desk.sync(); await home.sync();
    // An agent uses it every day, and the site hands out a new one each time. It's signed out somewhere else meanwhile.
    for (let day = 1; day <= 5; day++) { clock += 86_400_000; home.set(cookie('sid', `day ${day}`), KEPT(`day ${day}`)); await home.sync(); }
    home.drop(cookie('left', '', { domain: '.wingtip.example' })); await home.sync();
    desk.offline(true);
    await desk.sync().catch(() => {});
    desk.offline(false);
    await desk.sync(); await home.sync();
    for (const one of [desk, home]) expect([one.value(SID), one.value(KEPT('')), one.value(cookie('left', '', { domain: '.wingtip.example' }))]).toEqual(['day 5', 'day 5', undefined]);
    // The same after it was quit for those days, which takes the cookies that end with it.
    for (let day = 6; day <= 8; day++) { clock += 86_400_000; home.set(cookie('sid', `day ${day}`), KEPT(`day ${day}`)); await home.sync(); }
    desk.restart();
    await desk.sync(); await home.sync();
    for (const one of [desk, home]) expect([one.value(SID), one.value(KEPT(''))]).toEqual(['day 8', 'day 8']);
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
    for (const one of [cookie('cf_clearance', 'x'), cookie('_ga', 'x'), cookie('ri_session', 'x'), cookie('ri_team_abc', 'x'), cookie('sid', 'x', { domain: 'localhost' }), cookie('sid', 'x', { domain: '192.168.1.4' }),
      cookie('_dd_s', 'x'), cookie('ph_key_posthog', 'x'), cookie('_sp_id.1fff', 'x'), ...['nas', 'printer.local', 'router.lan', 'wiki.internal', '100.101.102.103'].map(domain => cookie('sid', 'x', { domain }))]) expect(sharedCookie(one), one.name).toBe(false);
  });

  it('takes the sign-in out of what a site keeps, and nothing from Ri itself', () => {
    const jwt = `eyJ${'a'.repeat(20)}.${'b'.repeat(20)}.c`;
    const kept = signInsOf('https://a.example', { items: { 'sb-x-auth-token': '{}', theme: 'dark', draft: 'text', blob: `{"t":"${jwt}"}`, [`token-${'n'.repeat(2_000)}`]: 'x' }, firebase: { 'firebase:authUser:k': '{}' } });
    expect([...kept.keys()]).toEqual([siteKey('firebase', 'https://a.example', 'firebase:authUser:k'), siteKey('item', 'https://a.example', 'sb-x-auth-token'), siteKey('item', 'https://a.example', 'blob')]);
    expect(signInsOf('https://ri.example', { items: { 'ri.token': 'secret', session: 'x' }, firebase: {} }).size).toBe(0);
  });

  it('isn\'t held up by a page that keeps something made to be slow', () => {
    const started = performance.now();
    signInsOf('https://a.example', { items: { draft: 'eyJ'.repeat(10_900) }, firebase: {} });
    expect(performance.now() - started).toBeLessThan(250);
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

it('knows an address that signs out from one that only has the letters', () => {
  for (const url of ['/logout', '/wp-login.php?action=logout', '/users/sign_out', '/auth/log-out?next=/', '/doLogout', '/signOff']) expect([url, SIGNS_OUT.test(`https://northwind.example${url}`)]).toEqual([url, true]);
  for (const url of ['/', '/blog-outage', '/catalog-offers', '/design-offer', '/login', '/sign-in']) expect([url, SIGNS_OUT.test(`https://northwind.example${url}`)]).toEqual([url, false]);
});

describe('the record on the Home', () => {
  it('is a private file that says nothing without this Home\'s key, and comes back as it was', async () => {
    const store = signInStore('kept');
    const desk = browser(store);
    desk.set(SID);
    await desk.sync();
    await store.flush();
    const file = path.join(getBrowserProfileDir('kept'), 'ri-sign-ins.json');
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    const text = fs.readFileSync(file, 'utf8');
    for (const said of ['northwind', store.id]) expect(text).not.toContain(said);
    // Read again the way a restart does.
    fs.cpSync(path.dirname(file), getBrowserProfileDir('copied'), { recursive: true });
    const again = signInStore('copied');
    expect([again.id, again.rev, again.entries]).toEqual([store.id, store.rev, store.entries]);
    // Without the key it starts over, and every browser compares what it has.
    fs.cpSync(path.dirname(file), getBrowserProfileDir('taken'), { recursive: true });
    const key = path.join(getConfigDir(), 'sign-ins-key.json');
    expect(fs.statSync(key).mode & 0o777).toBe(0o600);
    fs.writeFileSync(file.replace('/kept/', '/taken/'), text.replace(/"locked":"(.)/, (_all, first) => `"locked":"${first === 'x' ? 'y' : 'x'}`));
    expect(signInStore('taken')).toMatchObject({ rev: 0, replica: null });
  });

  it('is locked soon after it was a plain one', async () => {
    const file = path.join(getBrowserProfileDir('plain'), 'ri-sign-ins.json');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ version: 1, id: 'one', rev: 1, replica: null, entries: [[cookieKey(SID), cookieValue(SID), 1, clock]] }));
    const store = signInStore('plain');
    expect([store.id, store.entries.size]).toEqual(['one', 1]);
    await vi.waitFor(() => expect(fs.readFileSync(file, 'utf8')).not.toContain('northwind'), { timeout: 5_000 });
  });

  it('still knows what the browser last agreed on when it was written with the ones it lent to', () => {
    const file = path.join(getBrowserProfileDir('lent-before'), 'ri-sign-ins.json');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const agreed = { store: 'one', rev: 3, marks: {}, untold: {} };
    fs.writeFileSync(file, JSON.stringify({ version: 1, id: 'one', rev: 3, lent: { 'ws-1': ['northwind.example'] }, replicas: { 'lent-before': agreed, 'ws-1': { ...agreed, rev: 1 } }, entries: [] }));
    expect(signInStore('lent-before')).toMatchObject({ id: 'one', rev: 3, replica: agreed });
  });
});
