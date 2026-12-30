import { getRequestKey } from '@/lib/auth/request-key';
import { sessionAuthority, executionOperationFailure } from '@/lib/workspaces/access';
import { lastAgentReply } from '@/lib/db/queries';
import { openHandoffOf } from '@/lib/work-results/queries';
import { messagePreview } from '@/lib/utils/message-preview';
import { reply, type OperationContext } from '@/lib/server/operation';
import { z as rpcZ } from 'zod/v4';

/** Enough of the agent's last words to know what they say. The card clamps them to a few lines. */
const REPLY_LENGTH = 360;
const MAX_PICTURES = 3;

/**
 * What a chat's card on Board shows beyond its list row, so a short answer
 * can be given without opening the chat (docs/board-trial.md): the start of
 * what its agent said last, and, while its handoff is still open, the next
 * step or the options to choose from, and its pictures.
 *
 * Read per card as it comes near the screen. Every read here seeks an index.
 */
export async function GET(rpcInput: rpcZ.infer<typeof GETInput>, request: OperationContext) {
  try {
    const { id } = rpcInput.params;
    sessionAuthority(getRequestKey(request.headers), id, 'read');
    const handoff = openHandoffOf(id);
    const { nextStep, decision } = handoff?.walkthrough ?? {};
    return reply({
      lastReply: messagePreview(lastAgentReply(id), REPLY_LENGTH),
      nextStep: decision ? null : nextStep ?? null,
      decision: decision ?? null,
      pictures: (handoff?.attachments ?? []).filter((file) => file.mimeType.startsWith('image/')).slice(0, MAX_PICTURES),
    });
  } catch (err) {
    const denied = executionOperationFailure(err);
    if (denied) return denied;
    console.error('[sessions.boardCardGet]', err);
    return reply({ error: String(err) }, { status: 500 });
  }
}

export const GETInput = rpcZ.object({ params: rpcZ.object({ id: rpcZ.string().min(1) }).strict() }).strict();
