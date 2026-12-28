import { homeSettingsAdmission } from '@/lib/home/settings-authority';
import { executionOperationFailure } from '@/lib/workspaces/access';
import { readHarnessAuthentication, type HarnessAuthentication } from '@/lib/harness/authentication';
import { reply, type OperationContext } from '@/lib/server/operation';
import { z as rpcZ } from 'zod/v4';

export type HarnessAuthResponse = HarnessAuthentication;

/** Auth polling never probes capabilities or discovers a model catalog. */
export async function POST(input: rpcZ.infer<typeof POSTInput>, request: OperationContext) {
  const denied = homeSettingsAdmission(request.headers, 'read');
  if (denied) return denied;
  try {
    return reply(await readHarnessAuthentication(input.body.harness, input.body));
  } catch (error) {
    const denied = executionOperationFailure(error);
    if (denied) return denied;
    return reply({ error: 'Could not check harness authentication' }, { status: 500 });
  }
}
export const POSTInput = rpcZ.object({ body: rpcZ.object({
  harness: rpcZ.enum(['claude', 'codex', 'cursor', 'opencode', 'antigravity']),
  fresh: rpcZ.boolean().optional(), recheckDisconnected: rpcZ.boolean().optional(),
}).strict() }).strict();
