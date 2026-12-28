/** A tab that comes back with the browser, on a site whose sign-in changed in the desktop app meanwhile. */
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { startBrowserHome } from '@/test/fixtures/browser-home';
import { testChromiumPath } from '@/test/fixtures/test-chromium';
import { getActivePage, getSession, openPages, stopBrowser } from '../runtime';
import { settleSignIns } from './home';
import { cookieValue, hostOfKey, readCookie } from './model';
import { exchangeSignIns, signInStore } from './store';

const site = vi.hoisted(() => ({ port: 0 }));
// Sign-ins on this computer's own addresses aren't shared, so the site has a name.
vi.mock('node:child_process', async original => {
  const real = await original<typeof import('node:child_process')>();
  return { ...real, spawn: (command: string, args: string[], options: object) => real.spawn(command, args.some(arg => arg.startsWith('--user-data-dir')) ? [...args, `--host-resolver-rules=MAP *.example 127.0.0.1:${site.port}`] : args, options) };
});
const chromium = testChromiumPath();

describe.skipIf(!chromium)('a sign-in that changed while the browser was closed', () => {
  let home: ReturnType<typeof startBrowserHome>;
  let server: http.Server;

  beforeAll(async () => {
    home = startBrowserHome(chromium!);
    // Answers late, and gives whoever comes a session: the one they had again, or a guest's.
    server = http.createServer((request, response) => {
      const who = new URL(request.url!, `http://${request.headers.host}`).searchParams.get('in');
      const had = /sid=(\w+)/.exec(request.headers.cookie ?? '')?.[1];
      setTimeout(() => {
        response.setHeader('set-cookie', `sid=${who ?? had ?? 'guest'}; Path=/; HttpOnly`);
        response.setHeader('content-type', 'text/html').end(`<title>${who ?? had ?? 'nobody'}</title>`);
      }, who ? 0 : 1_200);
    }).listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    site.port = (server.address() as AddressInfo).port;
  });
  afterAll(async () => { await home.stop('agent'); server.closeAllConnections(); server.close(); });

  const start = () => getSession({ profile: 'agent', headless: true });
  const at = async (address: string) => { const page = await getActivePage(await start()); await page.goto(`http://${address}`); return page.title(); };

  it.each([['signed out', null, 'nobody'], ['signed in as someone new', 'Sam', 'Sam']])('isn\'t undone by a tab it reopens, when they %s', async (_what, sid, shown) => {
    expect(await at('app.slow.example/?in=Robin')).toBe('Robin');
    expect(await at('app.slow.example/')).toBe('Robin');
    await stopBrowser('agent');

    const store = signInStore('agent');
    const [key, { value }] = [...store.entries].find(([key]) => hostOfKey(key) === 'app.slow.example')!;
    exchangeSignIns(store, { store: store.id, seen: store.rev, from: null, changes: [{ key, value: sid && cookieValue({ ...readCookie(key, value!)!, value: sid }), age: 0 }] });
    const page = await vi.waitFor(async () => {
      const page = openPages(await start()).find(page => page.url().includes('slow.example'));
      expect(await page?.title()).toBe(shown);
      return page!;
    }, { timeout: 20_000 });
    // Longer than the site takes to answer anything it was asked at the start.
    await new Promise(resolve => setTimeout(resolve, 1_500));
    await settleSignIns('agent');
    const now = store.entries.get(key)!.value;
    expect([now && readCookie(key, now)!.value, await page.title()]).toEqual([sid ?? 'guest', shown]);
    // It can still go back to where it was.
    expect(await page.evaluate(() => history.length)).toBeGreaterThan(1);
  }, 60_000);
});
