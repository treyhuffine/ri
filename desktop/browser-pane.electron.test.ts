/**
 * The person's own browser, in a real Electron window against a site served
 * here. Off by default: RI_BROWSER_ELECTRON=1. It opens no personal profile
 * and changes nothing outside its own temporary folder.
 */
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { build } from 'esbuild';
import { expect, it } from 'vitest';

const enabled = process.env.RI_BROWSER_ELECTRON === '1';

const PAGES: Record<string, string> = {
  '/': '<title>Front</title><a id="next" href="/next" style="position:absolute;inset:0 0 50% 0">Next</a><a id="new" target="_blank" href="/child" style="position:absolute;inset:50% 0 0 0">New</a>',
  '/next': '<title>Next page</title><input id="field" autofocus>',
  '/orders': '<title>Orders</title><body style="margin:0"><button id="add" style="position:absolute;left:20px;top:30px;width:120px;height:40px">New order</button>',
  '/child': '<title>Child</title><script>document.title = "Child " + (window.opener ? "with" : "without") + " opener"</script>',
  '/signin': '<title>Sign in</title><button id="go" style="position:absolute;inset:0" onclick="window.open(\'/popup\', \'signin\', \'width=400,height=500\')">Sign in with popup</button><script>addEventListener("message", event => { document.title = "Signed in as " + event.data })</script>',
  '/popup': '<title>Popup</title><script>opener.postMessage("Sam", "*"); setTimeout(() => close(), 300)</script>',
  '/pushy': '<title>Pushy</title><script>window.open("/child"); document.title = "Pushy done"</script>',
  '/camera': '<title>Camera</title><button style="position:absolute;inset:0" onclick="navigator.mediaDevices.getUserMedia({video:true}).then(() => document.title = \'got it\', error => document.title = error.name)">Camera</button>',
  '/passkey': '<title>Passkey</title><button style="position:absolute;inset:0" onclick="navigator.credentials.get({publicKey:{challenge:new Uint8Array(32)}}).catch(error => document.title = error.name)">Sign in with a passkey</button>',
  '/writes': '<title>Writes</title><button style="position:absolute;inset:0 0 50% 0" onclick="const other = window.open(\'\'); other.document.write(\'<title>Receipt</title>Paid\'); other.document.close()">Write one</button><button style="position:absolute;inset:50% 0 0 0" onclick="window.open(window.URL.createObjectURL(new Blob([\'<title>Made here</title>\'], { type: \'text/html\' })))">Make one</button>',
  '/slowly': '<title>Slowly</title><a target="_blank" href="/waits" style="position:absolute;inset:0">Open</a>',
  '/empties': '<title>Empties</title><a target="_blank" href="/file" style="position:absolute;inset:0">Download</a>',
  '/reach': '<title>Reach</title><a id="to" style="position:absolute;inset:0">A file</a><script>to.href = decodeURIComponent(location.search.slice(1))</script>',
  '/draft': '<title>Draft</title><textarea id="note" style="position:absolute;inset:0;width:100%;height:100%" oninput="window.changed = true"></textarea><script>addEventListener("beforeunload", event => { if (window.changed) event.preventDefault() })</script>',
  '/older': '<textarea id="note" style="position:absolute;inset:0;width:100%;height:100%" oninput="window.changed = true"></textarea><script>onbeforeunload = () => window.changed ? "Leave?" : undefined</script>',
  '/framed': '<title>Framed</title><iframe style="position:absolute;inset:0;width:100%;height:100%;border:0"></iframe><script>document.querySelector("iframe").src = location.origin.replace("127.0.0.1", "localhost") + "/older"</script>',
  // Asked for while the page is still being read, as one that opens on its sign-in does.
  '/passkey-first': '<title>First</title><script>navigator.credentials.get({publicKey:{challenge:new Uint8Array(32),allowCredentials:[{type:"public-key",id:new Uint8Array(8),transports:["internal"]}]}}).catch(error => document.title = "First said " + error.name)</script>',
  '/passkey-framed': '<title>Around it</title><iframe allow="publickey-credentials-get" onload="document.title = \'Framed one read\'"></iframe><script>document.querySelector("iframe").src = location.origin.replace("127.0.0.1", "localhost") + "/passkey-first"</script>',
  '/env': '<title>env</title><script>document.title = [typeof require, typeof window.riDesktop, /Electron|Ri\\//.test(navigator.userAgent), navigator.webdriver].join()</script>',
};

it.skipIf(!enabled)('browses in real pages: tabs, sign-in popups, downloads, asks, failures and coming back after a restart', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ri-browser-pane-'));
  const server = http.createServer((request, response) => {
    const url = new URL(request.url!, 'http://site.test');
    if (url.pathname === '/allowed') return void response.writeHead(302, { location: 'ri://oauth/callback?code=c&state=s' }).end();
    if (url.pathname === '/file') { response.setHeader('content-disposition', 'attachment; filename="../../report.txt"'); return void response.end('the report'); }
    if (url.pathname === '/endless') { response.setHeader('content-disposition', 'attachment; filename="film.bin"'); return void response.write(Buffer.alloc(100_000)); }
    if (url.pathname === '/waits') return void setTimeout(() => response.setHeader('content-type', 'text/html').end('<title>Answered</title>'), 1_500);
    if (url.pathname === '/locked') {
      if (request.headers.authorization === `Basic ${Buffer.from('sam:secret').toString('base64')}`) return void response.setHeader('content-type', 'text/html').end('<title>Unlocked</title>');
      return void response.writeHead(401, { 'www-authenticate': 'Basic realm="Staff"' }).end();
    }
    const page = PAGES[url.pathname];
    if (!page) return void response.writeHead(404).end();
    response.setHeader('content-type', 'text/html');
    response.end(`<!doctype html>${page}`);
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  // An address where nothing answers.
  const spare = http.createServer().listen(0, '127.0.0.1');
  await new Promise(resolve => spare.once('listening', resolve));
  const closed = `http://127.0.0.1:${(spare.address() as { port: number }).port}/`;
  await new Promise(resolve => spare.close(resolve));
  try {
    await build({ entryPoints: ['desktop/page-preload.ts'], outfile: path.join(root, 'page-preload.cjs'), bundle: true, platform: 'node', format: 'cjs', external: ['electron'], tsconfig: 'tsconfig.json' });
    await build({ entryPoints: ['desktop/browser-pane.ts'], outfile: path.join(root, 'pane.cjs'), bundle: true, platform: 'node', format: 'cjs', external: ['electron'], tsconfig: 'tsconfig.json' });
    fs.writeFileSync(path.join(root, 'main.cjs'), driver(root, origin, closed));
    const env: NodeJS.ProcessEnv = { ...process.env, RI_ROOT: root };
    delete env.ELECTRON_RUN_AS_NODE;
    const run = promisify(execFile)(createRequire(import.meta.url)('electron') as string, [path.join(root, 'main.cjs')], { timeout: 80_000, env });
    if (process.env.RI_BROWSER_ELECTRON_LOG) for (const output of [run.child.stdout, run.child.stderr]) output?.pipe(fs.createWriteStream(process.env.RI_BROWSER_ELECTRON_LOG, { flags: 'a' }));
    const { stdout } = await run.catch(error => { throw new Error(`${error.stdout ?? ''}\n${error.stderr ?? error}`); });
    expect(stdout.split('\n').filter(line => line.startsWith('CHECK '))).toMatchInlineSnapshot(`
      [
        "CHECK opens on a new tab",
        "CHECK opens an address",
        "CHECK puts the page where Ri has room for it",
        "CHECK steps aside for something of Ri's",
        "CHECK goes away with the page of Ri's that had it",
        "CHECK and is back when the next one has room",
        "CHECK goes away when Ri can't load again",
        "CHECK follows a link",
        "CHECK goes back",
        "CHECK opens a link that wants a new tab in one",
        "CHECK closes a tab from the keyboard and returns to where it came from",
        "CHECK opens a link behind, as Chrome does with the same keys",
        "CHECK brings a closed tab back",
        "CHECK closes it again",
        "CHECK sends the keyboard to the address",
        "CHECK zooms the page and not Ri",
        "CHECK zooms back",
        "CHECK says what there is to point at on a page",
        "CHECK and what one of those is",
        "CHECK says where the pointer goes on a page, while asked to",
        "CHECK opens a sign-in page",
        "CHECK lets a sign-in popup answer the page that opened it",
        "CHECK stops a page opening windows by itself",
        "CHECK shows a page another one writes",
        "CHECK shows a page made in the page",
        "CHECK waits on a slow page, not on a new tab",
        "CHECK and then shows it",
        "CHECK leaves no empty tab behind a download",
        "CHECK opens a page with a camera button",
        "CHECK asks before a site gets the camera",
        "CHECK tells the site no",
        "CHECK says a site can't have a passkey, and tells the site",
        "CHECK says so to a page that asks as it opens",
        "CHECK forgets that on the next page",
        "CHECK says so for a sign-in inside a page",
        "CHECK gives a page nothing of its own",
        "CHECK asks for a name and password",
        "CHECK signs in with them",
        "CHECK asks again, and puts the box away with its page",
        "CHECK downloads a file",
        "CHECK keeps a site from choosing the folder",
        "CHECK marks it as from the web",
        "CHECK says why a page didn't open",
        "CHECK gives a page nothing of Ri's",
        "CHECK is on a page with history behind it",
        "CHECK tells the Home where they've been",
        "CHECK opens nothing but the web",
        "CHECK opens a link from another app in a tab of its own",
        "CHECK says a link arrived, once",
        "CHECK opens a page saved on this computer",
        "CHECK follows its link to the file beside it",
        "CHECK keeps it out of where they've been",
        "CHECK keeps a site away from files",
        "CHECK goes back to where they were",
        "CHECK brings Ri the answer when a site sends the person back to it",
        "CHECK and when a link does",
        "CHECK has nothing to ask about before they write anything",
        "CHECK knows which pages quitting would lose something on, in a frame too",
        "CHECK asks without closing one or losing what's in it",
        "CHECK takes them to the one that isn't saved",
        "CHECK forgets where they've been, and a new name for the page isn't a visit",
        "CHECK remembers where they go next",
        "CHECK knows which download quitting would stop",
        "CHECK stops it without leaving half a file",
        "CHECK starts empty for another Home",
        "CHECK comes back to the same tab, with its history",
        "CHECK stays in its place for the next Home",
      ]
    `);
  } finally {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    fs.rmSync(root, { recursive: true, force: true });
  }
}, 90_000);

const driver = (root: string, origin: string, closed: string) => `
const { app, BrowserWindow, webContents } = require('electron');
const fs = require('node:fs'), path = require('node:path');
app.setPath('userData', ${JSON.stringify(path.join(root, 'user-data'))});
// A page takes no input until it has drawn once, which never happens with the display asleep.
app.commandLine.appendSwitch('allow-pre-commit-input');
app.commandLine.appendSwitch('use-fake-device-for-media-stream');
const { createBrowserPane } = require('./pane.cjs');
const SITE = ${JSON.stringify(origin)}, CLOSED = ${JSON.stringify(closed)}, DOWNLOADS = ${JSON.stringify(path.join(root, 'downloads'))};
fs.mkdirSync(DOWNLOADS, { recursive: true });
// A page's own question box holds everything up, so this can't wait for one.
setTimeout(() => { console.error('Stuck', JSON.stringify(state)); app.exit(1); }, 45_000);
process.on('uncaughtException', error => { console.error('Uncaught', error); app.exit(1); });
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
let state, visits = [], back = [], addressed = 0, shown = 0, pointed = [];
async function until(what, test, ms = 8000) {
  for (const end = Date.now() + ms; Date.now() < end;) { if (await test()) return console.log('CHECK ' + what); await pause(25); }
  throw new Error('Never: ' + what + ' ' + JSON.stringify(state) + ' ' + webContents.getAllWebContents().map(contents => contents.getURL()));
}
const front = () => state.tabs.find(tab => tab.id === state.activeTabId);
app.whenReady().then(async () => {
  const window = new BrowserWindow({ width: 1000, height: 700, show: false });
  window.showInactive();
  await window.loadURL('data:text/html,<title>Ri</title>');
  const make = () => createBrowserPane({ window: () => window, directory: path.join(${JSON.stringify(root)}, 'browser'), downloads: () => DOWNLOADS,
    tell: event => { if (event.type === 'state') state = event.state; else if (event.type === 'address') addressed++; else if (event.type === 'pointer') pointed.push({ x: event.x, y: event.y, click: event.click }); else shown++; }, find() {}, moved() {}, forget: async () => { visits = []; }, returned: url => back.push(url), visited: (url, title) => visits.push([new URL(url).pathname, title]) });
  let pane = make();
  pane.connect('home-one');
  const place = (more = {}) => pane.handle({ type: 'place', view: 'v', rect: { x: 300, y: 80, width: 600, height: 500 }, covered: false, engaged: false, ...more });
  const run = command => pane.handle({ type: 'run', command });
  const page = () => webContents.getAllWebContents().find(contents => contents.id !== window.webContents.id && contents.getURL() === front().url);
  // The mouse through DevTools, which works with the display asleep. Keys as the app gets them, or its shortcuts wouldn't see them.
  const send = async (method, params) => { const { debugger: tools } = page(); if (!tools.isAttached()) tools.attach('1.3'); await tools.sendCommand(method, params).catch(error => console.log('INPUT', error.message)); };
  const click = async (x, y, modifiers = 0) => { for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1, modifiers }); };
  const key = async (keyCode, ...modifiers) => { for (const type of ['keyDown', 'keyUp']) page()?.sendInputEvent({ type, keyCode, modifiers: [command, ...modifiers] }); };
  const command = process.platform === 'darwin' ? 'meta' : 'control';

  await place();
  await until('opens on a new tab', () => state && state.tabs.length === 1 && !front().url);
  await run({ kind: 'go', address: SITE });
  await until('opens an address', () => front().title === 'Front' && !state.loading);
  const holder = () => window.contentView.children[0];
  await until('puts the page where Ri has room for it', () => holder().getVisible() && JSON.stringify(holder().getBounds()) === JSON.stringify({ x: 300, y: 80, width: 600, height: 500 }));
  await place({ covered: true });
  await until('steps aside for something of Ri\\'s', () => !holder().getVisible());
  await place();
  // The page of Ri's that's leaving has the last word, and then it's gone.
  window.webContents.once('did-start-navigation', () => void place());
  await window.loadURL('data:text/html,<title>Ri again</title>');
  await until('goes away with the page of Ri\\'s that had it', () => !holder().getVisible());
  await place();
  await until('and is back when the next one has room', () => holder().getVisible());
  await window.loadURL(CLOSED).catch(() => {});
  await until('goes away when Ri can\\'t load again', () => !holder().getVisible());
  await window.loadURL('data:text/html,<title>Ri</title>');
  await place();
  await click(50, 50);
  await until('follows a link', () => front().title === 'Next page' && state.canGoBack);
  await run({ kind: 'back' });
  await until('goes back', () => front().title === 'Front' && state.canGoForward);
  await click(50, 400);
  await until('opens a link that wants a new tab in one', () => state.tabs.length === 2 && front().title === 'Child without opener');
  await key('w');
  await until('closes a tab from the keyboard and returns to where it came from', () => state.tabs.length === 1 && front().title === 'Front');
  await click(50, 400, process.platform === 'darwin' ? 4 : 2);
  await until('opens a link behind, as Chrome does with the same keys', () => state.tabs.length === 2 && front().title === 'Front' && state.tabs.some(tab => tab.title === 'Child without opener'));
  await run({ kind: 'close-tab', tabId: state.tabs.find(tab => tab.id !== state.activeTabId).id });
  while (state.tabs.length !== 1) await pause(25);
  await key('t', 'shift');
  await until('brings a closed tab back', () => state.tabs.length === 2 && front().url.endsWith('/child'));
  await key('w');
  await until('closes it again', () => state.tabs.length === 1);
  await key('l');
  await until('sends the keyboard to the address', () => addressed === 1);
  await key('=');
  await until('zooms the page and not Ri', () => state.zoom === 1.1 && window.webContents.getZoomFactor() === 1);
  await key('0');
  await until('zooms back', () => state.zoom === 1);

  await run({ kind: 'go', address: SITE + '/orders' });
  while (front().title !== 'Orders' || state.loading) await pause(25);
  const found = await pane.handle({ type: 'items' });
  await until('says what there is to point at on a page', () => found.title === 'Orders' && found.width === 600 && JSON.stringify(found.items) === JSON.stringify([{ x: 20, y: 30, width: 120, height: 40, label: 'New order button' }]));
  const described = await pane.handle({ type: 'describe', index: 0 });
  await until('and what one of those is', async () => described.selector === '#add' && described.name === 'New order' && await pane.handle({ type: 'describe', index: 5 }) === null);
  await pane.handle({ type: 'follow-pointer', on: true });
  await click(80, 50);
  await pane.handle({ type: 'follow-pointer', on: false });
  await click(300, 200);
  await until('says where the pointer goes on a page, while asked to', () => JSON.stringify(pointed.filter(({ click }) => click)) === '[{"x":80,"y":50,"click":true}]');
  await run({ kind: 'go', address: SITE + '/signin' });
  await until('opens a sign-in page', () => front().title === 'Sign in');
  await click(200, 200);
  await until('lets a sign-in popup answer the page that opened it', () => state.tabs.length === 1 && front().title === 'Signed in as Sam');
  await run({ kind: 'go', address: SITE + '/pushy' });
  await until('stops a page opening windows by itself', () => front().title === 'Pushy done' && state.tabs.length === 1);

  const closeFront = async () => { const left = state.tabs.length - 1; await run({ kind: 'close-tab', tabId: state.activeTabId }); while (state.tabs.length !== left) await pause(25); };
  await run({ kind: 'go', address: SITE + '/writes' });
  while (front().title !== 'Writes') await pause(25);
  await click(200, 100);
  await until('shows a page another one writes', () => state.tabs.length === 2 && front().title === 'Receipt' && !front().blank && holder().getVisible());
  await closeFront();
  await click(200, 400);
  await until('shows a page made in the page', () => state.tabs.length === 2 && front().title === 'Made here' && !front().blank && holder().getVisible());
  await closeFront();
  await run({ kind: 'go', address: SITE + '/slowly' });
  while (front().title !== 'Slowly') await pause(25);
  await click(200, 200);
  await until('waits on a slow page, not on a new tab', () => state.tabs.length === 2 && front().title === '' && !front().blank && state.loading);
  await until('and then shows it', () => front().title === 'Answered');
  await closeFront();
  await run({ kind: 'go', address: SITE + '/empties' });
  while (front().title !== 'Empties') await pause(25);
  await click(200, 200);
  await until('leaves no empty tab behind a download', () => state.downloads.length === 1 && state.downloads[0].state === 'done' && state.tabs.length === 1 && front().title === 'Empties');
  await run({ kind: 'clear-downloads' });
  for (const name of fs.readdirSync(DOWNLOADS)) fs.unlinkSync(path.join(DOWNLOADS, name));

  await run({ kind: 'go', address: SITE + '/camera' });
  await until('opens a page with a camera button', () => front().title === 'Camera');
  await click(200, 200);
  await until('asks before a site gets the camera', () => state.ask && state.ask.kind === 'permission' && state.ask.wants === 'camera');
  await pane.handle({ type: 'answer', ask: state.ask.id, allow: false });
  await until('tells the site no', () => front().title === 'NotAllowedError' && !state.ask);

  await run({ kind: 'go', address: SITE + '/passkey' });
  while (front().title !== 'Passkey' || state.loading) await pause(25);
  await click(200, 200);
  await until('says a site can\\'t have a passkey, and tells the site', () => state.passkey && front().title === 'NotAllowedError');
  await run({ kind: 'go', address: SITE + '/passkey-first' });
  await until('says so to a page that asks as it opens', () => state.passkey && front().title === 'First said NotAllowedError');
  await run({ kind: 'go', address: SITE + '/next' });
  await until('forgets that on the next page', () => front().title === 'Next page' && !state.passkey);
  await run({ kind: 'go', address: SITE + '/passkey-framed' });
  await until('says so for a sign-in inside a page', () => state.passkey && front().title === 'Framed one read');
  await run({ kind: 'go', address: SITE + '/env' });
  await until('gives a page nothing of its own', () => front().title === 'undefined,undefined,false,false');

  await run({ kind: 'go', address: SITE + '/locked' });
  await until('asks for a name and password', () => state.ask && state.ask.kind === 'password' && state.ask.realm === 'Staff');
  await pane.handle({ type: 'answer', ask: state.ask.id, allow: true, username: 'sam', password: 'secret' });
  await until('signs in with them', () => front().title === 'Unlocked');
  await run({ kind: 'go', address: SITE.replace('127.0.0.1', 'localhost') + '/locked' });
  while (!state.ask) await pause(25);
  await run({ kind: 'go', address: SITE + '/env' });
  await until('asks again, and puts the box away with its page', () => front().title === 'undefined,undefined,false,false' && !state.ask);

  await run({ kind: 'go', address: SITE + '/file' });
  await until('downloads a file', () => state.downloads[0] && state.downloads[0].state === 'done');
  await until('keeps a site from choosing the folder', () => fs.readdirSync(DOWNLOADS).join() === state.downloads[0].name && fs.readFileSync(path.join(DOWNLOADS, state.downloads[0].name), 'utf8') === 'the report');
  if (process.platform === 'darwin') await until('marks it as from the web', () => require('node:child_process').execFileSync('/usr/bin/xattr', [path.join(DOWNLOADS, state.downloads[0].name)]).includes('com.apple.quarantine'));
  else console.log('CHECK marks it as from the web');

  await run({ kind: 'go', address: CLOSED });
  await until('says why a page didn\\'t open', () => state.failure && state.failure.title === new URL(CLOSED).host + ' refused to connect' && !holder().getVisible());
  await run({ kind: 'go', address: SITE + '/env' });
  await until('gives a page nothing of Ri\\'s', () => front().title === 'undefined,undefined,false,false' && holder().getVisible());
  await run({ kind: 'go', address: SITE + '/next' });
  await until('is on a page with history behind it', () => front().title === 'Next page' && state.canGoBack);
  await until('tells the Home where they\\'ve been', () => visits.some(([url, title]) => url === '/next' && title === 'Next page') && !visits.some(([url]) => url === '/file'));
  if (await pane.handle({ type: 'run', command: { kind: 'go', address: 'file:///etc/passwd' } }) === true) throw new Error('Opened a file');
  console.log('CHECK opens nothing but the web');

  if (pane.openLink('javascript:1') || pane.openLink('ri://oauth/callback')) throw new Error('Opened something else');
  pane.openLink(SITE + '/child?from=mail#top');
  await until('opens a link from another app in a tab of its own', () => state.tabs.length === 2 && front().url === SITE + '/child?from=mail#top' && front().title === 'Child without opener');
  const takes = [await pane.handle({ type: 'take-link' }), await pane.handle({ type: 'take-link' })];
  await until('says a link arrived, once', () => shown === 1 && takes.join() === 'true,false' && !pane.linkWaits());
  const saved = path.join(${JSON.stringify(root)}, 'saved pages');
  fs.mkdirSync(saved);
  fs.writeFileSync(path.join(saved, 'plan.html'), '<!doctype html><title>Saved plan</title><a style="position:absolute;inset:0" href="more.html">More</a>');
  fs.writeFileSync(path.join(saved, 'more.html'), '<!doctype html><title>Beside it</title>');
  const file = require('node:url').pathToFileURL(path.join(saved, 'plan.html')).href;
  pane.openLink(file);
  await until('opens a page saved on this computer', () => state.tabs.length === 3 && front().title === 'Saved plan' && front().url === file);
  await click(200, 200);
  await until('follows its link to the file beside it', () => front().title === 'Beside it' && front().url.endsWith('/more.html'));
  await until('keeps it out of where they\\'ve been', () => !visits.some(([url]) => url.includes('saved')));
  await run({ kind: 'close-tab', tabId: state.activeTabId });
  while (state.tabs.length !== 2) await pause(25);
  await run({ kind: 'go', address: SITE + '/reach?' + encodeURIComponent(file) });
  while (front().title !== 'Reach') await pause(25);
  await click(200, 200);
  await pause(400);
  await until('keeps a site away from files', () => front().title === 'Reach' && state.tabs.length === 2);
  await run({ kind: 'close-tab', tabId: state.activeTabId });
  await until('goes back to where they were', () => state.tabs.length === 1 && front().title === 'Next page');
  await run({ kind: 'new-tab', address: SITE + '/allowed' });
  await until('brings Ri the answer when a site sends the person back to it', () => back.join() === 'ri://oauth/callback?code=c&state=s');
  await run({ kind: 'go', address: SITE + '/reach?' + encodeURIComponent('ri://oauth/callback?code=d') });
  while (front().title !== 'Reach') await pause(25);
  await click(200, 200);
  await until('and when a link does', () => back.length === 2 && back[1] === 'ri://oauth/callback?code=d' && !state.ask);
  await run({ kind: 'close-tab', tabId: state.activeTabId });
  while (state.tabs.length !== 1) await pause(25);

  await run({ kind: 'new-tab', address: SITE + '/draft' });
  while (front().title !== 'Draft') await pause(25);
  const draft = state.activeTabId;
  await click(200, 200);
  await until('has nothing to ask about before they write anything', async () => !(await pane.unsaved()).length);
  await send('Input.insertText', { text: 'Dear Sam' });
  const written = page();
  await run({ kind: 'new-tab', address: SITE + '/framed' });
  while (front().title !== 'Framed') await pause(25);
  await until('knows which pages quitting would lose something on, in a frame too', async () => {
    const [, frame] = page().mainFrame.framesInSubtree;
    if (!frame?.url.endsWith('/older')) return false;
    // Whatever wrote in it, they've used the page.
    await click(200, 200);
    await frame.executeJavaScript('note.value = "Hi"; window.changed = true', true);
    return (await pane.unsaved()).map(({ title }) => title).join() === 'Draft,Framed';
  });
  await until('asks without closing one or losing what\\'s in it', async () => state.tabs.length === 3 && await written.executeJavaScript('note.value') === 'Dear Sam');
  const ups = shown;
  pane.bringUp(draft);
  await until('takes them to the one that isn\\'t saved', () => state.activeTabId === draft && shown === ups + 1);
  await run({ kind: 'clear-history' });
  await written.executeJavaScript('document.title = "Draft 2"');
  await until('forgets where they\\'ve been, and a new name for the page isn\\'t a visit', () => front().title === 'Draft 2' && !visits.length);
  await written.executeJavaScript('window.changed = false; history.pushState(null, "", "/draft?sent")');
  await until('remembers where they go next', () => visits.some(([url]) => url === '/draft'));
  await closeFront();
  await run({ kind: 'select-tab', tabId: state.tabs.find(tab => tab.title === 'Framed').id });
  await page().mainFrame.framesInSubtree[1].executeJavaScript('window.changed = false');
  await closeFront();
  await pane.handle({ type: 'take-link' });

  const before = fs.readdirSync(DOWNLOADS).join();
  await run({ kind: 'new-tab', address: SITE + '/endless' });
  await until('knows which download quitting would stop', () => pane.downloading().join() === 'film.bin' && state.downloads[0].received > 0);
  pane.stopDownloads();
  await until('stops it without leaving half a file', () => !pane.downloading().length && fs.readdirSync(DOWNLOADS).join() === before);
  await closeFront();

  pane.close();
  if (webContents.getAllWebContents().length > 1) await pause(300);
  state = undefined;
  pane = make();
  pane.connect('home-two');
  await until('starts empty for another Home', () => state && state.tabs.length === 1 && !front().url);
  pane.close();
  pane = make();
  state = undefined;
  // Ri's page asks as soon as it's up, which can be before there's a connection.
  if (await pane.handle({ type: 'open' }) !== null || await pane.handle({ type: 'take-link' }) !== false) throw new Error('Answered for nobody');
  await place();
  pane.connect('home-one');
  pane.holdPages(pause(200));
  await until('comes back to the same tab, with its history', () => state && front().title === 'Next page' && state.canGoBack && holder().getVisible());
  if (!pane.keepsPages('home-one') || pane.keepsPages('home-three')) throw new Error('Wrong about which Home keeps the pages');
  pane.connect('home-three');
  await run({ kind: 'go', address: SITE });
  await until('stays in its place for the next Home', () => front().title === 'Front' && state.tabs.length === 1 && holder().getVisible());
  pane.close();
  window.destroy();
  app.exit(0);
}).catch(error => { console.error(error); app.exit(1); });
`;
