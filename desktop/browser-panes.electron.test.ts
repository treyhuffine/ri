/**
 * The person's profiles in the desktop app, in a real Electron window against a
 * site and a Home served here. Off by default: RI_BROWSER_ELECTRON=1. It opens
 * no personal profile and changes nothing outside its own temporary folder.
 */
import { execFile, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { build } from 'esbuild';
import { expect, it } from 'vitest';
import { lock, makeChromium, makeFirefox } from '@/lib/browser/import/fixtures';
import { cookieKey, cookieValue, type JarCookie } from '@/lib/browser/sign-ins/model';
import type { SignInRequest } from '@/lib/browser/sign-ins/replica';

const enabled = process.env.RI_BROWSER_ELECTRON === '1';
/** One whose Home knows an older sign-in, and takes its time to say so. */
const KNOWN = 'p-01a2f000-0000-7000-8000-000000000003';

it.skipIf(!enabled)('keeps each profile to itself, forgets Incognito, and clears one that was deleted', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ri-browser-panes-'));
  const deleted = new Set<string>();
  const sid: JarCookie = { name: 'sid', value: 'Robin', domain: '.northwind.example', path: '/', expires: Math.floor(Date.now() / 1000) + 86_400, httpOnly: true, secure: true, sameSite: null, partition: null };
  const told: SignInRequest['changes'] = [];
  const following = new Map<string, http.ServerResponse>();
  const site = http.createServer((request, response) => {
    const url = new URL(request.url!, 'http://site.test');
    if (url.pathname === '/favicon.ico') return void response.writeHead(404).end();
    const who = url.searchParams.get('in') ?? /who=(\w+)/.exec(request.headers.cookie ?? '')?.[1] ?? 'nobody';
    response.setHeader('content-type', 'text/html').setHeader('set-cookie', `who=${who}; Path=/; Max-Age=86400`).end(`<title>For ${who}</title>`);
  }).listen(0, '127.0.0.1');
  const home = http.createServer((request, response) => {
    const url = new URL(request.url!, 'http://home.test');
    const profile = url.searchParams.get('profile') ?? 'their own';
    // The test's own way to delete one, as the person would on another device.
    if (url.pathname === '/delete') { deleted.add(profile); following.get(profile)?.end(); return void response.end(); }
    if (url.pathname === '/again') { deleted.delete(profile); return void response.end(); }
    if (deleted.has(profile)) return void response.writeHead(410).end('{}');
    if (url.pathname === '/told') return void response.end(JSON.stringify(told));
    if (request.method === 'POST' && profile === KNOWN) {
      let body = '';
      return void request.on('data', chunk => { body += chunk; }).on('end', () => {
        const { from, changes } = JSON.parse(body) as SignInRequest;
        told.push(...changes);
        setTimeout(() => response.setHeader('content-type', 'application/json').end(JSON.stringify({ store: 'known', rev: 1, more: false, changes: from === 0 ? [{ key: cookieKey(sid), value: cookieValue(sid) }] : [] })), from === 0 ? 800 : 0);
      });
    }
    if (request.method === 'POST') return void response.setHeader('content-type', 'application/json').end(JSON.stringify({ store: 'store', rev: 0, from: 0, changes: [] }));
    following.set(profile, response);
    response.writeHead(200, { 'content-type': 'text/event-stream' }).write('data: {"store":"store","rev":0}\n\n');
  }).listen(0, '127.0.0.1');
  await Promise.all([site, home].map(server => server.listening || new Promise(resolve => server.once('listening', resolve))));
  const at = (server: http.Server) => `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    await build({ entryPoints: [path.resolve('desktop/browser-panes.ts')], outfile: path.join(root, 'panes.cjs'), bundle: true, platform: 'node', format: 'cjs', external: ['electron'], tsconfig: 'tsconfig.json' });
    fs.writeFileSync(path.join(root, 'main.cjs'), DRIVER);
    const locked = (domain: string, name: string) => ({ domain, name, value: '', locked: lock('Pat', { secret: 'peanuts', rounds: 1, host: domain }) });
    makeChromium(path.join(root, 'computer', '.config', 'google-chrome', 'Default', 'Cookies'), [
      { ...locked('127.0.0.1', 'who'), secure: false }, locked('shop.example', '__Host-seat'), locked('.northwind.example', 'sid'),
    ]).close();
    // Reading what it hasn't written down yet waits, as it does for someone who hasn't answered macOS.
    const firefox = path.join(root, 'computer', 'Library', 'Application Support', 'Firefox', 'Profiles', 'a.default', 'cookies.sqlite');
    makeFirefox(firefox, [{ domain: '.northwind.example', name: 'sid', value: 'Kim' }]);
    execFileSync('mkfifo', [`${firefox}-wal`]);
    const env: NodeJS.ProcessEnv = { ...process.env, ROOT: root, SITE: at(site), HOME_ORIGIN: at(home), FIREFOX: firefox };
    delete env.ELECTRON_RUN_AS_NODE;
    const { stdout } = await promisify(execFile)(createRequire(import.meta.url)('electron') as string, [path.join(root, 'main.cjs')], { env, timeout: 80_000 });
    expect(stdout.split('\n').filter(line => line.startsWith('CHECK '))).toMatchInlineSnapshot(`
      [
        "CHECK is signed in with their own",
        "CHECK starts another profile signed out",
        "CHECK signs in there as someone else",
        "CHECK leaves their own as it was",
        "CHECK only shows the one they picked",
        "CHECK starts Incognito signed out",
        "CHECK keeps a sign-in while Incognito is open",
        "CHECK has an empty tab after the last one",
        "CHECK and forgot everything",
        "CHECK refuses a profile that isn't one",
        "CHECK writes down where they were in Work, and nothing about Incognito",
        "CHECK comes back to the page in Work, still signed in",
        "CHECK comes back to nothing in Incognito",
        "CHECK clears a profile deleted somewhere else",
        "CHECK keeps the next one",
        "CHECK clears one that was deleted while Ri was closed",
        "CHECK with its sign-ins",
        "CHECK finds the other browser here",
        "CHECK brings in what it has, each for its own site",
        "CHECK and is signed in",
        "CHECK says why when it can't",
        "CHECK waits for an answer",
        "CHECK stops when they cancel",
        "CHECK waits to be in step with Ri first, so the older one doesn't win",
        "CHECK still has their own",
        "CHECK starts over with another Home",
      ]
    `);
  } finally {
    for (const server of [site, home]) { server.closeAllConnections(); server.close(); }
    fs.rmSync(root, { recursive: true, force: true });
  }
}, 90_000);

const DRIVER = `
const { app, BrowserWindow } = require('electron');
const { execFileSync } = require('node:child_process'), fs = require('node:fs'), path = require('node:path');
const { ROOT, SITE, HOME_ORIGIN, FIREFOX } = process.env;
app.setPath('userData', path.join(ROOT, 'user-data'));
setTimeout(() => { console.error('Stuck', JSON.stringify([...states])); app.exit(1); }, 60_000);
process.on('uncaughtException', error => { console.error('Uncaught', error); app.exit(1); });
process.on('unhandledRejection', error => { console.error('Unhandled', error); app.exit(1); });
const { createBrowserPanes } = require('./panes.cjs');
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const KNOWN = '${KNOWN}', WORK = 'p-01a2f000-0000-7000-8000-000000000001', CLIENT = 'p-01a2f000-0000-7000-8000-000000000002';
const states = new Map(), directory = path.join(ROOT, 'browser');
async function until(what, test, ms = 10_000) {
  for (const end = Date.now() + ms; Date.now() < end;) { if (await test()) return console.log('CHECK ' + what); await pause(25); }
  throw new Error('Never: ' + what + ' ' + JSON.stringify([...states]));
}
app.whenReady().then(async () => {
  const window = new BrowserWindow({ width: 1000, height: 700, show: false });
  window.showInactive();
  await window.loadURL('data:text/html,<title>Ri</title>');
  const computer = { platform: 'linux', home: path.join(ROOT, 'computer'), env: {} };
  const make = () => createBrowserPanes({ window: () => window, directory, downloads: () => ROOT, find() {}, moved() {}, returned() {}, importing: { computer }, tell: (event, profile) => { if (event.type === 'state') states.set(profile, event.state); } });
  const connect = id => panes.connect({ id, origin: HOME_ORIGIN, here: true, request: (endpoint, init) => fetch(HOME_ORIGIN + endpoint, init) });
  let panes = make();
  connect('home');
  const run = (command, profile = null) => panes.handle({ type: 'run', command }, profile);
  let shown;
  // What the page of Ri's does when they pick one.
  const look = async (profile = null) => {
    if (shown !== undefined && shown !== profile) await panes.handle({ type: 'place', view: 'v', rect: null, covered: false, engaged: false }, shown);
    shown = profile;
    states.set(profile, await panes.handle({ type: 'open' }, profile));
    await panes.handle({ type: 'place', view: 'v', rect: { x: 0, y: 80, width: 600, height: 500 }, covered: false, engaged: false }, profile);
  };
  const front = (profile = null) => { const state = states.get(profile); return state?.tabs.find(tab => tab.id === state.activeTabId); };
  const who = (profile = null) => front(profile).title.replace('For ', '');
  const visit = async (query, profile = null) => { await run({ kind: 'go', address: SITE + '/' + query }, profile); while (states.get(profile).loading || !front(profile).title || !front(profile).url.endsWith('/' + query)) await pause(25); return who(profile); };
  const kept = () => fs.readdirSync(directory).filter(file => /-(p-|incognito)/.test(file));

  await look();
  await visit('?in=Robin');
  await until('is signed in with their own', async () => await visit('') === 'Robin');
  await look(WORK);
  await until('starts another profile signed out', async () => await visit('', WORK) === 'nobody');
  await visit('?in=Sam', WORK);
  await until('signs in there as someone else', async () => await visit('', WORK) === 'Sam');
  await until('leaves their own as it was', async () => await visit('') === 'Robin');
  await until('only shows the one they picked', () => window.contentView.children.filter(view => view.getVisible()).length === 1);

  await look('incognito');
  await until('starts Incognito signed out', async () => await visit('', 'incognito') === 'nobody');
  await visit('?in=Kim', 'incognito');
  await run({ kind: 'new-tab', address: SITE + '/second' }, 'incognito');
  await until('keeps a sign-in while Incognito is open', () => states.get('incognito').tabs.length === 2 && who('incognito') === 'Kim');
  for (const { id } of states.get('incognito').tabs) await run({ kind: 'close-tab', tabId: id }, 'incognito');
  await until('has an empty tab after the last one', () => states.get('incognito').tabs.length === 1 && !front('incognito').url);
  await until('and forgot everything', async () => await visit('', 'incognito') === 'nobody');
  await visit('?in=Kim', 'incognito');
  await until('refuses a profile that isn\\'t one', () => panes.handle({ type: 'open' }, '../../elsewhere').then(() => false, () => true));

  await panes.closeSignIns(); panes.close(); states.clear(); shown = undefined;
  await until('writes down where they were in Work, and nothing about Incognito', () => kept().length === 2 && kept().every(file => file.includes(WORK)));
  panes = make();
  connect('home');
  await look(WORK);
  await until('comes back to the page in Work, still signed in', () => front(WORK).url === SITE + '/' && who(WORK) === 'Sam');
  await look('incognito');
  await until('comes back to nothing in Incognito', () => states.get('incognito').tabs.length === 1 && !front('incognito').url);

  await look(WORK);
  await fetch(HOME_ORIGIN + '/delete?profile=' + WORK);
  await until('clears a profile deleted somewhere else', () => kept().length === 0);
  await look(CLIENT);
  await visit('?in=Lee', CLIENT);
  await look();
  await panes.closeSignIns(); panes.close(); states.clear(); shown = undefined;
  await until('keeps the next one', () => kept().length === 2);
  await fetch(HOME_ORIGIN + '/delete?profile=' + CLIENT);
  panes = make();
  connect('home');
  await until('clears one that was deleted while Ri was closed', () => kept().length === 0);
  // The same one again, which is how to tell that nothing was left.
  await fetch(HOME_ORIGIN + '/again?profile=' + CLIENT);
  await look(CLIENT);
  await until('with its sign-ins', async () => await visit('', CLIENT) === 'nobody');

  const [chrome, ...rest] = await panes.handle({ type: 'import-sources' });
  await until('finds the other browser here', () => chrome.browser === 'Chrome' && !chrome.locked && !rest.length);
  const bringIn = (more, profile) => panes.handle({ type: 'import', source: chrome.id, ...more }, profile);
  await until('brings in what it has, each for its own site', async () => (await bringIn({}, CLIENT)).imported === 3);
  await until('and is signed in', async () => await visit('', CLIENT) === 'Pat');
  await until('says why when it can\\'t', async () => (await bringIn({ site: 'elsewhere.example' }, CLIENT)).error === 'You aren\\'t signed in to elsewhere.example in Chrome.' && (await bringIn({}, 'incognito')).error.startsWith('Incognito starts signed out'));

  // On a Mac it can wait for them to answer. Nothing comes in once they've changed their mind.
  computer.platform = 'darwin';
  const waits = () => execFileSync('ps', ['-Ao', 'command']).toString().includes('cat ' + FIREFOX + '-wal');
  const going = bringIn({ source: 'firefox' }, CLIENT);
  await until('waits for an answer', waits);
  await panes.handle({ type: 'import-stop' }, CLIENT);
  await until('stops when they cancel', async () => (await going).error === 'This import was stopped.' && !waits());
  computer.platform = 'linux';

  await bringIn({ site: 'northwind.example' }, KNOWN);
  await until('waits to be in step with Ri first, so the older one doesn\\'t win', async () => {
    const said = await (await fetch(HOME_ORIGIN + '/told')).json();
    return said.length === 1 && JSON.parse(said[0].value)[0] === 'Pat' && said[0].age !== null && !said[0].fresh;
  });

  await look();
  await until('still has their own', async () => await visit('') === 'Robin');
  connect('another-home');
  await until('starts over with another Home', async () => { await look(); return !front().url && await visit('') === 'nobody'; });
  app.exit(0);
}).catch(error => { console.error('Failed', error); app.exit(1); });
`;
