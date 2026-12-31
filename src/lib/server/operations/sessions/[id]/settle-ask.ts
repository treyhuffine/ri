import { getRequestKey } from '@/lib/auth/request-key';
import { sessionAuthority, executionOperationFailure } from '@/lib/workspaces/access';
import { getChatSession, settleChatTurnStatus } from '@/lib/db/queries';
import { publishSessionLifecycle } from '@/lib/realtime/bus';
import { reply, type OperationContext } from '@/lib/server/operation';
import { z as rpcZ } from 'zod/v4';

/**
 * Settle what a chat asked of the person without a reply: they did it
 * somewhere else, or it no longer matters. `settled: false` takes it back.
 * `at` names the ask they were looking at, so one the agent wrote since stays.
 * Nothing is sent to the agent (docs/chat-status-lines.md).
 */
export async function POST(rpcInput: rpcZ.infer<typeof POSTInput>, request: OperationContext) {
  try {
    const { id } = rpcInput.params;
    const { at, settled } = rpcInput.body;
    sessionAuthority(getRequestKey(request.headers), id, 'send');
    if (!getChatSession(id)) return reply({ error: 'Session not found' }, { status: 404 });
    const turnStatus = settleChatTurnStatus(id, at, settled);
    publishSessionLifecycle(id);
    return reply({ turnStatus });
  } catch (err) {
    const denied = executionOperationFailure(err);
    if (denied) return denied;
    console.error('[sessions.settleAskPost]', err);
    return reply({ error: String(err) }, { status: 500 });
  }
}

export const POSTInput = rpcZ.object({
  params: rpcZ.object({ id: rpcZ.string().min(1) }).strict(),
  body: rpcZ.object({ at: rpcZ.string().min(1), settled: rpcZ.boolean() }).strict(),
}).strict();
