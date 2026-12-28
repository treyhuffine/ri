import { getRequestKey } from '@/lib/auth/request-key';
import { sessionAuthority, executionOperationFailure } from '@/lib/workspaces/access';
import { reply, type OperationContext } from '@/lib/server/operation';
import { z as rpcZ } from 'zod/v4';
/**
 * What one message in this chat shared for `@scratchpad`: the copy kept when
 * the person sent or queued it (docs/scratchpad.md, "A workstream's pad").
 * The transcript's scratchpad chip shows this, so the person sees what the
 * agent saw rather than the pad as it is now. `{ body: null }` when the
 * message shared none.
 */
import { getChatSession, sharedScratchpadFor } from '@/lib/db/queries';

export async function GET(rpcInput: rpcZ.infer<typeof GETInput>, request: OperationContext) {
  try {
    const { id } = rpcInput.params;
    sessionAuthority(getRequestKey(request.headers), id, 'read');
    if (!getChatSession(id)) return reply({ error: 'Session not found' }, { status: 404 });
    return reply({ body: sharedScratchpadFor(rpcInput.query.messageId, id) ?? null });
  } catch (err) {
    const denied = executionOperationFailure(err);
    if (denied) return denied;
    console.error('[GET /api/sessions/:id/shared-scratchpad]', err);
    return reply({ error: String(err) }, { status: 500 });
  }
}

export const GETInput = rpcZ.object({ params: rpcZ.object({ "id": rpcZ.string().min(1) }).strict(), query: rpcZ.object({ "messageId": rpcZ.string().min(1).max(100) }).strict() }).strict();
