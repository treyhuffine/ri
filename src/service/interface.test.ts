import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { gunzipSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const home = vi.hoisted(() => ({ team: vi.fn(() => false), space: vi.fn(), context: vi.fn() }));
vi.mock('@/lib/home/authority', () => ({ showsTeam: home.team }));
vi.mock('@/lib/home/document-context', () => ({ spacePageFor: home.space, documentContext: home.context }));
import { createInterfaceHandler } from './interface';

const BUILD = '0123456789abcdef';
const CHOSE_VITE = { cookie: 'theme=dark; ri_interface=vite' };
const TEAM = '01a2c8f7-8c44-73d7-bce2-1095b97cac3d';

let repo: string;
let close: (() => Promise<void>) | undefined;

function writeBuild() {
  const folder = path.join(repo, 'dist/interface', BUILD);
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(repo, 'dist/interface/current'), BUILD);
  fs.writeFileSync(path.join(folder, 'main-a1.js'), 'console.log("main")');
  fs.writeFileSync(path.join(folder, 'font-c3.woff2'), 'font bytes');
  fs.writeFileSync(path.join(folder, 'build.json'), JSON.stringify({
    entry: 'main-a1.js', js: ['main-a1.js', 'react-b2.js'], css: ['main-a1.css'],
    pages: { dashboard: { js: ['dashboard-d4.js'], css: ['dashboard-d4.css'] }, results: { js: ['results-e5.js'], css: [] } },
    loading: '<div>Loading frame</div>',
  }));
}

/** The Home's server with the interface in front, and whatever is Next's answered by name. */
async function serve() {
  const answer = createInterfaceHandler(repo);
  const server = http.createServer((request, response) => {
    const { pathname } = new URL(request.url!, 'http://localhost');
    void (async () => { if (!await answer(request, response, pathname)) response.end(`Next: ${pathname}`); })();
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
  return { ask, origin: `http://127.0.0.1:${port}` };
}

beforeEach(() => {
  repo = fs.mkdtempSync(path.join(os.tmpdir(), 'ri-interface-'));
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
  beforeEach(writeBuild);

  it('is Next’s until this browser chooses otherwise', async () => {
    const { ask } = await serve();
    expect((await ask('/')).body).toBe('Next: /');
    expect((await ask('/', { headers: { cookie: 'ri_interface=vitesse' } })).body).toBe('Next: /');
    expect((await ask('/', { headers: { cookie: 'other_ri_interface=vite' } })).body).toBe('Next: /');
    expect(home.context).not.toHaveBeenCalled();
  });

  it('names everything it loads by its own build, and shows the loading frame first', async () => {
    const { ask } = await serve();
    const page = await ask('/', { headers: CHOSE_VITE });
    expect(page.status).toBe(200);
    expect(page.headers['content-type']).toBe('text/html; charset=utf-8');
    expect(page.headers['cache-control']).toContain('no-store');
    expect(page.body).toContain(`<script type="module" src="/_interface/${BUILD}/main-a1.js"></script>`);
    for (const file of ['react-b2.js', 'dashboard-d4.js']) expect(page.body).toContain(`<link rel="modulepreload" href="/_interface/${BUILD}/${file}">`);
    // It listens for a file that fails before it names any.
    expect(page.body.indexOf("addEventListener('error'")).toBeLessThan(page.body.indexOf('rel="stylesheet"'));
    // The page's styles come after the ones it builds on.
    expect(page.body.indexOf('main-a1.css')).toBeLessThan(page.body.indexOf('dashboard-d4.css'));
    expect(page.body).toContain('<div>Loading frame</div>');
    expect(page.body).toContain('data-ri-authority="personal" data-ri-home="home-1"');
    expect(page.body).not.toContain('data-ri-viewer');
  });

  it('loads another page’s own files and no dashboard frame', async () => {
    const { ask } = await serve();
    const page = await ask('/results', { headers: CHOSE_VITE });
    expect(page.body).toContain('results-e5.js');
    expect(page.body).not.toContain('dashboard-d4.js');
    expect(page.body).not.toContain('Loading frame');
  });

  it('can’t be broken out of by a name inside it', async () => {
    const name = '</script><script>alert(1)</script>\u2028&"\'';
    home.context.mockResolvedValue({ initialHomeContext: { home: { id: 'home-1', name } }, attributes: { 'data-ri-authority': 'personal', 'data-ri-home': '"><img src=x>' } });
    const { ask } = await serve();
    const { body } = await ask('/', { headers: CHOSE_VITE });
    expect(body).not.toContain('<script>alert(1)');
    expect(body).not.toContain('<img src=x>');
    const json = /<script id="ri-page" type="application\/json">(.*?)<\/script>/.exec(body)![1];
    expect(JSON.parse(json)).toEqual({ team: false, space: null, initialHomeContext: { home: { id: 'home-1', name } } });
  });

  it('knows a team’s space, and reads this Home’s own context with the request’s sign-in', async () => {
    const { ask } = await serve();
    const page = await ask(`/space/${TEAM}`, { headers: { ...CHOSE_VITE, 'x-forwarded-proto': 'https' } });
    expect(page.status).toBe(200);
    const [headers, about] = home.context.mock.calls[0];
    expect(headers.get('X-Forwarded-Proto')).toBe('https');
    expect(about).toEqual({ team: false, space: { id: TEAM, name: 'Garden', status: 'active' } });
  });

  it('draws the team’s pages in a team’s Home', async () => {
    home.team.mockReturnValue(true);
    const { ask } = await serve();
    expect((await ask('/notes', { headers: CHOSE_VITE })).headers.location).toBe('/?view=notes');
    expect((await ask('/', { headers: CHOSE_VITE })).body).toContain('"team":true');
  });

  it('leaves everything that isn’t one of its pages to Next', async () => {
    const { ask } = await serve();
    for (const address of ['/api/health', '/connect', '/oauth/authorize', '/nothing', '/_next/static/a.js', '/icon.svg']) {
      expect((await ask(address, { headers: CHOSE_VITE })).body, address).toBe(`Next: ${address}`);
    }
    // A tab still on Next's interface asks for a page's data at the page's own address.
    expect((await ask('/results', { headers: { ...CHOSE_VITE, rsc: '1' } })).body).toBe('Next: /results');
    expect((await ask('/', { method: 'POST', headers: CHOSE_VITE })).body).toBe('Next: /');
  });

  it('answers a HEAD with no body, and compresses for a browser that can read it', async () => {
    const { ask } = await serve();
    const head = await ask('/', { method: 'HEAD', headers: CHOSE_VITE });
    expect(head.status).toBe(200);
    expect(head.raw).toHaveLength(0);
    const zipped = await ask('/', { headers: { ...CHOSE_VITE, 'accept-encoding': 'gzip, br' } });
    expect(zipped.headers['content-encoding']).toBe('gzip');
    expect(gunzipSync(zipped.raw).toString()).toContain('Loading frame');
  });
});

describe('a build’s files', () => {
  beforeEach(writeBuild);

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
      expect(answer.status === 404 || answer.body.startsWith('Next: '), address).toBe(true);
    }
  });
});

describe('choosing', () => {
  const pick = (use: string, headers: Record<string, string>) => ({ method: 'POST', body: `use=${use}`, headers: { 'content-type': 'application/x-www-form-urlencoded', ...headers } });

  it('turns the trial on and off for this browser, from a page with no script', async () => {
    writeBuild();
    const { ask, origin } = await serve();
    const before = await ask('/interface');
    expect(before.body).not.toContain('<script');
    expect(before.body).toMatch(/Standard[\s\S]*In use here[\s\S]*Trial[\s\S]*Use this one/);

    const on = await ask('/interface', pick('vite', { origin }));
    expect([on.status, on.headers.location]).toEqual([303, '/']);
    expect(on.headers['set-cookie']![0]).toMatch(/^ri_interface=vite; Path=\/; Max-Age=31536000; SameSite=Lax; HttpOnly$/);
    // It's there in either interface, which is what makes it the way back.
    expect((await ask('/interface', { headers: CHOSE_VITE })).body).toMatch(/Standard[\s\S]*Use this one[\s\S]*Trial[\s\S]*In use here/);

    const off = await ask('/interface', pick('standard', { origin, ...CHOSE_VITE }));
    expect(off.headers['set-cookie']![0]).toMatch(/^ri_interface=; Path=\/; Max-Age=0;/);
  });

  it('can’t be done by another site', async () => {
    writeBuild();
    const { ask } = await serve();
    for (const headers of [{ origin: 'https://elsewhere.example' }, { 'sec-fetch-site': 'cross-site' }, {}] as Record<string, string>[]) {
      const answer = await ask('/interface', pick('vite', headers));
      expect(answer.status).toBe(403);
      expect(answer.headers['set-cookie']).toBeUndefined();
    }
  });

  it('refuses a body no form of its own sends', async () => {
    writeBuild();
    const { ask, origin } = await serve();
    expect((await ask('/interface', pick('x'.repeat(5000), { origin }))).status).toBe(413);
    expect((await ask('/interface', { method: 'DELETE' })).status).toBe(405);
  });

  it('has nothing to choose without a build, and every page stays Next’s', async () => {
    const { ask } = await serve();
    expect((await ask('/', { headers: CHOSE_VITE })).body).toBe('Next: /');
    expect((await ask('/interface', { headers: CHOSE_VITE })).body).toContain('has no trial interface');
    fs.mkdirSync(path.join(repo, 'dist/interface'), { recursive: true });
    fs.writeFileSync(path.join(repo, 'dist/interface/current'), '../../etc');
    expect((await (await serve()).ask('/', { headers: CHOSE_VITE })).body).toBe('Next: /');
  });
});
