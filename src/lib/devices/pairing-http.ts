/** The two routes a pairing link's code reaches before its device has a key. */
import { z } from 'zod';
import { readLimitedJson, RequestBodyTooLargeError } from '@/lib/api/limited-body';
import { GrantError } from '@/lib/db/queries';
import { codeAlone } from '@/lib/devices/pairing-link';

const body = z.object({ code: z.string().trim().min(1).max(200) });

export async function pairingRoute<T>(request: Request, answer: (code: string) => T, status = 200): Promise<Response> {
  // The answer can hold a key, so nothing on the way may keep it.
  const headers = { 'Cache-Control': 'no-store' };
  try {
    const parsed = body.safeParse(await readLimitedJson(request, 4 * 1024));
    if (!parsed.success) return Response.json({ error: 'invalid_params', message: 'That pairing link has no code.' }, { status: 400, headers });
    return Response.json(answer(codeAlone(parsed.data.code)), { status, headers });
  } catch (err) {
    if (err instanceof GrantError) {
      return Response.json({ error: err.code, message: err.message }, { status: err.code === 'expired' || err.code === 'used' ? 410 : 400, headers });
    }
    if (err instanceof RequestBodyTooLargeError) return Response.json({ error: 'too_large' }, { status: 413, headers });
    if (err instanceof SyntaxError) return Response.json({ error: 'invalid_params', message: 'Send a JSON body.' }, { status: 400, headers });
    throw err;
  }
}
