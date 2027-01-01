/**
 * Everything this server answers, once `http-server.ts` lets a request in: the
 * API (`api.ts`), Ri's screens (`interface.ts`), and the files in `public/`.
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';
import type { Duplex } from 'node:stream';
import compression from 'compression';
import send from 'send';
import { createApiListener, isApiPath } from './api';
import { createInterfaceHandler } from './interface';
import { missingPage } from './interface-page';
import { webAppManifest } from './web-app-manifest';

/** The worker that shows notifications is always the newest, and only ever runs Ri's own code. */
const NOTIFICATION_WORKER_HEADERS = {
  'Cache-Control': 'no-cache, no-store, must-revalidate',
  'X-Content-Type-Options': 'nosniff',
  'Content-Security-Policy': "default-src 'self'; script-src 'self'; connect-src 'self'",
};

const compress = compression();

/** A file in `public/`, or nothing when there's none by that name. */
function sendPublic(request: IncomingMessage, response: ServerResponse, folder: string, pathname: string): Promise<boolean> {
  return new Promise((resolve, reject) => {
    const none = () => resolve(false);
    const file = send(request, pathname, { root: folder, index: false })
      .on('directory', none)
      .on('error', (error: NodeJS.ErrnoException & { status?: number }) => (error.status === 404 || error.status === 403 ? none() : reject(error)))
      .on('headers', () => { if (pathname === '/notifications-sw.js') for (const [name, value] of Object.entries(NOTIFICATION_WORKER_HEADERS)) response.setHeader(name, value); });
    response.on('close', () => resolve(true));
    compress(request as Parameters<typeof compress>[0], response as Parameters<typeof compress>[1], () => file.pipe(response));
  });
}

export interface Site {
  answer(request: IncomingMessage, response: ServerResponse, pathname: string): Promise<void>;
  /** Takes a connection that isn't the app's own, or says it isn't one of ours. */
  connect(request: IncomingMessage, socket: Duplex, head: Buffer, pathname: string): boolean;
}

export function createSite(repo: string, { port, development = false }: { port: number; development?: boolean }): Site {
  const api = createApiListener(port);
  const interfaces = createInterfaceHandler(repo, { development });
  const folder = path.join(/* turbopackIgnore: true */ repo, 'public');
  return {
    async answer(request, response, pathname) {
      // One address for each thing, so `/notes/` and `//notes` are `/notes`.
      const plain = pathname.replace(/\/{2,}/g, '/').replace(/(.)\/$/, '$1');
      if (plain !== pathname) {
        response.writeHead(308, { Location: plain + new URL(request.url!, 'http://localhost').search }).end();
        return;
      }
      if (isApiPath(pathname)) return api(request, response);
      if (await interfaces.answer(request, response, pathname)) return;
      if (request.method !== 'GET' && request.method !== 'HEAD') { response.writeHead(405, { Allow: 'GET, HEAD' }).end(); return; }
      if (pathname === '/manifest.webmanifest') {
        response.writeHead(200, { 'Content-Type': 'application/manifest+json', 'Cache-Control': 'public, max-age=0, must-revalidate' });
        response.end(request.method === 'HEAD' ? undefined : JSON.stringify(webAppManifest));
        return;
      }
      if (await sendPublic(request, response, folder, pathname)) return;
      response.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      response.end(request.method === 'HEAD' ? undefined : missingPage());
    },
    connect: interfaces.connect,
  };
}
