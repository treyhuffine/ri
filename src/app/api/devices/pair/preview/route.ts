/**
 * POST { code }: which Ri a pairing link leads to and the device it signs in,
 * without using it. The desktop app and `ri connect` show this first.
 */
import { pairingRoute } from '@/lib/devices/pairing-http';
import { previewPairing } from '@/lib/devices/pairing';

export const runtime = 'nodejs';

export function POST(request: Request) {
  return pairingRoute(request, previewPairing);
}
