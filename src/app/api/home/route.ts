/**
 * GET /api/home: which home this is, and the device it runs on.
 *
 * A device connecting to a home reads this after pairing to learn the
 * home's stable id, which it keeps alongside the address (docs/homes-spec.md
 * §3.1). The id is what survives an address change. The proxy only lets
 * requests through to an active home, so this always describes one.
 */

import { homeSummary } from '@/lib/home/identity';

export const runtime = 'nodejs';

export function GET() {
  try {
    return Response.json(homeSummary());
  } catch (err) {
    console.error('[GET /api/home]', err);
    return Response.json({ error: 'home_not_active', message: err instanceof Error ? err.message : String(err) }, { status: 503 });
  }
}
