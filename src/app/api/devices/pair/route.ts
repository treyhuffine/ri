/**
 * POST { code }: exchange a pairing link's code for this device's key. The
 * code is the only credential this route takes: the proxy lets it through
 * without a key, since a device being paired has none yet. It works once.
 */
import { pairingRoute } from '@/lib/devices/pairing-http';
import { redeemPairing } from '@/lib/devices/pairing';

export const runtime = 'nodejs';

export function POST(request: Request) {
  return pairingRoute(request, redeemPairing, 201);
}
