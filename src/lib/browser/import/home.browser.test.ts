/** Importing on the Home, into a real Chromium. The browser it comes from is made up. */
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { startBrowserHome } from '@/test/fixtures/browser-home';
import { testChromiumPath } from '@/test/fixtures/test-chromium';
import { frontPage, getSession, stopBrowser } from '../runtime';
import { withCookies } from '../session';
import { hostOfKey, readCookie } from '../sign-ins/model';
import { signInStore } from '../sign-ins/store';
import { lock, makeChromium } from './fixtures';
import { importCookies } from './home';

const site = vi.hoisted(() => ({ port: 0 }));
// Sign-ins on this computer's own addresses aren't shared, so the site has a name.
vi.mock('node:child_process', async original => {
  const real = await original<typeof import('node:child_process')>();
  return { ...real, spawn: (command: string, args: string[], options: object) => real.spawn(command, args.some(arg => arg.startsWith('--user-data-dir')) ? [...args, `--host-resolver-rules=MAP *.example 127.0.0.1:${site.port}`] : args, options) };
});
const chromium = testChromiumPath();

describe.skipIf(!chromium)('importing on the Home', () => {
  let home: ReturnType<typeof startBrowserHome>;
  let server: http.Server;
  let elsewhere: string;
  beforeAll(async () => {
    home = startBrowserHome(chromium!);
    server = http.createServer((request, response) => {
      const who = new URL(request.url!, `http://${request.headers.host}`).searchParams.get('in');
      if (who) response.setHeader('set-cookie', `sid=${who}; Path=/; HttpOnly; Max-Age=86400`);
      response.setHeader('content-type', 'text/html').end(`<title>${who ?? /sid=(\w+)/.exec(request.headers.cookie ?? '')?.[1] ?? 'nobody'}</title>`);
    }).listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    site.port = (server.address() as AddressInfo).port;
    elsewhere = fs.mkdtempSync(path.join(os.tmpdir(), 'ri-import-home-'));
    makeChromium(path.join(elsewhere, '.config', 'google-chrome', 'Default', 'Cookies'), [
      { domain: 'app.northwind.example', name: 'sid', value: '', secure: false, locked: lock('Sam', { secret: 'peanuts', rounds: 1, host: 'app.northwind.example' }) },
    ]).close();
  });
  afterAll(async () => { await home.stop('agent'); server.closeAllConnections(); server.close(); fs.rmSync(elsewhere, { recursive: true, force: true }); });

  const who = async (query = '') => { const page = await frontPage(await getSession({ profile: 'agent', headless: true })); await page.goto(`http://app.northwind.example/${query}`); return page.title(); };
  const kept = () => [...signInStore('agent').entries].flatMap(([key, { value }]) => (value && hostOfKey(key) === 'app.northwind.example' ? [readCookie(key, value)!.value] : []));

  it('lasts, in a browser that was open before Ri had joined it', async () => {
    expect(await who('?in=Robin')).toBe('Robin');
    await stopBrowser('agent');
    expect(kept()).toEqual(['Robin']);
    // Left open by Ri before it restarted, or opened by a command.
    await withCookies('agent', cookies => cookies.read());

    expect(await importCookies({ domain: 'http://app.northwind.example/login', profile: 'agent', computer: { platform: 'linux', home: elsewhere, env: {} }, ask: async () => '' }))
      .toEqual({ imported: 1, domain: 'app.northwind.example', source: 'chrome' });
    // A command that asked is over now, so it's written down already.
    expect(kept()).toEqual(['Sam']);
    expect(await who()).toBe('Sam');
    await stopBrowser('agent');
    expect(await who()).toBe('Sam');
  });
});
