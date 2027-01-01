import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { API_ROUTES_FILE, apiRoutesSource, byPrecedence } from '../../scripts/api-routes';
import type { RouteModule } from './api';

type Asked = { params: Promise<Record<string, string | string[]>> };
const echo = (name: string): RouteModule => ({ GET: async (_request: Request, { params }: Asked) => Response.json({ name, params: await params }) });
const seen = vi.hoisted(() => ({ body: null as string | null, aborted: false, finish: () => {} }));

// The rules for who gets in are `proxy.test.ts`'s. Here it's what happens to what they say.
vi.mock('@/proxy', () => ({
  proxy: (request: Request) => {
    if (request.headers.has('x-stranger')) return Response.json({ error: 'unauthorized' }, { status: 401 });
    const headers = new Headers(request.headers);
    headers.set('x-caller', 'owner');
    return headers;
  },
}));
vi.mock('./api-routes', () => ({
  // In the order `pnpm api:routes` writes them.
  API_ROUTES: ([
    ['/.well-known/about', echo('about')],
    ['/api/files/[...path]', echo('files')],
    ['/api/help/[[...page]]', echo('help')],
    ['/api/tasks/today', echo('today')],
    ['/api/tasks/[id]', { ...echo('task'), PATCH: async (request: Request) => Response.json({ body: await request.json(), caller: request.headers.get('x-caller') }) }],
    ['/api/tasks/[id]/notes/[note]', echo('note')],
    ['/api/choices', { ...echo('choices'), HEAD: () => new Response(null, { headers: { 'x-own': 'head' } }), OPTIONS: () => new Response(null, { status: 204, headers: { 'x-own': 'options' } }) }],
    ['/api/broken', { GET: () => { throw new Error('the reason'); } }],
    ['/api/echo', { POST: async (request: Request) => { seen.body = null; seen.body = await request.text(); return new Response(String(seen.body.length)); } }],
    ['/api/cookies', { GET: () => { const headers = new Headers(); headers.append('Set-Cookie', 'a=1'); headers.append('Set-Cookie', 'b=2'); return new Response(null, { headers }); } }],
    ['/api/address', { GET: (request: Request) => Response.json({ url: request.url, host: request.headers.get('host'), isRequest: request instanceof Request }) }],
    ['/api/live', { GET: (request: Request) => {
      request.signal.addEventListener('abort', () => { seen.aborted = true; });
      return new Response(new ReadableStream({ start(controller) { controller.enqueue(new TextEncoder().encode('first')); seen.finish = () => controller.close(); } }));
    } }],
  ] as [string, RouteModule][]).map(([address, route]) => [address, async () => route]),
}));
const { createApiListener, fetchApi } = await import('./api');

const ask = (pathname: string, init?: RequestInit) => fetchApi(new Request(`http://localhost${pathname}`, init));

describe('the list of routes', () => {
  it('is what the folders say. Run pnpm api:routes if this fails', () => {
    expect(fs.readFileSync(API_ROUTES_FILE, 'utf8')).toBe(apiRoutesSource());
  });

  it('puts a name before any one part, and that before several', () => {
    expect(['/api/a/[...rest]', '/api/a/[id]/b', '/api/a/b', '/api/a/[[...rest]]', '/api/a/[id]', '/api/a'].sort(byPrecedence))
      .toEqual(['/api/a', '/api/a/b', '/api/a/[id]', '/api/a/[id]/b', '/api/a/[...rest]', '/api/a/[[...rest]]']);
  });
});

describe('finding the file that answers', () => {
  it.each([
    ['/api/tasks/today', 'today', {}],
    ['/api/tasks/7', 'task', { id: '7' }],
    ['/api/tasks/7/notes/9', 'note', { id: '7', note: '9' }],
    ['/api/tasks/a%2Fb%20c', 'task', { id: 'a/b c' }],
    ['/api/files/one/two%2Fthree', 'files', { path: ['one', 'two/three'] }],
    ['/api/help', 'help', {}],
    ['/api/help/start/here', 'help', { page: ['start', 'here'] }],
    ['/.well-known/about', 'about', {}],
  ])('%s', async (pathname, name, params) => {
    expect(await (await ask(pathname)).json()).toEqual({ name, params });
  });

  it('says so when there is none', async () => {
    // The last is `/api/tasks/7` in disguise, which the sign-in rules wouldn't know it as.
    for (const pathname of ['/api/nothing', '/api/tasks', '/api/files', '/api/tasks/7/other', '/api/%74asks/7']) expect((await ask(pathname)).status, pathname).toBe(404);
  });

  it('refuses an address that isn’t written properly', async () => {
    expect((await ask('/api/tasks/%E0%A4%A')).status).toBe(400);
  });
});

describe('the method', () => {
  it('answers HEAD from GET, without the body', async () => {
    const answer = await ask('/api/tasks/7', { method: 'HEAD' });
    expect([answer.status, answer.headers.get('content-type'), await answer.text()]).toEqual([200, 'application/json', '']);
  });

  it('says which ones a file takes', async () => {
    const refused = await ask('/api/tasks/7', { method: 'DELETE' });
    expect([refused.status, refused.headers.get('allow')]).toEqual([405, 'GET, HEAD, OPTIONS, PATCH']);
    const options = await ask('/api/tasks/7', { method: 'OPTIONS' });
    expect([options.status, options.headers.get('allow')]).toEqual([204, 'GET, HEAD, OPTIONS, PATCH']);
  });

  it('leaves HEAD and OPTIONS to a file that has its own', async () => {
    expect((await ask('/api/choices', { method: 'HEAD' })).headers.get('x-own')).toBe('head');
    expect((await ask('/api/choices', { method: 'OPTIONS' })).headers.get('x-own')).toBe('options');
  });
});

describe('the sign-in rules', () => {
  it('stop a request before its file', async () => {
    const answer = await ask('/api/tasks/7', { headers: { 'x-stranger': '1' } });
    expect([answer.status, await answer.json()]).toEqual([401, { error: 'unauthorized' }]);
    expect((await ask('/api/nothing', { headers: { 'x-stranger': '1' } })).status).toBe(401);
  });

  it('tell the file who is asking, and the body still gets there', async () => {
    const answer = await ask('/api/tasks/7', { method: 'PATCH', body: JSON.stringify({ title: 'New' }), headers: { 'content-type': 'application/json', 'x-caller': 'forged' } });
    expect(await answer.json()).toEqual({ body: { title: 'New' }, caller: 'owner' });
  });

  it('don’t apply to what anyone may read', async () => {
    expect((await ask('/.well-known/about', { headers: { 'x-stranger': '1' } })).status).toBe(200);
  });
});

it('keeps what went wrong in the log', async () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  const answer = await ask('/api/broken');
  expect([answer.status, await answer.text()]).toEqual([500, '']);
  expect(log).toHaveBeenCalledWith('[api] GET /api/broken failed', expect.objectContaining({ message: 'the reason' }));
  log.mockRestore();
});

describe('over HTTP', () => {
  let server: http.Server | undefined;
  afterEach(() => { server?.closeAllConnections(); server?.close(); });
  async function listen(): Promise<string> {
    server = http.createServer((request, response) => void createApiListener(4224)(request, response));
    await new Promise<void>(resolve => server!.listen(0, '127.0.0.1', resolve));
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }

  it('sends each cookie on its own line', async () => {
    expect((await fetch(`${await listen()}/api/cookies`)).headers.getSetCookie()).toEqual(['a=1', 'b=2']);
  });

  it('addresses a request to this server, and keeps the name the browser used', async () => {
    const base = await listen();
    expect(await (await fetch(`${base}/api/address?q=1`)).json()).toEqual({ url: 'http://localhost:4224/api/address?q=1', host: new URL(base).host, isRequest: true });
    expect((await (await fetch(`${base}/api/address`, { headers: { 'x-forwarded-proto': 'https' } })).json()).url).toBe('https://localhost:4224/api/address');
  });

  it('sends a stream as it’s made, and says when the reader leaves', async () => {
    const base = await listen();
    const leave = new AbortController();
    seen.aborted = false;
    const reader = (await fetch(`${base}/api/live`, { signal: leave.signal })).body!.getReader();
    // The route hasn't finished, and won't until it's told to.
    expect(new TextDecoder().decode((await reader.read()).value)).toBe('first');
    leave.abort();
    await vi.waitFor(() => expect(seen.aborted).toBe(true));
  });

  it('takes an attachment of the largest size, and stops one that goes past it', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const base = await listen();
    const send = (megabytes: number) => fetch(`${base}/api/echo`, { method: 'POST', body: 'x'.repeat(megabytes * 1024 * 1024) }).then(answer => answer.status, () => 'closed');
    expect(await send(50)).toBe(200);
    expect(seen.body).toHaveLength(50 * 1024 * 1024);
    expect(await send(52)).not.toBe(200);
    expect(seen.body).toBeNull();
    log.mockRestore();
  });
});
