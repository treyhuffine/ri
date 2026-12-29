import { reply, type OperationContext } from '@/lib/server/operation';
import { z as rpcZ } from 'zod/v4';
/**
 * A new pairing link for a device already here: a phone that lost its
 * sign-in, another browser on the same computer, or a computer that should
 * connect as the device it already is. A script gets another key. Either is
 * shown once.
 */

import { getRequestKey } from '@/lib/auth/request-key';
import { pairDeviceAgain } from '@/lib/devices/pairing';

export async function POST(rpcInput: rpcZ.infer<typeof POSTInput>, request: OperationContext) {
  const pairing = pairDeviceAgain(rpcInput.params.id, getRequestKey(request.headers)?.apiKeyId ?? null);
  if (!pairing) return reply({ error: 'not_found', message: 'No such device.' }, { status: 404 });
  return reply(pairing, { status: 201 });
}

export const POSTInput = rpcZ.object({ params: rpcZ.object({ "id": rpcZ.string().min(1) }).strict(), body: rpcZ.object({}).strict().default({}) }).strict();
