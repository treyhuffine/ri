/**
 * The person lets an agent use their own sign-in, with two real browsers on a
 * throwaway Home. RI_BROWSER_E2E=1, like the other real-browser tests here.
 */
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { detectBrowsers } from '../chromium';
import { browserControl, setBrowserHandBack } from '../control';
import { getActivePage, getSession } from '../runtime';
import { closeBrowser } from '../session';

const site = vi.hoisted(() => ({ port: 0 }));
vi.mock('node:child_process', async original => {
  const real = await original<typeof import('node:child_process')>();
  return { ...real, spawn: (command: string, args: string[], options: object) => real.spawn(command, args.some(arg => arg.startsWith('--user-data-dir')) ? [...args, `--host-resolver-rules=MAP *.example 127.0.0.1:${site.port}`] : args, options) };
});

const RUN = process.env.RI_BROWSER_E2E === '1' && detectBrowsers().length > 0;

describe.skipIf(!RUN)('letting an agent use their sign-in', () => {
  let root: string;
  let server: http.Server;
  let agent: string;
  let chat: string;
  const told: unknown[][] = [];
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
      if (who) response.setHeader('set-cookie', [`sid=${who}; Path=/; HttpOnly; Domain=${base}`]);
      else if (url.pathname === '/out') response.setHeader('set-cookie', [`sid=; Path=/; Max-Age=0; Domain=${base}`]);
      else if (!request.headers.cookie?.includes('sid=')) response.setHeader('set-cookie', [`sid=guest; Path=/; HttpOnly; Domain=${base}`]);
      response.setHeader('content-type', 'text/html').end(`<title>${who ?? /sid=(\w+)/.exec(request.headers.cookie ?? '')?.[1] ?? 'nobody'}</title><script>${who ? `localStorage.setItem('auth_token', '${who}')` : ''}</script>`);
    }).listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    site.port = (server.address() as AddressInfo).port;
    setBrowserHandBack((...args) => told.push(args));
    const queries = await import('@/lib/db/queries');
    const id = queries.createWorkspace({ name: 'Planning', cwd: path.join(root, 'planning'), isGit: false, filesToCopy: [], status: 'active' }).id;
    agent = `ws-${id}`;
    chat = queries.createChatSession({ harness: 'claude', type: 'execution', workspaceId: id, userId: 'local' }).id;
  }, 45_000);
  afterAll(async () => {
    await Promise.all([closeBrowser('agent'), closeBrowser(agent)]).catch(() => {});
    server?.closeAllConnections(); server?.close();
    if (root) fs.rmSync(root, { recursive: true, force: true });
  });

  const at = async (profile: string, address: string) => { const page = await getActivePage(await getSession({ profile, headless: true })); await page.goto(`http://${address}`); return page.title(); };

  it('signs the agent in, answers its request, keeps the two together, and can be taken back', async () => {
    const { showBrowserRequest } = await import('../hand-back');
    const { lendableSite, lendToRequest } = await import('../viewer-service');
    const { isLent, settleSignIns, takeBackSignIn } = await import('./home');
    const { targetIdOf } = await import('../runtime');

    expect(await at(agent, 'app.northwind.example/')).toBe('nobody');
    expect(await at(agent, 'app.northwind.example/')).toBe('guest');
    const theirs = await getSession({ profile: agent, headless: true });
    const ask = (host: string, tabId: string | null) => showBrowserRequest(chat, { profile: agent, workspaceId: agent.slice(3), reason: 'Sign in to Northwind', site: host, tabId })!;
    const request = ask('app.northwind.example', await targetIdOf(theirs, await getActivePage(theirs)));
    expect(await lendableSite(request)).toBeNull();
    await expect(lendToRequest(request, 'app.northwind.example')).rejects.toThrow('You aren\'t signed in to app.northwind.example');

    expect(await at('agent', 'www.northwind.example/?in=Robin')).toBe('Robin');
    expect(await at('agent', 'www.contoso.example/?in=Robin')).toBe('Robin');
    await settleSignIns('agent');
    expect(await lendableSite(request)).toBe('northwind.example');
    // Only what the button said, even when their sign-in has turned out to cover more since.
    await expect(lendToRequest(request, 'app.northwind.example')).rejects.toThrow('covers all of northwind.example');
    expect(isLent(agent, 'http://app.northwind.example/')).toBe(false);
    await lendToRequest(request, 'northwind.example');
    const page = await getActivePage(theirs);
    // On the page it asked about, without going there again.
    await vi.waitFor(async () => expect(await page.title()).toBe('Robin'), { timeout: 10_000 });
    expect(told).toEqual([[chat, 'lent', expect.objectContaining({ id: request, chat, name: 'Planning' })]]);
    expect(browserControl(agent).state).toBe('free');
    expect(isLent(agent, 'http://www.northwind.example/')).toBe(true);
    // The whole site, with what it keeps in the page, and no other.
    expect(await at(agent, 'www.northwind.example/')).toBe('Robin');
    expect(await page.evaluate(() => localStorage.getItem('auth_token'))).toBe('Robin');
    expect(await at(agent, 'www.contoso.example/')).toBe('nobody');

    // The site gives the person a new session. The agent isn't left with the old one.
    expect(await at('agent', 'www.northwind.example/?in=Renewed')).toBe('Renewed');
    await vi.waitFor(async () => expect(await at(agent, 'app.northwind.example/')).toBe('Renewed'), { timeout: 15_000, interval: 500 });

    await takeBackSignIn(theirs, 'http://app.northwind.example/');
    expect(isLent(agent, 'http://app.northwind.example/')).toBe(false);
    expect(await at(agent, 'app.northwind.example/')).toBe('nobody');
    await settleSignIns(agent);
    await settleSignIns('agent');
    expect(await at('agent', 'www.northwind.example/')).toBe('Renewed');
    expect(await lendableSite(ask('app.contoso.example', null))).toBe('contoso.example');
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
