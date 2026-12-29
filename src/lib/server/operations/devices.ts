import { legacySchema } from '@/lib/server/inputs';
import { reply, searchParams, type OperationContext } from '@/lib/server/operation';
import { z as rpcZ } from 'zod/v4';
/**
 * This home's devices (docs/homes-spec.md §5.1): GET lists each device once,
 * with whether it runs agents and the keys it signs in with. POST pairs a
 * new one: a link that works once, or a script's key (lib/devices/pairing.ts).
 */

import { deviceKindFromUserAgent } from '@/lib/auth/device-kind';
import { getRequestKey } from '@/lib/auth/request-key';
import { DEVICE_KINDS } from '@/lib/db/schema';
import { startPairing } from '@/lib/devices/pairing';
import { listDeviceViews } from '@/lib/devices/views';
import { z } from 'zod';

// Compressed when the body is JSON and over ~1KiB; a streamed or
// non-JSON response passes through untouched. See lib/api/compression.ts.

export async function GET(rpcInput: rpcZ.infer<typeof GETInput>, request: OperationContext) {
  const includeRevoked = searchParams(rpcInput.query).get('includeRevoked') === '1';
  const callerKeyId = getRequestKey(request.headers)?.apiKeyId ?? null;
  return reply(await listDeviceViews({ includeRevoked, callerKeyId }));
}

// Strict, so a caller asking for something a pairing doesn't have, like the
// expiry keys once took, is told so instead of getting a key that never ends.
const pairBody = z.object({
  name: z.string().trim().min(1, 'Name the device.').max(80),
  kind: z.enum(DEVICE_KINDS).optional(),
  description: z.string().max(500).nullish(),
}).strict();

export async function POST(rpcInput: rpcZ.infer<typeof POSTInput>, request: OperationContext) {
  const parsed = pairBody.safeParse(rpcInput.body);
  if (!parsed.success) {
    return reply({ error: 'invalid_params', message: parsed.error.issues[0]?.message }, { status: 400 });
  }
  const { name, kind, description } = parsed.data;
  // The client builds the link from the code and the base URLs it knows: no
  // need to return one here.
  return reply(
    startPairing(
      { name, kind: kind ?? deviceKindFromUserAgent(request.headers.get('user-agent')), description },
      getRequestKey(request.headers)?.apiKeyId ?? null,
    ),
    { status: 201 },
  );
}

export const GETInput = rpcZ.object({ query: rpcZ.object({ "includeRevoked": rpcZ.string().optional() }).strict().optional() }).strict().default({});
export const POSTInput = rpcZ.object({ query: rpcZ.object({ "user-agent": rpcZ.string().optional() }).strict().optional(), body: legacySchema(pairBody) }).strict();
