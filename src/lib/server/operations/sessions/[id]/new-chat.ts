import { mainChatReplacementRefusal } from '@/lib/sessions/home-policy';
import { actorFromRequest } from '@/lib/auth/actor';
import { EFFORT_LEVELS, type EffortLevel } from '@/db/types';
import {
  createExecutionChat,
  deleteChatSessionIfEmpty,
  getChatSessionWithExecution,
  getLastChatEventBySource,
  listExecutionChatIds,
  setExecutionLabel,
} from '@/lib/db/queries';
import { permissionsForNewChat, UnsupportedPermissionModeError } from '@/lib/executor/permission-map';
import { resolveHarnessSelection } from '@/lib/harness/model-discovery';
import { resolveStartSelection } from '@/lib/harness/start-selection';
import { lastingEffort, type ProviderId } from '@/lib/harness/options';
import { HarnessDisabledError, isKnownHarnessId } from '@/lib/harness/registry';
import { splitLegacyUltracode } from '@/lib/harness/ultracode';
import { reply, type OperationContext } from '@/lib/server/operation';
import { z as rpcZ } from 'zod/v4';
import { getRequestKey } from '@/lib/auth/request-key';
import { siblingChatPolicy } from '@/lib/sessions/home-policy';
import type { RequestKey } from '@/lib/auth/request-key';
import type { ChatSessionWithExecution } from '@/db/types';
import { ActionError } from '@/lib/actions/types';
import { eventSession, forkPoint } from '@/lib/forks/service';
import type { ForkedFrom } from '@/lib/forks/types';
import { executionOperationFailure, sessionAuthority } from '@/lib/workspaces/access';

/**
 * Start a fresh chat against the SAME execution as `:id` — a new conversation
 * on the existing worktree/branch/PR, optionally on a different provider. The
 * execution view's "new chat" button and the composer's provider switcher both
 * post here.
 *
 *   POST { providerId?: 'claude'|'codex', model?: string, effort?: EffortLevel }
 *
 * The current chat stays OPEN — parallel chats on one execution are the
 * normal working mode (ask a side question while the main agent runs, fire
 * two independent threads on the same worktree). The chat tab strip is the
 * management surface; closing a conversation is an explicit X there
 * (`POST /:id/close-chat`), never a side effect of opening a new one.
 *
 * `forApp` is a new chat a connected app asked for (`target: "new"`), where
 * its draft goes. An app needs no click to ask, so the execution's newest
 * chat is reused while nobody has written in it, and asking again can't pile
 * up chats.
 *
 * `fork` goes on from an earlier message of this chat, or of one it was itself
 * forked from (docs/forking-chats.md). It keeps the harness, which has the
 * conversation, and takes the rest of the setup like any new chat.
 */
interface ChatOverride {
  providerId?: ProviderId;
  model?: string;
  variant?: string;
  effort?: EffortLevel;
  serviceTier?: string;
  ultracode?: boolean;
}

function parseOverride(src: { providerId?: unknown; model?: unknown; variant?: unknown; effort?: unknown; serviceTier?: unknown; ultracode?: unknown }): ChatOverride {
  const out: ChatOverride = {};
  if (isKnownHarnessId(src.providerId)) out.providerId = src.providerId;
  if (typeof src.model === 'string' && src.model.trim()) out.model = src.model.trim();
  if (typeof src.variant === 'string' && src.variant.trim()) out.variant = src.variant.trim();
  if (typeof src.effort === 'string' && EFFORT_LEVELS.includes(src.effort as EffortLevel)) {
    out.effort = src.effort as EffortLevel;
  }
  if (typeof src.serviceTier === 'string') out.serviceTier = src.serviceTier;
  if (typeof src.ultracode === 'boolean') out.ultracode = src.ultracode;
  return out;
}

/** Where the fork starts, from the chat that has the message: the one on screen, or one whose messages it shows. */
function forkedFrom(key: RequestKey | null, current: ChatSessionWithExecution, input: { eventId: string; edit?: boolean }): ForkedFrom {
  const owner = eventSession(input.eventId);
  const source = owner === current.id ? current : owner ? getChatSessionWithExecution(owner) : null;
  if (!source || source.executionId !== current.executionId) throw new ActionError('not_found', 'That message is no longer here.');
  sessionAuthority(key, source.id, 'read');
  return forkPoint(source, { eventId: input.eventId, edit: input.edit === true });
}

export async function POST(rpcInput: rpcZ.infer<typeof POSTInput>, request: OperationContext) {
  const refusal = mainChatReplacementRefusal(actorFromRequest(request.headers));
  if (refusal) return reply({ error: refusal }, { status: 403 });
  const { id } = rpcInput.params;
  let body: unknown;
  try {
    body = rpcInput.body;
  } catch {
    body = {};
  }
  const override = parseOverride((body ?? {}) as {
    providerId?: unknown;
    model?: unknown;
    variant?: unknown;
    effort?: unknown; serviceTier?: unknown; ultracode?: unknown;
  });

  try {
    const current = getChatSessionWithExecution(id);
    if (!current) return reply({ error: 'Session not found' }, { status: 404 });
    if (!current.executionId) {
      return reply({ error: 'Not an execution chat' }, { status: 400 });
    }
    if (rpcInput.body.forApp === true) {
      const newest = listExecutionChatIds(current.executionId).map(getChatSessionWithExecution)
        .filter((chat) => chat && chat.status === 'active' && chat.surfaceKind !== 'result_review').at(-1);
      if (newest && !getLastChatEventBySource(newest.id, 'user')) return reply({ session: newest });
    }

    const fork = rpcInput.body.fork ? forkedFrom(getRequestKey(request.headers), current, rpcInput.body.fork) : null;
    if (fork && override.providerId && override.providerId !== current.harness) {
      return reply({ error: 'unsupported', message: 'A fork keeps the harness its conversation is in.' }, { status: 409 });
    }

    // Resolve one provider-bound tuple before archiving the current chat. A
    // plain new chat carries its tuple forward, apart from Persistent, which is
    // picked for one chat at a time. A provider switch starts from the
    // destination model + effort supplied by the picker.
    const providerId = override.providerId ?? current.harness;
    const permissions = permissionsForNewChat(providerId, current);
    const switchingProvider = providerId !== current.harness;
    const cwd = current.worktreePath ?? undefined;
    const tuning = splitLegacyUltracode(providerId, override);
    const homePolicy = await siblingChatPolicy(getRequestKey(request.headers), id, { harness: providerId, model: override.model ?? (switchingProvider ? undefined : current.model), modelVariant: override.variant ?? (switchingProvider ? undefined : current.modelVariant), effort: tuning.effort ?? (switchingProvider ? undefined : lastingEffort(current.effort)), ultracode: tuning.ultracode ?? (switchingProvider || (override.model && override.model !== current.model) ? undefined : current.ultracode), serviceTier: override.serviceTier ?? (switchingProvider || (override.model && override.model !== current.model) ? undefined : current.serviceTier) });
    const selection = homePolicy?.selection ?? (switchingProvider
      ? await resolveStartSelection({ ...override, providerId }, { cwd })
      : await resolveHarnessSelection(providerId, {
        model: override.model ?? current.model,
        variant: override.variant ?? current.modelVariant,
        effort: tuning.effort ?? lastingEffort(current.effort),
        ultracode: tuning.ultracode ?? current.ultracode,
        serviceTier: override.serviceTier ?? (!override.model || override.model === current.model ? current.serviceTier : null),
      }, { cwd, repairInvalidModel: override.model === undefined }));
    homePolicy?.verify();

    // The execution's title is what the header shows and must not depend on
    // which chat is being viewed. New executions carry it on the execution
    // row, but legacy ones (named before the title moved off chat_sessions)
    // only have it on the chat — promote it now so a blank sibling doesn't
    // leave the header "Untitled".
    if (!current.execution?.label && current.label) {
      setExecutionLabel(current.executionId, current.label);
    }

    const session = createExecutionChat({
      ...permissions,
      ...(homePolicy?.permissionMode ? { permissionMode: homePolicy.permissionMode, prePlanMode: homePolicy.prePlanMode ?? null } : {}),
      executionId: current.executionId,
      harness: selection.providerId,
      model: selection.model,
      modelVariant: selection.variant,
      effort: selection.effort,
      createdByMemberId: homePolicy?.memberId ?? null,
      surfaceKind: homePolicy?.surfaceKind ?? null,
      serviceTier: selection.serviceTier,
      ultracode: selection.ultracode,
      forkedFrom: fork,
    });
    if (!session) return reply({ error: 'Execution not found' }, { status: 404 });

    // Clean up an accidental blank chat: if the chat we started from never
    // received a single event, opening a new one almost certainly means
    // the blank was a misfire — delete it rather than strand an empty tab.
    // No-op the instant there's any transcript, so parallel chats with
    // real work are never touched. Guarded so we can't delete the chat we
    // just created (a fresh execution's first chat is momentarily empty).
    // A fork was made on purpose and shows a conversation, sent to or not.
    if (!homePolicy && session.id !== current.id && !current.forkedFrom) {
      deleteChatSessionIfEmpty(current.id);
    }

    // Return the same shape as `GET /api/sessions/:id` (execution state
    // flattened on) rather than the bare insert result. The client seeds this
    // straight into the `['session', id]` cache so the view can repoint
    // without a refetch, and a bare row would land there missing
    // `worktreePath` (the view would fall into its "setting up" state on a
    // worktree that's right there).
    const full = getChatSessionWithExecution(session.id);
    if (!full) return reply({ error: 'Chat not found after create' }, { status: 500 });
    return reply({ session: full });
  } catch (err) {
    const denied = executionOperationFailure(err);
    if (denied) return denied;
    if (err instanceof ActionError) return reply({ error: err.code, message: err.message }, { status: err.code === 'not_found' ? 404 : err.code === 'invalid_params' ? 400 : 409 });
    console.error('[POST /api/sessions/:id/new-chat]', err);
    return reply({ error: String(err) }, { status: err instanceof HarnessDisabledError || err instanceof UnsupportedPermissionModeError ? 409 : 500 });
  }
}

export const POSTInput = rpcZ.object({ params: rpcZ.object({ "id": rpcZ.string().min(1) }).strict(), body: rpcZ.object({ "providerId": rpcZ.enum(["cursor", "antigravity", "claude", "codex", "opencode"]).optional(), "model": rpcZ.string().optional(), "variant": rpcZ.string().optional(), "serviceTier": rpcZ.string().trim().min(1).optional(), "ultracode": rpcZ.boolean().optional(), "effort": rpcZ.enum(EFFORT_LEVELS).optional(), "forApp": rpcZ.boolean().optional(), "fork": rpcZ.object({ eventId: rpcZ.string().min(1), edit: rpcZ.boolean().optional() }).strict().optional() }).strict().default({}) }).strict();
