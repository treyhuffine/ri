/**
 * One set of sign-ins, proved with the real parts: a Chromium run the way the
 * Home runs it, the desktop app's own browser in Electron, the Home's endpoint
 * between them, and sites that sign people in with cookies, with something they
 * keep in the page, and with Firebase. Off by default: RI_BROWSER_ELECTRON=1.
 * It uses a throwaway Home and profile, and every site is served from here.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { build } from 'esbuild';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { API_KEY_ID_HEADER, API_KEY_SCOPE_HEADER, CALLER_LOCATION_HEADER } from '@/lib/auth/request-key';
import { detectBrowsers } from '@/lib/browser/chromium';
import { frontPage, getSession, listTabs, type BrowserSession } from '@/lib/browser/runtime';
import { clearBrowserHistory, listBrowserHistory } from '@/lib/browser/history';
import { closeBrowser } from '@/lib/browser/session';
import { settleSignIns } from '@/lib/browser/sign-ins/home';
import { hostOfKey, isCookieKey } from '@/lib/browser/sign-ins/model';
import { answerSignInKey, answerSignIns, followSignIns } from '@/lib/browser/sign-ins/serve';
import { signInStore } from '@/lib/browser/sign-ins/store';

const enabled = process.env.RI_BROWSER_ELECTRON === '1' && detectBrowsers().length > 0;
const site = vi.hoisted(() => ({ port: 0 }));
// Sites need names of their own, since Ri shares nothing from an address on this computer.
vi.mock('node:child_process', async original => {
  const real = await original<typeof import('node:child_process')>();
  return { ...real, spawn: (command: string, args: string[], options: object) => real.spawn(command, args.some(arg => arg.startsWith('--user-data-dir')) ? [...args, `--host-resolver-rules=MAP *.example 127.0.0.1:${site.port}`] : args, options) };
});

/** Signs in and out like a real site does, and names itself after who it thinks is there. */
const PAGE = (cookie: string) => `<!doctype html><meta charset="utf-8"><title>Loading</title><script>
const open = () => new Promise(resolve => { const asking = indexedDB.open('firebaseLocalStorageDb', 1); asking.onupgradeneeded = () => asking.result.createObjectStore('firebaseLocalStorage', { keyPath: 'fbase_key' }); asking.onsuccess = () => resolve(asking.result); });
const done = request => new Promise(resolve => { request.onsuccess = () => resolve(request.result); });
const store = async mode => (await open()).transaction('firebaseLocalStorage', mode).objectStore('firebaseLocalStorage');
const KEY = 'firebase:authUser:key:[DEFAULT]';
async function show() {
  const kept = await done((await store('readonly')).get(KEY));
  document.title = ['cookie ${cookie}', 'item ' + (localStorage.getItem('auth_token') ?? 'none'), 'firebase ' + (kept?.value.uid ?? 'none')].join(', ');
}
(async () => {
  const who = new URL(location).searchParams.get('in');
  if (who) { localStorage.setItem('auth_token', who); localStorage.setItem('theme', 'dark'); await done((await store('readwrite')).put({ fbase_key: KEY, value: { uid: who } })); }
  if (location.pathname === '/out') { localStorage.clear(); await done((await store('readwrite')).delete(KEY)); }
  await show();
})();
</script>`;
const nobody = 'cookie none, item none, firebase none';
const as = (who: string) => `cookie ${who}, item ${who}, firebase ${who}`;

describe.skipIf(!enabled)('one set of sign-ins', () => {
  let root: string;
  let homeOrigin: string;
  let app: ChildProcess;
  const visits: string[] = [];
  let mayCall = true;
  /** Ri runs on this computer. Otherwise the two are apart, and something carries it all between them. */
  let isHere = true;
  /** All that carrier got to see. */
  let passed = '';
  const servers: http.Server[] = [];
  const serve = async (handler: http.RequestListener) => {
    const server = http.createServer(handler).listen(0, '127.0.0.1');
    servers.push(server);
    await new Promise(resolve => server.once('listening', resolve));
    return (server.address() as AddressInfo).port;
  };

  beforeAll(async () => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ri-sign-ins-e2e-')));
    process.env.RI_ROOT = path.join(root, 'home');
    site.port = await serve((request, response) => {
      const url = new URL(request.url!, `http://${request.headers.host}`);
      if (url.pathname === '/favicon.ico') return void response.writeHead(404).end();
      visits.push(`${url.hostname}${url.pathname}`);
      const who = url.searchParams.get('in');
      const cookies = Object.fromEntries((request.headers.cookie ?? '').split('; ').map(pair => pair.split('=')));
      if (who) response.setHeader('set-cookie', [`sid=${who}; Path=/; HttpOnly; SameSite=Lax`, `remember=${who}; Path=/; HttpOnly; Max-Age=8640000; Domain=${url.hostname.split('.').slice(-2).join('.')}`]);
      if (url.pathname === '/out') response.setHeader('set-cookie', ['sid=; Path=/; Max-Age=0', `remember=; Path=/; Max-Age=0; Domain=${url.hostname.split('.').slice(-2).join('.')}`]);
      // A stranger gets a session too, under the same name, as they do nearly everywhere.
      if (!who && !cookies.sid && url.pathname !== '/out') response.setHeader('set-cookie', ['sid=guest; Path=/; HttpOnly; SameSite=Lax']);
      const now = who ?? (url.pathname === '/out' ? undefined : cookies.sid && cookies.sid === cookies.remember ? cookies.sid : undefined);
      response.setHeader('content-type', 'text/html').end(PAGE(now ?? 'none'));
    });
    const home = await serve((incoming, outgoing) => {
      const gone = new AbortController();
      outgoing.on('close', () => gone.abort());
      // What the proxy adds for the person's own key.
      const headers = new Headers({ ...incoming.headers as Record<string, string>, [API_KEY_ID_HEADER]: 'key', [API_KEY_SCOPE_HEADER]: 'viewer', [CALLER_LOCATION_HEADER]: isHere ? 'home' : 'elsewhere' });
      void (async () => {
        const body = incoming.method === 'POST' ? Buffer.concat(await incoming.toArray() as Buffer[]) : null;
        const request = new Request(`http://home.example${incoming.url}`, { method: incoming.method, headers, signal: gone.signal, ...(body ? { body } : {}) });
        const carry = (what: string | Uint8Array) => { if (!isHere) passed += typeof what === 'string' ? what : Buffer.from(what).toString(); };
        carry(`${incoming.url} ${JSON.stringify(incoming.headers)} ${body ?? ''}\n`);
        if (process.env.RI_BROWSER_ELECTRON_LOG) fs.appendFileSync(process.env.RI_BROWSER_ELECTRON_LOG, `${new Date().toISOString().slice(17, 23)} ${incoming.method}\n`);
        const response = !mayCall || headers.get('authorization') !== 'Bearer the-key' ? new Response('no', { status: 503 }) : incoming.method === 'POST' ? await answerSignIns(request) : incoming.url!.endsWith('/key') ? answerSignInKey(request) : followSignIns(request);
        outgoing.writeHead(response.status, Object.fromEntries(response.headers));
        outgoing.flushHeaders();
        if (response.body) for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) { carry(chunk); outgoing.write(chunk); }
        outgoing.end();
      })().catch(() => outgoing.destroy());
    });
    homeOrigin = `http://127.0.0.1:${home}`;
    await build({ stdin: { contents: "export { folderOf, partitionOf } from './browser-pane';\nexport { createBrowserPanes } from './browser-panes';", resolveDir: path.resolve('desktop'), loader: 'ts' }, outfile: path.join(root, 'app.cjs'), bundle: true, platform: 'node', format: 'cjs', external: ['electron'], tsconfig: 'tsconfig.json' });
    fs.writeFileSync(path.join(root, 'main.cjs'), DRIVER);
    await openApp();
  }, 60_000);

  afterAll(async () => {
    app?.kill('SIGKILL');
    await closeBrowser().catch(() => {});
    for (const server of servers) { server.closeAllConnections(); server.close(); }
    if (root) fs.rmSync(root, { recursive: true, force: true });
  });

  /** With `link`, another app opened that one, and Ri with it. */
  async function openApp(link = '') {
    const env: NodeJS.ProcessEnv = { ...process.env, LINK: link, HERE: isHere ? '1' : '', ROOT: root, HOME_ORIGIN: homeOrigin, SITE_PORT: String(site.port) };
    delete env.ELECTRON_RUN_AS_NODE;
    app = spawn(createRequire(import.meta.url)('electron') as string, [path.join(root, 'main.cjs')], { env, stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
    for (const output of [app.stdout!, app.stderr!]) output.on('data', data => { if (process.env.RI_BROWSER_ELECTRON_LOG) fs.appendFileSync(process.env.RI_BROWSER_ELECTRON_LOG, data); });
    await new Promise(resolve => app.once('message', resolve));
  }
  let asked = 0;
  const tell = (command: string, value?: string) => new Promise<unknown>(resolve => {
    const id = ++asked;
    const heard = (message: { id: number; value: unknown }) => { if (message.id === id) { app.off('message', heard as never); resolve(message.value); } };
    app.on('message', heard as never);
    app.send({ id, command, value });
  });
  async function quitApp() { const gone = new Promise(resolve => app.once('exit', resolve)); void tell('quit'); await gone; }

  const homeBrowser = (): Promise<BrowserSession> => getSession({ headless: true });
  const atHome = async (address: string) => { const page = await frontPage(await homeBrowser()); await page.goto(`http://${address}`); await vi.waitFor(async () => expect(await page.title()).toMatch(/^cookie/)); return page.title(); };
  const inApp = async (address: string) => { await tell('go', `http://${address}`); return vi.waitFor(async () => { const { title, url } = await tell('front') as { title: string; url: string }; expect(title).toMatch(/^cookie/); expect(url).toContain(address); return title; }, { timeout: 15_000 }); };
  const sooner = (read: () => Promise<string>, expected: string) => vi.waitFor(async () => expect(await read()).toBe(expected), { timeout: 35_000, interval: 700 });

  it('is signed in here wherever the Home was already signed in', async () => {
    expect(await atHome('app.northwind.example/?in=Robin')).toBe(as('Robin'));
    await settleSignIns('agent');
    await sooner(() => inApp('app.northwind.example/'), as('Robin'));
  }, 60_000);

  it('takes a sign-in made here to the Home, without the site seeing a visit from Ri', async () => {
    expect(await inApp('www.contoso.example/?in=Sam')).toBe(as('Sam'));
    // Nobody is in both places in the same second. A first visit in each at once is a draw, and the first the Home hears of stands.
    await vi.waitFor(() => expect([...signInStore('agent').entries].some(([key, { value }]) => isCookieKey(key) && hostOfKey(key).endsWith('contoso.example') && value?.includes('Sam'))).toBe(true), { timeout: 15_000 });
    await sooner(() => atHome('www.contoso.example/'), as('Sam'));
    const { length } = visits;
    // Long enough for both sides to look again.
    await new Promise(resolve => setTimeout(resolve, 7_000));
    expect(visits.length).toBe(length);
    expect((await listTabs(await homeBrowser())).map(({ url }) => url)).toEqual(['http://www.contoso.example/']);
    expect(listBrowserHistory('agent', 'contoso').map(({ url }) => url)).toContain('http://www.contoso.example/?in=Sam');
  }, 60_000);

  it('signs out in both places at once', async () => {
    expect(await inApp('app.northwind.example/out')).toBe(nobody);
    await sooner(() => atHome('app.northwind.example/'), nobody);
  }, 60_000);

  it('keeps every detail a site can put on a cookie', async () => {
    const session = await homeBrowser();
    const cdp = await session.agent.browser.newBrowserCDPSession();
    const strict = { path: '/', secure: true, httpOnly: true, expires: Math.floor(Date.now() / 1000) + 86_400 };
    await cdp.send('Storage.setCookies', { cookies: [
      { ...strict, name: '__Host-session', value: 'host', domain: 'secure.example', sameSite: 'Strict' },
      { ...strict, name: 'inside', value: 'one', domain: 'widget.example', sameSite: 'None', partitionKey: { topLevelSite: 'https://one.example', hasCrossSiteAncestor: true } },
      { ...strict, name: 'inside', value: 'two', domain: 'widget.example', sameSite: 'None', partitionKey: { topLevelSite: 'https://two.example', hasCrossSiteAncestor: true } },
      { ...strict, name: 'cf_clearance', value: 'only here', domain: '.secure.example' },
      { ...strict, name: 'ri_session', value: 'never', domain: 'home.example' },
    ] });
    const about = (cookies: Array<Record<string, unknown>>) => cookies.filter(({ domain }) => /secure|widget|home/.test(String(domain))).map(({ name, value, domain, httpOnly, secure, sameSite, partitionKey }) => [name, value, domain, httpOnly, secure, sameSite, (partitionKey as { topLevelSite?: string } | undefined)?.topLevelSite].join()).sort();
    const here = about((await cdp.send('Storage.getCookies')).cookies as never);
    const shared = here.filter(one => !/cf_clearance|ri_session/.test(one));
    expect(shared).toHaveLength(3);
    await vi.waitFor(async () => expect(about(await tell('cookies') as never)).toEqual(shared), { timeout: 15_000, interval: 500 });
  }, 30_000);

  it('tells the Home about a sign-out just before it quits, on a page that isn\'t in front', async () => {
    expect(await inApp('app.tailspin.example/?in=Lee')).toBe(as('Lee'));
    const kept = () => [...signInStore('agent').entries].filter(([key, { value }]) => !isCookieKey(key) && hostOfKey(key) === 'app.tailspin.example' && value !== null).length;
    await vi.waitFor(() => expect(kept()).toBeGreaterThan(0), { timeout: 15_000 });
    await tell('tab', 'http://www.contoso.example/');
    // Longer than it takes to settle, so nothing is still on its way.
    await new Promise(resolve => setTimeout(resolve, 3_000));
    expect(kept()).toBeGreaterThan(0);
    await tell('sign-out', 'app.tailspin.example');
    await quitApp();
    expect(kept()).toBe(0);
    await openApp();
  }, 60_000);

  it('leaves nothing for a cleared history to come back from', async () => {
    const been = () => listBrowserHistory('agent', '', 500).filter(({ url }) => url.includes('wingtip.example')).length;
    await inApp('www.wingtip.example/');
    // Right after, so the Home may not have been told about that page yet.
    await tell('clear');
    await clearBrowserHistory('agent');
    await new Promise(resolve => setTimeout(resolve, 4_000));
    expect(been()).toBe(0);
    await inApp('www.wingtip.example/next');
    await vi.waitFor(() => expect(been()).toBe(1), { timeout: 15_000 });
  }, 40_000);

  it('stays signed in after both have closed, and hears what happened meanwhile', async () => {
    await quitApp();
    expect(await atHome('app.fabrikam.example/?in=Alex')).toBe(as('Alex'));
    expect(await atHome('www.contoso.example/')).toBe(as('Sam'));
    await settleSignIns('agent');
    await closeBrowser();
    await openApp();
    // Its cookie for this one ended with the app, and still the first page it opens is signed in.
    await quitApp();
    visits.length = 0;
    await openApp('http://www.contoso.example/from-mail');
    await vi.waitFor(async () => expect(await tell('front')).toEqual({ title: as('Sam'), url: 'http://www.contoso.example/from-mail' }), { timeout: 15_000 });
    expect(visits.filter(visit => visit.startsWith('www.contoso.example'))).toEqual(['www.contoso.example/from-mail']);
    await sooner(() => inApp('app.fabrikam.example/'), as('Alex'));
    expect(await atHome('app.fabrikam.example/')).toBe(as('Alex'));
    // Only what the app has seen there since it opened can be known to have left. That takes it a moment.
    await new Promise(resolve => setTimeout(resolve, 2_500));
  }, 60_000);

  it('carries on after the Home was away', async () => {
    mayCall = false;
    servers[1].closeAllConnections();
    expect(await inApp('www.contoso.example/out')).toBe(nobody);
    await new Promise(resolve => setTimeout(resolve, 2_500));
    expect(await atHome('www.contoso.example/')).toBe(as('Sam'));
    mayCall = true;
    // The app connecting again doesn't forget what happened.
    await tell('again');
    await sooner(() => atHome('www.contoso.example/'), nobody);
    expect(await inApp('www.contoso.example/')).toBe(nobody);
  }, 60_000);

  it('keeps sign-ins to itself with a Home on another computer, until they say so', async () => {
    await quitApp();
    // Another computer, which was never here.
    fs.rmSync(path.join(root, 'browser'), { recursive: true });
    fs.rmSync(path.join(root, 'user-data'), { recursive: true });
    isHere = false;
    expect(await atHome('app.northwind.example/?in=Robin')).toBe(as('Robin'));
    await settleSignIns('agent');
    const before = signInStore('agent').rev;
    await openApp();
    await vi.waitFor(async () => expect(await tell('sharing')).toMatchObject({ state: 'ask' }));
    expect(await inApp('app.northwind.example/away')).toBe(nobody);
    expect(await inApp('www.lucerne.example/?in=Kim')).toBe(as('Kim'));
    await vi.waitFor(() => expect(listBrowserHistory('agent', 'lucerne').length).toBe(1), { timeout: 15_000 });
    expect([...signInStore('agent').entries.keys()].filter(key => hostOfKey(key).endsWith('lucerne.example'))).toEqual([]);
    expect(signInStore('agent').rev).toBe(before);
  }, 60_000);

  it('is one set of sign-ins on two computers once they do, and nothing in between can read them', async () => {
    passed = '';
    expect(await tell('share', 'yes')).toMatchObject({ state: 'on' });
    // What each had, and where only one was signed in, that one.
    await sooner(() => atHome('www.lucerne.example/'), as('Kim'));
    await sooner(() => inApp('app.northwind.example/'), as('Robin'));
    // Then whatever they do next, either way.
    expect(await inApp('www.wingtip.example/?in=Alex')).toBe(as('Alex'));
    await sooner(() => atHome('www.wingtip.example/'), as('Alex'));
    expect(await atHome('app.fabrikam.example/?in=Sam')).toBe(as('Sam'));
    await sooner(() => inApp('app.fabrikam.example/'), as('Sam'));
    expect(await inApp('app.northwind.example/out')).toBe(nobody);
    await sooner(() => atHome('app.northwind.example/'), nobody);
    expect(passed).toContain('"locked"');
    // Long enough that none of them turns up in random letters.
    expect(passed).not.toMatch(/Robin|remember|lucerne|northwind|wingtip|fabrikam/);
  }, 120_000);

  it('goes on sharing after Ri was closed, without asking again', async () => {
    await quitApp();
    expect(await atHome('www.wingtip.example/out')).toBe(nobody);
    await settleSignIns('agent');
    await openApp();
    expect(await tell('sharing')).toMatchObject({ state: 'on' });
    await sooner(() => inApp('www.wingtip.example/'), nobody);
    expect(await inApp('www.lucerne.example/')).toBe(as('Kim'));
  }, 60_000);

  it('leaves both as they are when it\'s turned off, and joins them again when it\'s back on', async () => {
    expect(await tell('share')).toMatchObject({ state: 'off' });
    expect(await inApp('www.lucerne.example/out')).toBe(nobody);
    expect(await inApp('www.tailspin.example/?in=Lee')).toBe(as('Lee'));
    await new Promise(resolve => setTimeout(resolve, 4_000));
    expect(await atHome('www.lucerne.example/')).toBe(as('Kim'));
    expect(await atHome('www.tailspin.example/')).toBe(nobody);
    expect(await tell('share', 'yes')).toMatchObject({ state: 'on' });
    await sooner(() => atHome('www.tailspin.example/'), as('Lee'));
    await sooner(() => inApp('www.lucerne.example/'), as('Kim'));
  }, 90_000);

  it('forgets everything it had from a Home that removed this computer, and changes nothing there', async () => {
    const before = signInStore('agent').rev;
    expect((await tell('cookies') as unknown[]).length).toBeGreaterThan(0);
    // Part of it wouldn't go, so it's still known what there is to clear the next time.
    await tell('removed', 'fails');
    expect(fs.readdirSync(path.join(root, 'browser')).length).toBeGreaterThan(0);
    await tell('removed');
    expect(await tell('cookies')).toEqual([]);
    expect(fs.readdirSync(path.join(root, 'browser'))).toEqual([]);
    await quitApp();
    await settleSignIns('agent');
    expect(signInStore('agent').rev).toBe(before);
    expect(await atHome('www.tailspin.example/')).toBe(as('Lee'));
    // Connected again, it asks as it did the first time.
    await openApp();
    await vi.waitFor(async () => expect(await tell('sharing')).toMatchObject({ state: 'ask' }));
    expect(await inApp('www.tailspin.example/')).toBe(nobody);
  }, 60_000);
});

const DRIVER = `
const { app, BrowserWindow, session, webContents, WebContentsView } = require('electron');
const path = require('node:path');
const { ROOT, HOME_ORIGIN, SITE_PORT } = process.env;
app.setPath('userData', path.join(ROOT, 'user-data'));
app.commandLine.appendSwitch('host-resolver-rules', 'MAP *.example 127.0.0.1:' + SITE_PORT);
process.on('uncaughtException', error => { console.error('Uncaught', error); app.exit(1); });
process.on('disconnect', () => app.exit(0));
const { createBrowserPanes, folderOf, partitionOf } = require('./app.cjs');
app.whenReady().then(async () => {
  const window = new BrowserWindow({ width: 1000, height: 700, show: false });
  window.showInactive();
  let state;
  const panes = createBrowserPanes({ window: () => window, directory: path.join(ROOT, 'browser'), downloads: () => ROOT, find() {}, moved() {}, returned() {}, tell: event => { if (event.type === 'state') state = event.state; } });
  const ses = window.webContents.session;
  const start = () => panes.connect({ id: 'home', origin: HOME_ORIGIN, here: !!process.env.HERE, request: (endpoint, init) => ses.fetch(HOME_ORIGIN + endpoint, { ...init, headers: { ...init.headers, authorization: 'Bearer the-key' } }) });
  start();
  if (process.env.LINK) panes.openLink(process.env.LINK);
  await panes.handle({ type: 'place', view: 'v', rect: { x: 0, y: 80, width: 600, height: 500 }, covered: false, engaged: false });
  let probe;
  const cookies = async () => {
    if (!probe) { probe = new WebContentsView({ webPreferences: { partition: partitionOf(folderOf('home')) } }); await probe.webContents.loadURL('about:blank'); probe.webContents.debugger.attach('1.3'); }
    return (await probe.webContents.debugger.sendCommand('Network.getAllCookies')).cookies;
  };
  process.on('message', async ({ id, command, value }) => {
    const say = value => process.send({ id, value });
    if (command === 'go') say(await panes.handle({ type: 'run', command: { kind: 'go', address: value } }));
    if (command === 'tab') say(await panes.handle({ type: 'run', command: { kind: 'new-tab', address: value } }));
    if (command === 'sign-out') say(await webContents.getAllWebContents().find(contents => contents.getURL().includes(value)).executeJavaScript('localStorage.clear(); store("readwrite").then(kept => done(kept.delete(KEY))).then(() => true)'));
    if (command === 'clear') say(await panes.handle({ type: 'run', command: { kind: 'clear-history' } }));
    if (command === 'front') { const tab = state?.tabs.find(tab => tab.id === state.activeTabId); say({ title: !tab || state.loading ? '' : tab.title, url: tab?.url ?? '' }); }
    if (command === 'cookies') say(await cookies());
    if (command === 'again') say(start());
    if (command === 'sharing') say(await panes.handle({ type: 'sharing' }));
    if (command === 'share') say(await panes.handle({ type: 'share', on: value === 'yes' }));
    if (command === 'removed') {
      const theirs = session.fromPartition(partitionOf(folderOf('home')));
      if (value) theirs.clearStorageData = async () => { throw new Error('busy'); }; else delete theirs.clearStorageData;
      say(await panes.removed('home'));
    }
    if (command === 'quit') { await panes.closeSignIns(); panes.close(); app.exit(0); }
  });
  process.send('ready');
});
`;
