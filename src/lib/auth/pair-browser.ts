/** Signing this browser in with a pairing link's code. */
import { ApiError } from '@/lib/api/client';
import { PAIR_REDEEM_PATH } from '@/lib/devices/pairing-link';

const redeeming = new Map<string, Promise<string>>();

/**
 * Exchange a pairing link's code for this browser's key. A code works once,
 * so asking again while the first request is out waits for its answer rather
 * than spending the code twice. Throws `ApiError` with the reason when the
 * link can't be used, and the network's own error when Ri wasn't reached.
 */
export function redeemPairingCode(code: string): Promise<string> {
  const pending = redeeming.get(code);
  if (pending) return pending;
  const redeemed = (async () => {
    const res = await fetch(PAIR_REDEEM_PATH, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ code }),
    });
    const body = (await res.json().catch(() => null)) as { token?: string } | null;
    if (!res.ok || !body?.token) throw new ApiError(res.status, body, PAIR_REDEEM_PATH);
    return body.token;
  })();
  redeeming.set(code, redeemed);
  // A request that never arrived can be tried again with the same code.
  redeemed.catch(() => redeeming.delete(code));
  return redeemed;
}
