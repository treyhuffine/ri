/**
 * Health + reachability probe. Public, CORS-enabled.
 *
 * Used by:
 *   • CLI `probeHealth` — confirms our app is the thing listening on a port
 *     so `ri pair` / `ri start` don't print URLs for a foreign process.
 *   • Web UI "Test connection" — called cross-origin on the user's remote
 *     base URL to confirm it routes back to a Ri server.
 *
 * Response body is intentionally minimal ({ ok, app, port }) — nothing an
 * unauthenticated caller couldn't infer from a 401 or port scan, so it's
 * safe to expose without auth. Auth bypass is wired in `src/proxy.ts`.
 */

import { APP_SHORT_ID } from '@/constants/app';
import { getRunningPort } from '@/lib/auth/port';
import { hasWebSocketRuntime } from '@/lib/trpc/ws-runtime';

export const runtime = 'nodejs';

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
  'Access-Control-Allow-Headers': '*',
  'Cache-Control': 'no-store',
} as const;

export function GET() {
  // A launcher can't accept a server without live updates as healthy, since
  // terminals and voice need them. Unless they were turned off on purpose.
  const ready = process.env.RI_TRPC_WS_HOST !== '1'
    || process.env.RI_TRPC_WS_DISABLED === '1'
    || hasWebSocketRuntime();
  return Response.json(
    { ok: ready, app: APP_SHORT_ID, port: getRunningPort(), ...(!ready && { error: 'websocket_unavailable' }) },
    { status: ready ? 200 : 503, headers: CORS_HEADERS },
  );
}

export function OPTIONS() {
  return new Response(null, { status: 204, headers: CORS_HEADERS });
}
