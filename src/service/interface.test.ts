import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { gunzipSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const home = vi.hoisted(() => ({ team: vi.fn(() => false), space: vi.fn(), context: vi.fn(), connect: vi.fn(), authorize: vi.fn(), config: '' }));
vi.mock('@/lib/home/authority', () => ({ showsTeam: home.team }));
vi.mock('@/lib/home/document-context', () => ({ spacePageFor: home.space, documentContext: home.context }));
vi.mock('@/lib/integrations/connect-view', () => ({ connectView: home.connect }));
vi.mock('@/lib/oauth/authorize-view', () => ({ authorizeView: home.authorize }));
// The owner's browser, by a cookie of its own here. `page-key.test.ts` covers the real one.
vi.mock('@/lib/auth/page-key', () => ({ pageViewerKey: (headers: Pick<Headers, 'get'>) => headers.get('cookie')?.includes('ri_session=owner') ? { scope: 'viewer' } : null }));
vi.mock('@/lib/config/paths', () => ({ getConfigDir: () => home.config }));
import { INTERFACE_CONTRACT } from '@/interface/contract';
import { createInterfaceHandler } from './interface';
import { addOwn, describeOwn, listOwn, livePath, ownId, removeOwn } from './own-interface';

const BUILD = '0123456789abcdef';
const TEAM = '01a2c8f7-8c44-73d7-bce2-1095b97cac3d';

let repo: string;
let close: (() => Promise<void>) | undefined;

function writeBuild(checkout = repo, build = BUILD, contract = INTERFACE_CONTRACT) {
  const folder = path.join(checkout, 'dist/interface', build);
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(checkout, 'dist/interface/current'), build);
  fs.writeFileSync(path.join(folder, 'main-a1.js'), 'console.log("main")');
  fs.writeFileSync(path.join(folder, 'font-c3.woff2'), 'font bytes');
  fs.writeFileSync(path.join(folder, 'build.json'), JSON.stringify({
    contract, entry: 'main-a1.js', js: ['main-a1.js', 'react-b2.js'], css: ['main-a1.css'],
    pages: { dashboard: { js: ['dashboard-d4.js'], css: ['dashboard-d4.css'] }, results: { js: ['results-e5.js'], css: [] } },
  }));
  for (const name of ['home', 'agent', 'results', 'loading']) fs.writeFileSync(path.join(folder, `${name}.html`), `<div>Outline: ${name}</div>`);
}

/** The Home's server with the interface in front, and whatever isn't the interface's answered by name. */
async function serve(options: { development?: boolean } = {}) {
  const { answer, connect } = createInterfaceHandler(repo, options);
  const server = http.createServer((request, response) => {
    const { pathname } = new URL(request.url!, 'http://localhost');
    void (async () => { if (!await answer(request, response, pathname)) response.end(`Other: ${pathname}`); })();
  });
  server.on('upgrade', (request, socket, head) => {
    if (!connect(request, socket, head, new URL(request.url!, 'http://localhost').pathname)) socket.end('HTTP/1.1 418 Someone else’s\r\n\r\n');
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  close = () => new Promise(resolve => { server.close(() => resolve()); server.closeAllConnections(); });
  const { port } = server.address() as AddressInfo;
  const ask = (address: string, options: { method?: string; headers?: Record<string, string>; body?: string } = {}) =>
    new Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string; raw: Buffer }>((resolve, reject) => {
      // Not fetch, which tidies a path like `/../` before it leaves.
      http.request({ port, host: '127.0.0.1', path: address, method: options.method ?? 'GET', headers: options.headers }, response => {
        const parts: Buffer[] = [];
        response.on('data', part => parts.push(part)).on('end', () => {
          const raw = Buffer.concat(parts);
          resolve({ status: response.statusCode!, headers: response.headers, body: raw.toString(), raw });
        });
      }).on('error', reject).end(options.body);
    });
  /** The first line a connection gets back. */
  const connectTo = (address: string, headers: Record<string, string>) => new Promise<string>((resolve, reject) => {
    const request = http.request({ port, host: '127.0.0.1', path: address, headers: { connection: 'Upgrade', upgrade: 'websocket', 'sec-websocket-key': 'a2V5', 'sec-websocket-version': '13', ...headers } });
    request.on('upgrade', (response, socket, first) => {
      const said = (text: string) => { socket.destroy(); resolve(`${response.statusCode} ${text}`); };
      if (first.length) said(first.toString());
      else socket.once('data', data => said(data.toString()));
    }).on('response', response => { response.resume(); resolve(String(response.statusCode)); }).on('error', reject).end();
  });
  return { ask, connectTo, origin: `http://127.0.0.1:${port}` };
}

beforeEach(() => {
  repo = fs.mkdtempSync(path.join(os.tmpdir(), 'ri-interface-'));
  home.config = path.join(repo, 'config');
  home.team.mockReturnValue(false);
  home.space.mockImplementation((id: string) => ({ id, name: 'Garden', status: 'active' }));
  home.context.mockResolvedValue({ initialHomeContext: { home: { id: 'home-1' } }, attributes: { 'data-ri-authority': 'personal', 'data-ri-home': 'home-1', 'data-ri-viewer': undefined } });
});
afterEach(async () => {
  await close?.();
  close = undefined;
  fs.rmSync(repo, { recursive: true, force: true });
  vi.clearAllMocks();
});

describe('a page', () => {
  beforeEach(() => writeBuild());

  it('is this build’s, whatever else a cookie says', async () => {
    const { ask } = await serve();
    // `next` is what a browser kept from when Ri had two interfaces.
    for (const cookie of ['', 'theme=dark; ri_interface=next', 'other_ri_interface=own-0123456789ab', 'ri_interface=vite']) {
      expect((await ask('/', { headers: { cookie } })).body, cookie).toContain(`/_interface/${BUILD}/main-a1.js`);
    }
  });

  it('says how to build the screens when nothing has yet', async () => {
    fs.rmSync(path.join(repo, 'dist/interface'), { recursive: true });
    const { ask } = await serve();
    const page = await ask('/');
    expect(page.status).toBe(503);
    expect(page.body).toContain('pnpm interface:build');
    expect((await ask('/welcome')).headers.location).toBe('/');
    expect((await ask('/interface')).body).toMatch(/Standard[\s\S]*In use/);
    fs.mkdirSync(path.join(repo, 'dist/interface'), { recursive: true });
    fs.writeFileSync(path.join(repo, 'dist/interface/current'), '../../etc');
    expect((await (await serve()).ask('/')).status).toBe(503);
  });

  it('names everything it loads by its own build, and shows its outline first', async () => {
    const { ask } = await serve();
    const page = await ask('/');
    expect(page.status).toBe(200);
    expect(page.headers['content-type']).toBe('text/html; charset=utf-8');
    expect(page.headers['cache-control']).toContain('no-store');
    expect(page.body).toContain(`<script type="module" src="/_interface/${BUILD}/main-a1.js"></script>`);
    for (const file of ['react-b2.js', 'dashboard-d4.js']) expect(page.body).toContain(`<link rel="modulepreload" href="/_interface/${BUILD}/${file}">`);
    // It listens for a file that fails before it names any.
    expect(page.body.indexOf("addEventListener('error'")).toBeLessThan(page.body.indexOf('rel="stylesheet"'));
    // The page's styles come after the ones it builds on.
    expect(page.body.indexOf('main-a1.css')).toBeLessThan(page.body.indexOf('dashboard-d4.css'));
    expect(page.body).toContain('<div id="root" style="display:contents"><div>Outline: home</div></div>');
    expect(page.body).toContain('data-ri-authority="personal" data-ri-home="home-1"');
    expect(page.body).not.toContain('data-ri-viewer');
  });

  it('loads another page’s own files and outline', async () => {
    const { ask } = await serve();
    const page = await ask('/results');
    expect(page.body).toContain('results-e5.js');
    expect(page.body).not.toContain('dashboard-d4.js');
    expect(page.body).toContain('Outline: results');
  });

  it('shows the outline of the view it opens on, and of no one’s Ri to someone it doesn’t know', async () => {
    const { ask } = await serve();
    expect((await ask('/?agent=a-1&tab=files')).body).toContain('Outline: agent');
    // The build couldn't draw this one.
    expect((await ask('/notes')).body).toContain('<div id="root" style="display:contents"></div>');
    home.context.mockResolvedValue({ attributes: { 'data-ri-authority': 'personal' } });
    expect((await ask('/?agent=a-1')).body).toContain('Outline: loading');
    expect((await ask('/results')).body).toContain('Outline: loading');
    expect((await ask(`/space/${TEAM}`)).body).toContain('Outline: loading');
    // It says it isn't connected, so there's nothing to wait for.
    home.space.mockReturnValue({ id: TEAM, name: null, status: null });
    expect((await ask(`/space/${TEAM}`)).body).not.toContain('Outline');
  });

  it('can’t be broken out of by a name inside it', async () => {
    const name = '</script><script>alert(1)</script>\u2028&"\'';
    home.context.mockResolvedValue({ initialHomeContext: { home: { id: 'home-1', name } }, attributes: { 'data-ri-authority': 'personal', 'data-ri-home': '"><img src=x>' } });
    const { ask } = await serve();
    const { body } = await ask('/');
    expect(body).not.toContain('<script>alert(1)');
    expect(body).not.toContain('<img src=x>');
    const json = /<script id="ri-page" type="application\/json">(.*?)<\/script>/.exec(body)![1];
    expect(JSON.parse(json)).toEqual({ team: false, space: null, initialHomeContext: { home: { id: 'home-1', name } } });
  });

  it('knows a team’s space, and reads this Home’s own context with the request’s sign-in', async () => {
    const { ask } = await serve();
    const page = await ask(`/space/${TEAM}`, { headers: { 'x-forwarded-proto': 'https' } });
    expect(page.status).toBe(200);
    const [headers, about] = home.context.mock.calls[0];
    expect(headers.get('X-Forwarded-Proto')).toBe('https');
    expect(about).toEqual({ team: false, space: { id: TEAM, name: 'Garden', status: 'active' } });
  });

  it('draws the team’s pages in a team’s Home', async () => {
    home.team.mockReturnValue(true);
    const { ask } = await serve();
    expect((await ask('/notes')).headers.location).toBe('/?view=notes');
    expect((await ask('/')).body).toContain('"team":true');
  });

  it('leaves everything that isn’t one of its pages', async () => {
    const { ask } = await serve();
    for (const address of ['/api/health', '/nothing', '/icon.svg']) expect((await ask(address)).body, address).toBe(`Other: ${address}`);
    expect((await ask('/', { method: 'POST' })).body).toBe('Other: /');
  });

  it('fills in an agent’s request to connect an account, or sends it where that’s done', async () => {
    home.connect.mockResolvedValueOnce({ providerId: 'github' });
    const { ask } = await serve();
    expect((await ask('/connect?provider=github')).body).toContain('"data":{"providerId":"github"}');
    expect(home.connect.mock.calls[0][0].get('provider')).toBe('github');
    home.connect.mockResolvedValueOnce({ redirect: '/?settings=plugins' });
    const moved = await ask('/connect?provider=mail');
    expect([moved.status, moved.headers.location]).toEqual([307, '/?settings=plugins']);
  });

  it('keeps another app’s request to connect out of other sites’ frames, and out of caches', async () => {
    home.authorize.mockResolvedValue({ show: 'sign-in', client: 'Sample' });
    const { ask } = await serve();
    const page = await ask('/oauth/authorize?client_id=c', { headers: { cookie: 'ri_session=owner' } });
    expect(page.headers).toMatchObject({ 'x-frame-options': 'DENY', 'content-security-policy': "frame-ancestors 'none'", 'cache-control': 'no-store', 'referrer-policy': 'same-origin' });
    expect(page.body).toContain('<meta name="robots" content="noindex">');
    expect(page.body).toContain('"data":{"show":"sign-in","client":"Sample"}');
    expect(home.authorize.mock.calls[0][1].get('cookie')).toBe('ri_session=owner');
    // Every other page can be framed by Ri itself.
    expect((await ask('/')).headers['x-frame-options']).toBeUndefined();
  });

  it('answers a HEAD with no body, and compresses for a browser that can read it', async () => {
    const { ask } = await serve();
    const head = await ask('/', { method: 'HEAD' });
    expect(head.status).toBe(200);
    expect(head.raw).toHaveLength(0);
    const zipped = await ask('/', { headers: { 'accept-encoding': 'gzip, br' } });
    expect(zipped.headers['content-encoding']).toBe('gzip');
    expect(gunzipSync(zipped.raw).toString()).toContain('Outline: home');
  });
});

describe('a build’s files', () => {
  beforeEach(() => writeBuild());

  it('are kept by the browser, since their address changes when they do', async () => {
    const { ask } = await serve();
    const script = await ask(`/_interface/${BUILD}/main-a1.js`);
    expect(script.headers['cache-control']).toBe('public, max-age=31536000, immutable');
    expect(script.headers['content-type']).toBe('text/javascript; charset=utf-8');
    expect(script.body).toBe('console.log("main")');
    const zipped = await ask(`/_interface/${BUILD}/main-a1.js`, { headers: { 'accept-encoding': 'gzip' } });
    expect(gunzipSync(zipped.raw).toString()).toBe('console.log("main")');
    // A font is compressed already.
    expect((await ask(`/_interface/${BUILD}/font-c3.woff2`, { headers: { 'accept-encoding': 'gzip' } })).headers['content-encoding']).toBeUndefined();
  });

  it('are the only files it gives out', async () => {
    fs.writeFileSync(path.join(repo, 'secret.js'), 'secret');
    fs.symlinkSync(path.join(repo, 'dist/interface', BUILD), path.join(repo, 'dist/interface/link'));
    const { ask } = await serve();
    for (const address of [
      `/_interface/${BUILD}/build.json`, `/_interface/${BUILD}/missing.js`, `/_interface/${BUILD}/`, `/_interface/${BUILD}`, '/_interface/',
      `/_interface/${BUILD}/..%2f..%2f..%2fsecret.js`, `/_interface/${BUILD}/%2e%2e/secret.js`, `/_interface/${BUILD}/a/main-a1.js`,
      '/_interface/fedcba9876543210/main-a1.js', '/_interface/link/main-a1.js', '/_interface/current',
    ]) {
      const answer = await ask(address);
      expect([address, answer.body.includes('secret'), answer.headers['cache-control']?.includes('immutable') ?? false]).toEqual([address, false, false]);
      expect(answer.status === 404 || answer.body.startsWith('Other: '), address).toBe(true);
    }
  });
});

describe('choosing', () => {
  const pick = (use: string, headers: Record<string, string>) => ({ method: 'POST', body: `use=${use}`, headers: { 'content-type': 'application/x-www-form-urlencoded', ...headers } });

  it('goes back to the standard interface for this browser, whatever it had', async () => {
    writeBuild();
    const { ask, origin } = await serve();
    for (const use of ['standard', 'next', 'own-nope']) {
      const back = await ask('/interface', pick(use, { origin }));
      expect([back.status, back.headers.location]).toEqual([303, '/']);
      expect(back.headers['set-cookie']![0]).toMatch(/^ri_interface=; Path=\/; Max-Age=0;/);
    }
  });

  it('can’t be done by another site', async () => {
    writeBuild();
    const { ask } = await serve();
    for (const headers of [{ origin: 'https://elsewhere.example' }, { 'sec-fetch-site': 'cross-site' }, {}] as Record<string, string>[]) {
      const answer = await ask('/interface', pick('standard', headers));
      expect(answer.status).toBe(403);
      expect(answer.headers['set-cookie']).toBeUndefined();
    }
  });

  it('refuses a body no form of its own sends', async () => {
    writeBuild();
    const { ask, origin } = await serve();
    expect((await ask('/interface', pick('x'.repeat(10_000), { origin }))).status).toBe(413);
    expect((await ask('/interface', { method: 'DELETE' })).status).toBe(405);
  });
});

describe('a version of the owner’s own', () => {
  const OWNER = 'ri_session=owner';
  const OWN_BUILD = 'fedcba9876543210';
  const post = (body: Record<string, string>, headers: Record<string, string>) => ({
    method: 'POST', body: new URLSearchParams(body).toString(), headers: { 'content-type': 'application/x-www-form-urlencoded', ...headers },
  });
  let folder: string;
  let id: string;
  let chose: { cookie: string };
  let live: http.Server | undefined;

  beforeEach(() => {
    writeBuild();
    fs.mkdirSync(path.join(repo, 'garden/src/interface'), { recursive: true });
    folder = fs.realpathSync.native(path.join(repo, 'garden'));
    id = ownId(folder);
    chose = { cookie: `${OWNER}; ri_interface=${id}` };
  });
  afterEach(async () => {
    await new Promise<void>(resolve => { if (live) { live.close(() => resolve()); live.closeAllConnections(); } else resolve(); });
    live = undefined;
  });

  async function added() {
    const server = await serve();
    const answer = await server.ask('/interface', post({ add: folder }, { origin: server.origin, cookie: OWNER }));
    expect([answer.status, answer.headers.location]).toEqual([303, '/']);
    expect(answer.headers['set-cookie']![0]).toMatch(new RegExp(`^ri_interface=${id}; Path=/; Max-Age=31536000;`));
    return server;
  }

  /** Stands in for `pnpm interface:dev`, and keeps what reached it. */
  async function goLive(about: Record<string, unknown> = {}) {
    const asked: { url?: string; headers: http.IncomingHttpHeaders }[] = [];
    live = http.createServer((request, response) => {
      asked.push({ url: request.url, headers: request.headers });
      if (request.url === `${livePath(id)}__ri`) response.end(JSON.stringify({ id, contract: INTERFACE_CONTRACT, head: '<script type="module" src="/live-main.tsx"></script>', ...about }));
      else response.writeHead(200, { 'content-type': 'text/javascript', etag: 'W/"1"', 'set-cookie': 'theirs=1' }).end('live code');
    }).on('upgrade', (request, socket) => {
      asked.push({ url: request.url, headers: request.headers });
      socket.write('HTTP/1.1 101 Switching Protocols\r\nupgrade: websocket\r\nconnection: Upgrade\r\nsec-websocket-accept: yes\r\n\r\nchanged');
      socket.resume().on('end', () => socket.end());
    });
    await new Promise<void>(resolve => live!.listen(0, '127.0.0.1', resolve));
    fs.mkdirSync(path.join(folder, 'dist/interface'), { recursive: true });
    fs.writeFileSync(path.join(folder, 'dist/interface/live.json'), JSON.stringify({ port: (live.address() as AddressInfo).port }));
    return asked;
  }

  it('is added from a link that names the folder, and only when someone says so', async () => {
    const { ask } = await serve();
    const link = `/interface?${new URLSearchParams({ folder })}`;
    expect((await ask(link, { headers: { cookie: OWNER } })).body).toContain(`name="add" value="${folder}"`);
    expect(listOwn()).toEqual([]);
    await added();
    await added();
    expect(listOwn()).toEqual([{ id, folder }]);
    // Opened again, it's a choice like the others.
    expect((await ask(link, { headers: { cookie: OWNER } })).body).not.toContain('name="add"');
  });

  it('takes the owner’s sign-in to add, see or load, and nothing from another site', async () => {
    writeBuild(folder, OWN_BUILD);
    const { ask, origin } = await added();
    removeOwn(id);
    expect((await ask('/interface', post({ add: folder }, { origin }))).headers['set-cookie']).toBeUndefined();
    expect((await ask('/interface', post({ add: folder }, { origin: 'http://localhost:5173', cookie: OWNER }))).status).toBe(403);
    expect(listOwn()).toEqual([]);
    addOwn(folder);
    expect((await ask('/interface')).body).not.toContain(folder);
    expect((await ask('/', { headers: { cookie: `ri_interface=${id}` } })).body).toContain(`/_interface/${BUILD}/main-a1.js`);
    expect((await ask(`/_interface/${id}/${OWN_BUILD}/main-a1.js`)).status).toBe(404);
    expect((await ask(`/_interface/${id}/${OWN_BUILD}/main-a1.js`, { headers: chose })).body).toBe('console.log("main")');
  });

  it('shows its last build, and a new one on the next page', async () => {
    writeBuild(folder, OWN_BUILD);
    const { ask } = await added();
    const page = await ask('/', { headers: chose });
    expect(page.body).toContain(`<script type="module" src="/_interface/${id}/${OWN_BUILD}/main-a1.js"></script>`);
    expect(page.body).toContain('Outline: home');
    writeBuild(folder, '1111111111111111');
    expect((await ask('/', { headers: chose })).body).toContain(`/_interface/${id}/1111111111111111/main-a1.js`);
    const script = await ask(`/_interface/${id}/${OWN_BUILD}/main-a1.js`, { headers: chose });
    expect(script.headers['cache-control']).toBe('private, max-age=31536000, immutable');
    for (const address of ['live.json', 'current', `${OWN_BUILD}/build.json`, `${OWN_BUILD}/..%2f..%2fcurrent`, 'live/main.tsx']) {
      expect((await ask(`/_interface/${id}/${address}`, { headers: chose })).status, address).toBe(404);
    }
  });

  it('shows live editing first, and never hands it the sign-in', async () => {
    writeBuild(folder, OWN_BUILD);
    const asked = await goLive();
    const { ask, connectTo, origin } = await added();
    const page = await ask('/', { headers: chose });
    expect(page.body).toContain('<script type="module" src="/live-main.tsx"></script>');
    expect(page.body).not.toContain(OWN_BUILD);
    expect((await ask('/interface', { headers: chose })).body).toMatch(/garden[\s\S]*Live\.[\s\S]*In use/);

    const file = await ask(`${livePath(id)}src/main.tsx?v=1`, { headers: { ...chose, authorization: 'Bearer key', 'if-none-match': 'W/"1"' } });
    expect([file.body, file.headers.etag, file.headers['set-cookie']]).toEqual(['live code', 'W/"1"', undefined]);
    expect(await connectTo(`${livePath(id)}?token=1`, { ...chose, origin })).toBe('101 changed');
    expect(asked.map(each => each.url)).toEqual(expect.arrayContaining([`${livePath(id)}src/main.tsx?v=1`, `${livePath(id)}?token=1`]));
    for (const { headers } of asked) expect([headers.cookie, headers.authorization]).toEqual([undefined, undefined]);
    expect(asked.find(each => each.url!.includes('main.tsx'))!.headers['if-none-match']).toBe('W/"1"');

    // Another site, or no sign-in.
    expect(await connectTo(livePath(id), { ...chose, origin: 'http://localhost:5173' })).toBe('404');
    expect(await connectTo(livePath(id), { origin })).toBe('404');
    expect(await connectTo('/api/trpc-ws', { ...chose, origin })).toBe('418');
  });

  it('goes back to its last build when live editing stops, or its port is another program’s', async () => {
    writeBuild(folder, OWN_BUILD);
    await goLive({ id: 'own-000000000000' });
    const { ask } = await added();
    expect((await ask('/', { headers: chose })).body).toContain(OWN_BUILD);
    fs.writeFileSync(path.join(folder, 'dist/interface/live.json'), JSON.stringify({ port: 1 }));
    expect((await ask('/', { headers: chose })).body).toContain(OWN_BUILD);
    expect((await ask(`${livePath(id)}main.tsx`, { headers: chose })).status).toBe(502);
  });

  it.each<[string, () => void, string]>([
    ['has nothing to show', () => {}, 'It has no finished build to show'],
    ['is gone', () => fs.rmSync(folder, { recursive: true }), 'Its folder isn’t on this computer any more.'],
    ['is too old', () => writeBuild(folder, OWN_BUILD, INTERFACE_CONTRACT - 1), 'made for an earlier Ri'],
    ['is too new', () => writeBuild(folder, OWN_BUILD, INTERFACE_CONTRACT + 1), 'made for a newer Ri'],
  ])('opens Ri’s own and says why when it %s', async (_name, change, why) => {
    const { ask } = await added();
    change();
    const page = await ask('/', { headers: chose });
    expect(page.body).toContain(`/_interface/${BUILD}/main-a1.js`);
    const { notice } = JSON.parse(/<script id="ri-page" type="application\/json">(.*?)<\/script>/.exec(page.body)![1]) as { notice: string };
    expect(notice).toContain('“garden” can’t open. ');
    expect(notice).toContain(why);
    expect((await describeOwn())[0].about).toContain(why);
  });

  it('leaves the pages the Home fills in to Ri’s own screens', async () => {
    writeBuild(folder, OWN_BUILD);
    home.authorize.mockResolvedValue({ show: 'sign-in', client: null });
    const { ask } = await added();
    expect((await ask('/', { headers: chose })).body).toContain(`/_interface/${id}/${OWN_BUILD}/main-a1.js`);
    expect((await ask('/oauth/authorize', { headers: chose })).body).toContain(`/_interface/${BUILD}/main-a1.js`);
  });

  it('draws a team’s space in the owner’s own Ri, and nothing on a team’s server', async () => {
    writeBuild(folder, OWN_BUILD);
    const { ask } = await added();
    expect((await ask(`/space/${TEAM}`, { headers: chose })).body).toContain(`/_interface/${id}/${OWN_BUILD}/main-a1.js`);
    home.team.mockReturnValue(true);
    expect((await ask('/', { headers: chose })).body).toContain(`/_interface/${BUILD}/main-a1.js`);
    expect((await ask(`/interface?folder=${folder}`, { headers: chose })).body).not.toContain('garden');
  });

  it('says what’s wrong with a folder it can’t add', async () => {
    const { ask, origin } = await serve();
    fs.mkdirSync(path.join(repo, 'empty'));
    for (const [asked, problem] of [[path.join(repo, 'nowhere'), 'isn’t on this Ri’s computer'], [path.join(repo, 'empty'), 'has no copy of Ri’s code']]) {
      const answer = await ask('/interface', post({ add: asked }, { origin, cookie: OWNER }));
      expect(answer.headers['set-cookie']).toBeUndefined();
      expect(answer.body).toContain(problem);
      expect(addOwn(asked)).toContain(problem);
    }
    expect(listOwn()).toEqual([]);
  });

  it('leaves the list and nothing else when it’s removed, and its browsers go back to the standard interface', async () => {
    writeBuild(folder, OWN_BUILD);
    const { ask } = await added();
    removeOwn(id);
    expect(listOwn()).toEqual([]);
    expect((await ask('/', { headers: chose })).body).toContain(`/_interface/${BUILD}/main-a1.js`);
    expect((await ask('/interface', { headers: chose })).body).toMatch(/Standard[\s\S]*In use/);
    expect(fs.existsSync(path.join(folder, 'dist/interface', OWN_BUILD))).toBe(true);
  });
});

describe('in development', () => {
  it('draws the standard screens from this checkout’s live server, for anyone, and from its last build once that stops', async () => {
    writeBuild();
    const id = ownId(fs.realpathSync.native(repo));
    const live = http.createServer((request, response) => {
      response.end(request.url === `${livePath(id)}__ri` ? JSON.stringify({ id, contract: INTERFACE_CONTRACT, head: '<script type="module" src="/live-main.tsx"></script>' }) : 'live code');
    });
    await new Promise<void>(resolve => live.listen(0, '127.0.0.1', resolve));
    fs.writeFileSync(path.join(repo, 'dist/interface/live.json'), JSON.stringify({ port: (live.address() as AddressInfo).port }));
    try {
      const { ask } = await serve({ development: true });
      expect((await ask('/')).body).toContain('/live-main.tsx');
      expect((await ask(`${livePath(id)}src/x.tsx`)).body).toBe('live code');
      // A Home that isn't in development has its build, even in the same checkout.
      await close?.();
      const { ask: built } = await serve();
      expect((await built('/')).body).toContain(`/_interface/${BUILD}/main-a1.js`);
      expect((await built(`${livePath(id)}src/x.tsx`)).status).toBe(404);
      await close?.();
    } finally { await new Promise<void>(resolve => { live.close(() => resolve()); live.closeAllConnections(); }); }
    const { ask } = await serve({ development: true });
    expect((await ask('/')).body).toContain(`/_interface/${BUILD}/main-a1.js`);
  });
});
