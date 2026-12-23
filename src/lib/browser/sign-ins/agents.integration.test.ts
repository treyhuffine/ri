/**
 * One sign-in for the person and every agent, with real browsers on a
 * throwaway Home. RI_BROWSER_E2E=1, like the other real-browser tests here.
 */
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { detectBrowsers } from '../chromium';
import { getActivePage, getSession, stopBrowser } from '../runtime';
import { closeBrowser } from '../session';

const site = vi.hoisted(() => ({ port: 0 }));
vi.mock('node:child_process', async original => {
  const real = await original<typeof import('node:child_process')>();
  return { ...real, spawn: (command: string, args: string[], options: object) => real.spawn(command, args.some(arg => arg.startsWith('--user-data-dir')) ? [...args, `--host-resolver-rules=MAP *.example 127.0.0.1:${site.port}`] : args, options) };
});

const RUN = process.env.RI_BROWSER_E2E === '1' && detectBrowsers().length > 0;

describe.skipIf(!RUN)('sign-ins shared with agents', () => {
  let root: string;
  let server: http.Server;
  let queries: typeof import('@/lib/db/queries');
  const visits: string[] = [];

  beforeAll(async () => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ri-lend-')));
    process.env.RI_ROOT = root;
    process.env.RI_DB_PATH = path.join(root, 'data.db');
    process.env.RI_MIRROR_DISABLED = '1';
    server = http.createServer((request, response) => {
      const url = new URL(request.url!, `http://${request.headers.host}`);
      const who = url.searchParams.get('in');
      const base = url.hostname.split('.').slice(-2).join('.');
      visits.push(url.hostname);
      // Answers late, and gives whoever comes a session: the one they had again, or a guest's.
      if (base === 'slow.example') {
        const had = /sid=(\w+)/.exec(request.headers.cookie ?? '')?.[1];
        return void setTimeout(() => {
          response.setHeader('set-cookie', [`sid=${who ?? had ?? 'guest'}; Path=/; HttpOnly`]);
          response.setHeader('content-type', 'text/html').end(`<title>${who ?? had ?? 'nobody'}</title>`);
        }, who ? 0 : 1_200);
      }
      if (who) response.setHeader('set-cookie', [`sid=${who}; Path=/; HttpOnly; Max-Age=86400; Domain=${base}`, `user=${who}; Path=/; HttpOnly; Max-Age=86400; Domain=${base}`]);
      else if (url.pathname === '/out') response.setHeader('set-cookie', [`sid=; Path=/; Max-Age=0; Domain=${base}`, `user=; Path=/; Max-Age=0; Domain=${base}`]);
      else if (!request.headers.cookie?.includes('sid=')) response.setHeader('set-cookie', [`sid=guest; Path=/; HttpOnly; Domain=${base}`]);
      const now = who ?? (url.pathname !== '/out' && /user=\w/.test(request.headers.cookie ?? '') ? /sid=(\w+)/.exec(request.headers.cookie!)?.[1] : undefined);
      response.setHeader('content-type', 'text/html').end(`<title>${now ?? 'nobody'}</title>${now ? '' : '<input type="password">'}<script>${who ? `localStorage.setItem('auth_token', '${who}')` : ''}</script>`);
    }).listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    site.port = (server.address() as AddressInfo).port;
    queries = await import('@/lib/db/queries');
  }, 45_000);
  afterAll(async () => {
    await Promise.all(['agent', 'someone-else', ...agents].map(profile => closeBrowser(profile))).catch(() => {});
    server?.closeAllConnections(); server?.close();
    if (root) fs.rmSync(root, { recursive: true, force: true });
  });

  const agents: string[] = [];
  const makeAgent = (name: string, ownSignIns: boolean | null = null) => {
    const { id } = queries.createWorkspace({ name, cwd: path.join(root, name), isGit: false, filesToCopy: [], status: 'active', ownSignIns });
    agents.push(`ws-${id}`);
    return `ws-${id}`;
  };
  /** What the person's switch does when it's saved. */
  const choose = async (profile: string, ownSignIns: boolean | null) => {
    queries.updateWorkspace(profile.slice(3), { ownSignIns });
    await (await import('./home')).signInsChanged(profile);
  };
  /** The state an agent's browser was in before sign-ins were shared. */
  const fromBefore = async (name: string, signIn: string) => {
    const profile = makeAgent(name, true);
    await at(profile, signIn);
    await stopBrowser(profile);
    queries.updateWorkspace(profile.slice(3), { ownSignIns: null });
    return profile;
  };
  const open = async (profile: string) => getActivePage(await getSession({ profile, headless: true }));
  const at = async (profile: string, address: string) => { const page = await open(profile); await page.goto(`http://${address}`); return page.title(); };
  const soon = (profile: string, address: string, who: string) => vi.waitFor(async () => expect(await at(profile, address)).toBe(who), { timeout: 15_000, interval: 500 });

  it('signs in every agent wherever the person is, and the person wherever they sign an agent in', async () => {
    const [planning, writing] = [makeAgent('Planning'), makeAgent('Writing')];
    expect(await at('agent', 'www.northwind.example/?in=Robin')).toBe('Robin');
    await stopBrowser('agent');
    // Its first page already is, on any address of the site, with what the site keeps in the page.
    expect(await at(planning, 'app.northwind.example/')).toBe('Robin');
    expect(await at(planning, 'www.northwind.example/')).toBe('Robin');
    expect(await (await open(planning)).evaluate(() => localStorage.getItem('auth_token'))).toBe('Robin');

    expect(await at(writing, 'www.contoso.example/?in=Robin')).toBe('Robin');
    await soon(planning, 'app.contoso.example/', 'Robin');
    await soon('agent', 'app.contoso.example/', 'Robin');
    // It's one sign-in, so it ends everywhere too.
    expect(await at('agent', 'www.contoso.example/out')).toBe('nobody');
    await soon(writing, 'app.contoso.example/', 'nobody');
    // One an agent asked for by name is someone else.
    expect(await at('someone-else', 'app.northwind.example/')).toBe('nobody');
    expect(await at('someone-else', 'app.northwind.example/?in=Tester')).toBe('Tester');
    await new Promise(resolve => setTimeout(resolve, 6_000));
    expect(await at('agent', 'app.northwind.example/')).toBe('Robin');
  }, 90_000);

  it('gives an agent sign-ins of its own, and back, without touching the person\'s', async () => {
    const agent = makeAgent('Billing');
    expect(await at('agent', 'www.northwind.example/?in=Robin')).toBe('Robin');
    await soon(agent, 'app.northwind.example/', 'Robin');
    const page = await open(agent);
    await choose(agent, true);
    // The page it's on shows it right away.
    await vi.waitFor(async () => expect(await page.title()).toBe('nobody'), { timeout: 10_000 });
    expect(await page.evaluate(() => localStorage.getItem('auth_token'))).toBeNull();
    expect(await at(agent, 'www.northwind.example/?in=Billing')).toBe('Billing');
    await new Promise(resolve => setTimeout(resolve, 6_000));
    expect(await at('agent', 'app.northwind.example/')).toBe('Robin');
    await stopBrowser(agent);
    expect(await at(agent, 'app.northwind.example/')).toBe('Billing');

    await choose(agent, false);
    await vi.waitFor(async () => expect(await (await open(agent)).title()).toBe('Robin'), { timeout: 10_000 });
    expect(await at('agent', 'www.northwind.example/')).toBe('Robin');
    // Chosen while it's closed, it's there when it opens.
    await stopBrowser(agent);
    await choose(agent, true);
    expect(await at(agent, 'app.northwind.example/')).toBe('nobody');
    expect(await at('agent', 'www.northwind.example/')).toBe('Robin');
  }, 90_000);

  it('leaves an agent as whoever it already was, until the site asks it to sign in', async () => {
    const { runAction } = await import('@/lib/actions/dispatch');
    expect(await at('agent', 'www.northwind.example/?in=Robin')).toBe('Robin');
    expect(await at('agent', 'www.fabrikam.example/?in=Robin')).toBe('Robin');
    const agent = await fromBefore('Support', 'app.northwind.example/?in=Support');
    expect(await at(agent, 'app.northwind.example/')).toBe('Support');
    expect(await at(agent, 'app.fabrikam.example/')).toBe('Robin');
    await new Promise(resolve => setTimeout(resolve, 6_000));
    expect(await at('agent', 'app.northwind.example/')).toBe('Robin');
    // A password box alone doesn't make it the person's.
    const { useYoursInstead } = await import('./home');
    const session = await getSession({ profile: agent, headless: true });
    expect(await useYoursInstead(session, 'http://app.northwind.example/settings')).toBe(false);
    expect(await at(agent, 'app.northwind.example/')).toBe('Support');
    // Its own is over. It reads the page and is in, without anyone being asked.
    expect(await at(agent, 'app.northwind.example/out')).toBe('nobody');
    const read = await runAction('browser_read', { url: 'http://app.northwind.example/', profile: agent }, { remote: false });
    expect(read).toMatchObject({ ok: true, result: { title: 'Robin' } });
    expect(await at('agent', 'app.northwind.example/')).toBe('Robin');
  }, 90_000);

  it('gives everyone the sign-in the person made because an agent asked, even where it used to have its own', async () => {
    const { shareNewSignIn } = await import('./home');
    const agent = await fromBefore('Research', 'app.wingtip.example/');
    expect(await at('agent', 'www.wingtip.example/')).toBe('nobody');
    // It has a visitor's session there, which can't be told from a sign-in, so at first it stays its own.
    expect(await at(agent, 'app.wingtip.example/?in=Robin')).toBe('Robin');
    await new Promise(resolve => setTimeout(resolve, 6_000));
    expect(await at('agent', 'www.wingtip.example/')).toBe('nobody');
    await shareNewSignIn(agent, 'app.wingtip.example');
    await soon('agent', 'www.wingtip.example/', 'Robin');
    expect(await at(agent, 'www.wingtip.example/')).toBe('Robin');
  }, 90_000);

  it.each([['signed out', null, 'nobody'], ['signed in as someone new', 'Sam', 'Sam']])('isn\'t undone by a tab it reopens, when they %s elsewhere meanwhile', async (_what, sid, shown) => {
    const { settleSignIns } = await import('./home');
    const { exchangeSignIns, signInStore } = await import('./store');
    const { hostOfKey, readCookie, cookieValue } = await import('./model');
    expect(await at('agent', 'app.slow.example/?in=Robin')).toBe('Robin');
    expect(await at('agent', 'app.slow.example/')).toBe('Robin');
    await settleSignIns('agent');
    await closeBrowser('agent');

    const store = signInStore('agent');
    const [key, { value }] = [...store.entries].find(([key]) => hostOfKey(key) === 'app.slow.example')!;
    exchangeSignIns(store, { store: store.id, seen: store.rev, from: null, changes: [{ key, value: sid && cookieValue({ ...readCookie(key, value!)!, value: sid }), age: 0 }] });
    visits.length = 0;
    const session = await getSession({ profile: 'agent', headless: true });
    const page = session.agent.context.pages().find(page => page.url().includes('slow.example'))!;
    await vi.waitFor(async () => expect(await page.title()).toBe(shown), { timeout: 10_000 });
    // Longer than the site takes to answer anything it was asked at the start.
    await new Promise(resolve => setTimeout(resolve, 1_500));
    await settleSignIns('agent');
    const now = store.entries.get(key)!.value;
    expect([now && readCookie(key, now)!.value, await page.title()]).toEqual([sid ?? 'guest', shown]);
    // It can still go back to where it was.
    expect(await page.evaluate(() => history.length)).toBeGreaterThan(1);
  }, 45_000);
});
