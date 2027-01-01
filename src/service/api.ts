/**
 * The Home's API. Hono takes a request to the file in `src/app` that answers
 * its address (`api-routes.ts`), past the sign-in rules (`src/proxy.ts`).
 *
 * A file exports a function for each method it takes, given the request and
 * the address's own parts: `src/app/api/tasks/[id]/route.ts` gets `{ id }`.
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { getRequestListener } from '@hono/node-server';
import { Hono } from 'hono';
import { proxy } from '@/proxy';
import { API_ROUTES } from './api-routes';

const METHODS = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'] as const;
type Method = (typeof METHODS)[number];
type Params = Record<string, string | string[]>;

/** Written as methods, so a file can name the parts its own address has. */
export interface RouteModule {
  GET?(request: Request, context: { params: Promise<Params> }): Response | Promise<Response>;
  HEAD?(request: Request, context: { params: Promise<Params> }): Response | Promise<Response>;
  POST?(request: Request, context: { params: Promise<Params> }): Response | Promise<Response>;
  PUT?(request: Request, context: { params: Promise<Params> }): Response | Promise<Response>;
  PATCH?(request: Request, context: { params: Promise<Params> }): Response | Promise<Response>;
  DELETE?(request: Request, context: { params: Promise<Params> }): Response | Promise<Response>;
  OPTIONS?(request: Request, context: { params: Promise<Params> }): Response | Promise<Response>;
}

/** Attachments go up to 50 MiB. Nothing sends more, and no one else may either. */
const LARGEST_BODY = 51 * 1024 * 1024;

const REST = /^\[\[?\.\.\.(.+?)\]?\]$/;

/** The address as Hono writes it: `/api/tasks/:id`. */
function pattern(address: string): string {
  return address.split('/').map(part => part.startsWith('[[...') ? '*' : REST.test(part) ? ':rest{.+}' : part.replace(/^\[(.+)\]$/, ':$1')).join('/');
}

/** The address's own parts, each decoded once, so a `%2F` in a name stays in it. */
function paramsOf(address: string, pathname: string): Params {
  const asked = pathname.split('/');
  const params: Params = {};
  for (const [index, part] of address.split('/').entries()) {
    const rest = REST.exec(part)?.[1];
    if (rest) { if (asked.length > index) params[rest] = asked.slice(index).map(decodeURIComponent); }
    else if (part.startsWith('[')) params[part.slice(1, -1)] = decodeURIComponent(asked[index]);
  }
  return params;
}

async function answer(request: Request, address: string, route: RouteModule): Promise<Response> {
  let params: Params;
  try { params = paramsOf(address, new URL(request.url).pathname); }
  catch { return new Response(null, { status: 400 }); }
  const method = request.method as Method;
  const handler = route[method];
  if (handler) return handler.call(route, request, { params: Promise.resolve(params) });
  if (method === 'HEAD' && route.GET) {
    const read = await route.GET(request, { params: Promise.resolve(params) });
    await read.body?.cancel();
    return new Response(null, read);
  }
  const allowed = METHODS.filter(name => route[name] || name === 'OPTIONS' || (name === 'HEAD' && route.GET)).sort().join(', ');
  return new Response(null, { status: method === 'OPTIONS' ? 204 : 405, headers: { Allow: allowed } });
}

// The address as it was written, which is what the sign-in rules read. Hono's own
// would take `/api/%74asks` for `/api/tasks`.
const app = new Hono({ getPath: request => new URL(request.url).pathname });

app.use('/api/*', async (context, next) => {
  const gate = proxy(context.req.raw);
  if (gate instanceof Response) return gate;
  context.req.raw = new Request(context.req.raw, { headers: gate });
  await next();
});
for (const [address, load] of API_ROUTES) app.all(pattern(address), async context => answer(context.req.raw, address, await load()));
app.notFound(() => Response.json({ error: 'not found' }, { status: 404 }));
app.onError((error, { req }) => {
  console.error(`[api] ${req.method} ${req.path} failed`, error);
  return new Response(null, { status: 500 });
});

/** The API's answer to one request, without a server. */
export const fetchApi = (request: Request): Response | Promise<Response> => app.fetch(request);

export const isApiPath = (pathname: string) => pathname.startsWith('/api/') || pathname.startsWith('/.well-known/');

/** Stops a body that goes past the limit. Most routes read all of one before they look at it. */
function limited(body: ReadableStream<Uint8Array>): ReadableStream<Uint8Array> {
  let taken = 0;
  return body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      taken += chunk.byteLength;
      if (taken > LARGEST_BODY) controller.error(new Error('The request body is too large'));
      else controller.enqueue(chunk);
    },
  }));
}

/**
 * Answers over Node's HTTP. `port` is this server's own, and a request is
 * addressed to it by that, whatever name the person's browser used. The
 * `Host` header still says which (`src/lib/oauth/issuer.ts`).
 */
export function createApiListener(port: number): (request: IncomingMessage, response: ServerResponse) => Promise<void> {
  return getRequestListener(request => {
    const { pathname, search } = new URL(request.url);
    const secure = request.headers.get('x-forwarded-proto')?.includes('https');
    const body = request.method === 'GET' || request.method === 'HEAD' ? null : request.body;
    // The adapter's request reads like one, but isn't one to everything that takes a Request.
    return fetchApi(new Request(`${secure ? 'https' : 'http'}://localhost:${port}${pathname}${search}`, {
      method: request.method, headers: request.headers, signal: request.signal, ...(body ? { body: limited(body), duplex: 'half' } : {}),
    }));
  }, { overrideGlobalObjects: false, hostname: 'localhost' }) as (request: IncomingMessage, response: ServerResponse) => Promise<void>;
}
