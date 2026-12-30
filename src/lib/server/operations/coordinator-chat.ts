import { actorFromRequest } from '@/lib/auth/actor';
import { UnsupportedPermissionModeError } from '@/lib/executor/permission-map';
import { HarnessDisabledError } from '@/lib/harness/registry';
import { newMainChatSchema } from '@/lib/server/inputs';
import { reply, type OperationContext } from '@/lib/server/operation';
import { ensureMainChat, MainChatInUseError, parseChatOverride, startNewMainChat } from '@/lib/sessions/main-chat';
import { z as rpcZ } from 'zod/v4';
import { executionOperationFailure } from '@/lib/workspaces/access';

/**
 * The app's main chat: the dashboard's interactive coordinator chat
 * (harness modes). One current chat at a time:
 *   GET  → return it, creating one if none exists ("ensure" semantics).
 *   POST → start fresh: retire the current one (closing its cached harness
 *          process) and create a new one. Used by "New chat", the
 *          composer's provider switch, and mode switches.
 *
 * Only chats with no workspace: an agent's main chat is served by
 * `/api/workspaces/:id/chat`, and scheduled fires belong to the runs
 * surface. Both share `src/lib/sessions/main-chat.ts`.
 */

// Compressed when the body is JSON and over ~1KiB; a streamed or
// non-JSON response passes through untouched. See lib/api/compression.ts.

export async function GET(_rpcInput: rpcZ.infer<typeof GETInput>, _request: OperationContext) {
  try {
    return reply({ session: await ensureMainChat(null) });
  } catch (err) {
    console.error('[GET /api/coordinator-chat]', err);
    return reply({ error: String(err) }, { status: err instanceof HarnessDisabledError || err instanceof UnsupportedPermissionModeError ? 409 : 500 });
  }
}

export async function POST(rpcInput: rpcZ.infer<typeof POSTInput>, _req: OperationContext) {
  if (actorFromRequest(_req.headers).source === 'ai') return reply({ error: 'Use delegate_work to start an agent-created chat. Replacing a main chat or switching its harness requires the user’s action.' }, { status: 403 });
  const body: unknown = rpcInput.body;
  try {
    return reply({ session: await startNewMainChat(null, parseChatOverride(body), { forApp: rpcInput.body.forApp === true, ifEmpty: rpcInput.body.ifEmpty === true, sourceChatId: rpcInput.body.sourceChatId }) });
  } catch (err) {
    const denied = executionOperationFailure(err);
    if (denied) return denied;
    if (err instanceof MainChatInUseError) return reply({ error: err.message, code: err.code }, { status: 409 });
    console.error('[POST /api/coordinator-chat]', err);
    return reply({ error: String(err) }, { status: err instanceof HarnessDisabledError || err instanceof UnsupportedPermissionModeError ? 409 : 500 });
  }
}

export const GETInput = rpcZ.object({}).strict().default({});
export const POSTInput = rpcZ.object({ body: newMainChatSchema.default({}) }).strict();
