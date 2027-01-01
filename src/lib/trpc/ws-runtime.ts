import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import type { AnyRouter } from '@trpc/server';
import { SPACE_ID_PATTERN } from '@/lib/spaces/document';

/** Published as the Home starts, for the HTTP server to hand sockets to. */
export interface WebSocketRuntime {
  upgrade(request: IncomingMessage, socket: Duplex, head: Buffer): void;
  close(): Promise<void>;
}
declare global { var __riTRPCWebSocket: WebSocketRuntime | undefined; }
declare global { var __riTRPCRouter: AnyRouter | undefined; }
export const TRPC_WS_PATH = '/api/trpc/ws';
export function spaceWebSocketId(pathname: string): string | null {
  const id = /^\/api\/space\/([^/]+)\/trpc\/ws$/.exec(pathname)?.[1];
  return id && SPACE_ID_PATTERN.test(id) ? id : null;
}
export function isWebSocketPath(pathname: string) { return pathname === TRPC_WS_PATH || spaceWebSocketId(pathname) !== null; }

export function hasWebSocketRuntime(): boolean {
  return process.env.RI_TRPC_WS_DISABLED !== '1' && globalThis.__riTRPCWebSocket !== undefined;
}

/** HTTP route hot reload publishes the newest router. Existing sockets read
 * its definition on each procedure, rather than retaining removed schemas. */
export function publishApplicationRouter(router: AnyRouter): void {
  globalThis.__riTRPCRouter = router;
}
export function liveApplicationRouter<T extends AnyRouter>(fallback: T): T {
  return new Proxy(fallback, { get: (target, key) => Reflect.get(globalThis.__riTRPCRouter ?? target, key) });
}
