import { getDevice } from '@/lib/db/queries';
import { reply, type OperationContext } from '@/lib/server/operation';
import { planAgentsOn } from '@/lib/setups/plan-on-device';
import { SetupUnavailableError } from '@/lib/setups/set-up-agent';
import { z as rpcZ } from 'zod/v4';

/**
 * What setting every agent up on this computer would do
 * (docs/multi-device-spec.md, item 3), for one dialog to do it together.
 * Applying is each agent's own setup (`/workspaces/:id/setups`).
 */
export async function GET(rpcInput: rpcZ.infer<typeof GETInput>, _request: OperationContext) {
  const { id } = rpcInput.params;
  const device = getDevice(id);
  if (!device || device.status !== 'active') return reply({ error: 'not_found', message: 'No such computer.' }, { status: 404 });
  try {
    return reply(await planAgentsOn(id));
  } catch (err) {
    if (err instanceof SetupUnavailableError) return reply({ error: 'unavailable', message: err.message }, { status: 409 });
    throw err;
  }
}

export const GETInput = rpcZ.object({ params: rpcZ.object({ "id": rpcZ.string().min(1) }).strict() }).strict();
