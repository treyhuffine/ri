import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('./api', () => ({
  isApiPath: (pathname: string) => pathname.startsWith('/api/'),
  createApiListener: () => async (_request: http.IncomingMessage, response: http.ServerResponse) => { response.end('api'); },
}));
// Pages are `interface.test.ts`'s. This one knows a single page.
vi.mock('./interface', () => ({
  createInterfaceHandler: () => ({
    answer: async (_request: http.IncomingMessage, response: http.ServerResponse, pathname: string) => { if (pathname !== '/notes') return false; response.end('notes'); return true; },
    connect: () => false,
  }),
}));
const { createSite } = await import('./site');

const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'ri-site-'));
let server: http.Server;
let base: string;

beforeAll(async () => {
  fs.mkdirSync(path.join(repo, 'public/icons'), { recursive: true });
  fs.writeFileSync(path.join(repo, 'public/words.txt'), 'word '.repeat(2000));
  fs.writeFileSync(path.join(repo, 'public/icons/one.svg'), '<svg/>');
  fs.writeFileSync(path.join(repo, 'public/notifications-sw.js'), '');
  fs.writeFileSync(path.join(repo, 'public/.private'), 'private');
  fs.writeFileSync(path.join(repo, 'secret.txt'), 'secret');
  const site = createSite(repo, { port: 4224 });
  server = http.createServer((request, response) => void site.answer(request, response, new URL(request.url!, 'http://localhost').pathname));
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => { server.close(); fs.rmSync(repo, { recursive: true, force: true }); });

const ask = (pathname: string, init?: RequestInit) => fetch(base + pathname, { redirect: 'manual', ...init });
/** An address exactly as it's written. `fetch` tidies `..` away. */
const askRaw = (target: string) => new Promise<http.IncomingMessage>((resolve, reject) => {
  http.get({ host: '127.0.0.1', port: Number(new URL(base).port), path: target }, response => { response.resume(); resolve(response); }).on('error', reject);
});

describe('which part answers', () => {
  it('sends the API, a page, and a file each to its own', async () => {
    expect(await (await ask('/api/anything')).text()).toBe('api');
    expect(await (await ask('/notes')).text()).toBe('notes');
    const icon = await ask('/icons/one.svg');
    expect([icon.headers.get('content-type'), await icon.text()]).toEqual(['image/svg+xml', '<svg/>']);
  });

  it('keeps one address for each thing', async () => {
    for (const [asked, answer] of [['/notes/', '/notes'], ['/notes/?q=1', '/notes?q=1'], ['/api/anything/', '/api/anything'], ['/icons//one.svg', '/icons/one.svg']]) {
      const moved = await ask(asked);
      expect([moved.status, moved.headers.get('location')], asked).toEqual([308, answer]);
    }
  });

  // `//elsewhere.example` in a link would be another site.
  it('never sends someone to another site', async () => {
    const moved = await askRaw('/.//elsewhere.example/');
    expect([moved.statusCode, moved.headers.location]).toEqual([308, '/elsewhere.example']);
  });

  it('says what the app is called, for adding it to a home screen', async () => {
    const answer = await ask('/manifest.webmanifest');
    expect(answer.headers.get('content-type')).toBe('application/manifest+json');
    expect(await answer.json()).toMatchObject({ start_url: '/', display: 'standalone' });
  });
});

describe('files', () => {
  it('compresses what gets smaller, and sends part of one when asked', async () => {
    const whole = await ask('/words.txt', { headers: { 'accept-encoding': 'gzip' } });
    expect(whole.headers.get('content-encoding')).toBe('gzip');
    expect(await whole.text()).toHaveLength(10_000);
    const part = await ask('/words.txt', { headers: { range: 'bytes=0-3', 'accept-encoding': 'identity' } });
    expect([part.status, await part.text()]).toEqual([206, 'word']);
  });

  it('always sends the newest notification worker', async () => {
    const worker = await ask('/notifications-sw.js');
    expect(worker.headers.get('cache-control')).toBe('no-cache, no-store, must-revalidate');
    expect(worker.headers.get('content-security-policy')).toContain("default-src 'self'");
  });

  it('sends nothing from outside the folder, or hidden in it', async () => {
    for (const target of ['/../secret.txt', '/%2e%2e/secret.txt', '/..%2fsecret.txt', '/icons/..%2f..%2fsecret.txt', '/.private', '/icons']) expect((await askRaw(target)).statusCode, target).toBe(404);
  });
});

it('has a page of its own for an address with nothing at it', async () => {
  const missing = await ask('/nowhere');
  expect([missing.status, missing.headers.get('cache-control')]).toEqual([404, 'no-store']);
  expect(await missing.text()).toContain('Page not found');
  expect((await ask('/nowhere', { method: 'POST' })).status).toBe(405);
});
