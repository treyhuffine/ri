import { getRequestKey } from '@/lib/auth/request-key';
import { DeviceFoldError, foldDevice, previewDeviceFold } from '@/lib/devices/fold';
import { listDeviceViews } from '@/lib/devices/views';
import { reply, searchParams, type OperationContext } from '@/lib/server/operation';
import { z as rpcZ } from 'zod/v4';

/**
 * "Same computer as…" (docs/multi-device-spec.md, item 2). GET previews
 * folding this entry into the computer `into` names: what moves, and why it
 * can't be done when it can't. POST does it.
 */
export async function GET(rpcInput: rpcZ.infer<typeof GETInput>, _request: OperationContext) {
  const { id } = rpcInput.params;
  const into = searchParams(rpcInput.query).get('into');
  if (!into) return reply({ error: 'invalid_params', message: 'Pick the computer it is.' }, { status: 400 });
  try {
    return reply(previewDeviceFold(id, into));
  } catch (err) {
    if (err instanceof DeviceFoldError) return reply({ error: 'not_found', message: err.message }, { status: 404 });
    throw err;
  }
}

export async function POST(rpcInput: rpcZ.infer<typeof POSTInput>, request: OperationContext) {
  const { id } = rpcInput.params;
  try {
    const result = foldDevice(id, rpcInput.body.into);
    const devices = await listDeviceViews({ callerKeyId: getRequestKey(request.headers)?.apiKeyId ?? null });
    return reply({ ...result, devices });
  } catch (err) {
    if (err instanceof DeviceFoldError) return reply({ error: 'conflict', message: err.message }, { status: 409 });
    throw err;
  }
}

export const GETInput = rpcZ.object({ params: rpcZ.object({ "id": rpcZ.string().min(1) }).strict(), query: rpcZ.object({ "into": rpcZ.string().optional() }).strict().optional() }).strict();
export const POSTInput = rpcZ.object({ params: rpcZ.object({ "id": rpcZ.string().min(1) }).strict(), body: rpcZ.object({ "into": rpcZ.string().min(1) }).strict() }).strict();
