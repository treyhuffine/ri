import { withStartedChats } from '@/lib/sessions/started-chats';
import { actorFromRequest } from '@/lib/auth/actor';
import { authorizeTeamActorExecution, assertTeamModelSelection } from '@/lib/home/execution-authority';
import { widensPermissions } from '@/lib/permissions/modes';
import { conversationViews } from '@/lib/sessions/view-state';
import { publishSessionTitle } from '@/lib/realtime/bus';
import { EFFORT_LEVELS, PERMISSION_MODES, type EffortLevel, type PermissionMode } from '@/db/types';
import { getAppRoot } from '@/lib/config/paths';
import {
  getChatSessionWithExecution,
  setExecutionLabel,
  setExecutionPR,
  updateChatSession,
  recordHarnessModelUse,
} from '@/lib/db/queries';
import * as executor from '@/lib/executor/adapter';
import { supportedPermissionModes } from '@/lib/executor/permission-map';
import { getHarnessModelCatalog } from '@/lib/harness/model-discovery';
import { explicitHarnessSelection, resolveLegacyAntigravityModel } from '@/lib/harness/options';
import { assertServiceTier, serviceTierForModel } from '@/lib/harness/service-tiers';
import { getHarnessRuntime } from '@/lib/harness/runtime';
import { splitLegacyUltracode, ultracodeRefusal } from '@/lib/harness/ultracode';
import { reply, type OperationContext } from '@/lib/server/operation';
import { z as rpcZ } from 'zod/v4';
import { getRequestKey } from '@/lib/auth/request-key';
import { sessionAuthority, executionOperationFailure } from '@/lib/workspaces/access';

// Compressed when the body is JSON and over ~1KiB; a streamed or
// non-JSON response passes through untouched. See lib/api/compression.ts.

export async function GET(rpcInput: rpcZ.infer<typeof GETInput>, request: OperationContext) {
  try {
    const { id } = rpcInput.params;
    sessionAuthority(getRequestKey(request.headers), id, 'read');
    const row = getChatSessionWithExecution(id);
    if (!row) return reply({ error: 'Session not found' }, { status: 404 });
    return reply(withStartedChats(conversationViews(getRequestKey(request.headers), [row]))[0]);
  } catch (err) {
    const denied = executionOperationFailure(err);
    if (denied) return denied;
    console.error('[GET /api/sessions/:id]', err);
    return reply({ error: String(err) }, { status: 500 });
  }
}

interface PatchBody {
  label?: string | null;
  /**
   * The execution's stable title (shown in the header). Lives on the
   * execution, not the chat — so renaming here survives a "new chat" on
   * the same execution. `null`/empty clears it. Distinct from `label`,
   * which is the per-chat title in the history dropdown.
   */
  executionLabel?: string | null;
  permissionMode?: PermissionMode;
  /** Explicit provider model id. */
  model?: string;
  /** Provider-native variant, separate from reasoning effort. */
  modelVariant?: string | null;
  /** Explicit provider reasoning effort. */
  effort?: EffortLevel | null;
  serviceTier?: string | null;
  /** Claude Code's Ultracode, on top of the effort. */
  ultracode?: boolean;
  /** Explicit PR link. `null` clears the link. */
  prNumber?: number | null;
  /** Manual chat-tab order (fractional index). `null` resets to creation order. */
  tabSortKey?: string | null;
}

function selectionChangeWhileRunningResponse() {
  return reply({
    error: 'selection_change_while_running',
    reason: 'Wait for the active turn to finish before changing its model, variant, effort, speed, or mode.',
  }, { status: 409 });
}

/**
 * Updates a small whitelist of session fields. Label is freeform; other
 * mutations have dedicated routes (`/view`, `/archive`, etc.) so this is
 * intentionally narrow rather than a generic "update session".
 *
 * `permissionMode` change behavior: the row is updated, then the
 * cached AgentSession (if any) is closed via `executor.recycleForModeChange`.
 * The next dispatch reopens the CLI with the new `--permission-mode`
 * flag and resumes the conversation via `externalSessionId`. We don't
 * await the close — the route returns as soon as the row update lands.
 */
export async function PATCH(rpcInput: rpcZ.infer<typeof PATCHInput>, request: OperationContext) {
  try {
    const { id } = rpcInput.params;
    const body: PatchBody = rpcInput.body;
    const authority = sessionAuthority(getRequestKey(request.headers), id, 'editChat');

    const existing = getChatSessionWithExecution(id);
    if (!existing) return reply({ error: 'Session not found' }, { status: 404 });
    const contextual = authority && ['permissionMode', 'model', 'modelVariant', 'effort', 'serviceTier', 'ultracode'].some(field => field in body) ? { verify: () => sessionAuthority(getRequestKey(request.headers), id, 'send') } : null;
    if (existing.surfaceKind === 'result_review' && Object.keys(body).some((key) => key !== 'label')) {
      return reply({ error: 'An assigned reviewer keeps its inspection authority and saved selection. Start a deliberate new review to change settings.' }, { status: 409 });
    }

    const updates: PatchBody = {};
    if ('label' in body) {
      const trimmed = typeof body.label === 'string' ? body.label.trim() : null;
      updates.label = trimmed || null;
    }
    // Pure ordering field — no executor recycle, no running-guard.
    // Reordering tabs mid-turn is harmless.
    if ('tabSortKey' in body) {
      updates.tabSortKey = typeof body.tabSortKey === 'string' ? body.tabSortKey : null;
    }
    // Track whether any executor-relevant field changed; if so, recycle
    // the cached AgentSession so the next dispatch spawns a fresh CLI
    // process with the new --permission-mode / --model / --effort flags.
    let executorChanged = false;
    if ('permissionMode' in body) {
      const mode = body.permissionMode;
      if (mode !== existing.permissionMode && actorFromRequest(request.headers).source === 'ai') {
        return reply({ error: 'Only a person can change a chat’s tool permissions.' }, { status: 403 });
      }
      if (!mode || !PERMISSION_MODES.includes(mode)) {
        return reply(
          { error: `Invalid permissionMode. Expected one of ${PERMISSION_MODES.join(', ')}.` },
          { status: 400 },
        );
      }
      if (authority && widensPermissions(existing.permissionMode, mode)) authorizeTeamActorExecution(actorFromRequest(request.headers), { chatId: id, operation: 'approve' });
      if (mode !== existing.permissionMode && executor.isRunning(id)) {
        return selectionChangeWhileRunningResponse();
      }
      const providerId = existing.harness;
      const runtime = await getHarnessRuntime(providerId, { cwd: executor.resolveCwd(existing) ?? getAppRoot() });
      if (contextual && mode !== existing.permissionMode && (!runtime.capabilities.sessionModeChange.supported || (['ask', 'auto_edits'].includes(mode) && !runtime.capabilities.permissionRequests.supported))) return reply({ error: 'This mode is unavailable on the selected team runtime.' }, { status: 409 });
      // Single source of truth for the per-provider matrix (shared with the
      // composer's picker) — see permission-map.ts. Reason text stays tailored.
      const supported = supportedPermissionModes(providerId, runtime.capabilities.planMode.supported);
      if (!supported.includes(mode)) {
        const reason =
          mode === 'plan'
            ? (runtime.capabilities.planMode.reason ?? 'Plan mode is unavailable for this harness')
            : (mode === 'ask' || mode === 'auto_edits') && !runtime.capabilities.permissionRequests.supported
              ? (runtime.capabilities.permissionRequests.reason ?? 'Permission prompts are unavailable for this harness')
              : mode === 'auto_edits'
                ? 'Accept edits mode is not available for this harness'
                : `${mode} mode is not available for this harness`;
        return reply({ error: reason }, { status: 409 });
      }
      if (mode !== existing.permissionMode) {
        updates.permissionMode = mode;
        executorChanged = true;
        // Track prior mode on plan entry so ExitPlanMode can revert.
        // Cleared on any non-plan transition. Mirrors Claude Code's
        // ToolPermissionContext.prePlanMode behavior.
        if (mode === 'plan' && existing.permissionMode !== 'plan') {
          (updates as Record<string, unknown>).prePlanMode = existing.permissionMode;
        } else if (mode !== 'plan' && existing.prePlanMode) {
          (updates as Record<string, unknown>).prePlanMode = null;
        }
      }
    }
    let nextSelection: ReturnType<typeof explicitHarnessSelection> | null = null;
    if ('model' in body || 'modelVariant' in body || 'effort' in body || 'serviceTier' in body || 'ultracode' in body) {
      const providerId = existing.harness;
      const [catalog, runtime] = await Promise.all([
        getHarnessModelCatalog(providerId, { cwd: executor.resolveCwd(existing) ?? getAppRoot() }),
        getHarnessRuntime(providerId, { cwd: executor.resolveCwd(existing) ?? getAppRoot() }),
      ]);
      let requestedModel = 'model' in body ? body.model?.trim() : existing.model;
      if ('effort' in body && (!body.effort || !EFFORT_LEVELS.includes(body.effort))) {
        return reply(
          { error: `Invalid effort. Expected one of ${EFFORT_LEVELS.join(', ')}.` },
          { status: 400 },
        );
      }
      // Naming Claude's old `ultra` turns Ultracode on, whatever the chat has now.
      const asked = splitLegacyUltracode(providerId, { effort: body.effort, ultracode: body.ultracode });
      let requestedEffort = 'effort' in body ? asked.effort : existing.effort;
      if (providerId === 'antigravity' && requestedModel) {
        const legacy = resolveLegacyAntigravityModel(requestedModel, requestedEffort, catalog);
        if (legacy) {
          requestedModel = legacy.model;
          if (!('effort' in body)) requestedEffort = legacy.effort;
        }
      }
      if ('model' in body && (!requestedModel || !catalog.some((model) => model.id === requestedModel))) {
        return reply(
          { error: `Invalid model for ${providerId}. Pick a model from that provider's catalog.` },
          { status: 400 },
        );
      }

      const requestedVariant = 'modelVariant' in body
        ? (typeof body.modelVariant === 'string' ? body.modelVariant.trim() || null : null)
        : existing.modelVariant;

      nextSelection = explicitHarnessSelection(
        providerId,
        { model: requestedModel, variant: requestedVariant, effort: requestedEffort, ultracode: asked.ultracode ?? existing.ultracode },
        catalog,
      );
      assertTeamModelSelection(actorFromRequest(request.headers), providerId, nextSelection.model);
      const targetModel = catalog.find(model => model.id === nextSelection!.model);
      // Explicit speed must be honored. A different model may safely drop an
      // incompatible old speed, without enabling another paid tier.
      if ('serviceTier' in body) {
        assertServiceTier(providerId, targetModel, body.serviceTier);
      }
      const nextTier = 'serviceTier' in body ? serviceTierForModel(providerId, targetModel, body.serviceTier) : requestedModel !== existing.model
        ? serviceTierForModel(providerId, targetModel, existing.serviceTier) : existing.serviceTier;
      if (nextTier !== (existing.serviceTier ?? null)) {
        if (executor.isRunning(id)) return selectionChangeWhileRunningResponse();
        if (nextTier && !runtime.capabilities.serviceTiers.supported) {
          return reply({ error: 'Speed selection is unavailable for this harness.' }, { status: 409 });
        }
        updates.serviceTier = nextTier;
        executorChanged = true;
      }
      // Like speed: asking for it where it can't run is refused, and moving to a
      // model that can't use it turns it off.
      if (asked.ultracode && !nextSelection.ultracode) {
        return reply({ error: ultracodeRefusal(providerId, targetModel?.label ?? nextSelection.model) }, { status: 400 });
      }
      if (nextSelection.ultracode !== (existing.ultracode ?? false)) {
        if (executor.isRunning(id)) return selectionChangeWhileRunningResponse();
        if (nextSelection.ultracode && !runtime.capabilities.ultracode.supported) {
          return reply({ error: runtime.capabilities.ultracode.reason ?? ultracodeRefusal(providerId, nextSelection.model) }, { status: 409 });
        }
        updates.ultracode = nextSelection.ultracode;
        executorChanged = true;
      }
      if ('modelVariant' in body && nextSelection.variant !== requestedVariant) {
        return reply(
          { error: `Variant ${requestedVariant ?? 'default'} is not supported by model ${nextSelection.model}.` },
          { status: 400 },
        );
      }
      // A null resolution means the target harness has no reasoning-effort axis
      // at all (Cursor, or an OpenCode model that lists no levels), so an incoming effort is simply
      // irrelevant rather than "unsupported" — ignore it instead of rejecting a
      // model change. The mismatch error is reserved for harnesses that do have
      // an effort axis but can't honor the specific requested level.
      if ('effort' in body && nextSelection.effort !== null && nextSelection.effort !== requestedEffort) {
        return reply(
          { error: `Effort ${requestedEffort} is not supported by model ${nextSelection.model}.` },
          { status: 400 },
        );
      }
      if (
        executor.isRunning(id)
        && (
          nextSelection.model !== existing.model
          || nextSelection.variant !== existing.modelVariant
          || nextSelection.effort !== existing.effort
        )
      ) {
        return selectionChangeWhileRunningResponse();
      }
      if (nextSelection.model !== existing.model) {
        if (!runtime.capabilities.sessionModelChange.supported) {
          return reply({
            error: 'selection_requires_new_chat',
            reason: runtime.capabilities.sessionModelChange.reason,
          }, { status: 409 });
        }
        updates.model = nextSelection.model;
        executorChanged = true;
      }
      if (nextSelection.variant !== existing.modelVariant) {
        if (!runtime.capabilities.sessionVariantChange.supported) {
          return reply({
            error: 'selection_requires_new_chat',
            reason: runtime.capabilities.sessionVariantChange.reason,
          }, { status: 409 });
        }
        updates.modelVariant = nextSelection.variant;
        executorChanged = true;
      }
      if (nextSelection.effort !== existing.effort) {
        if (!runtime.capabilities.sessionEffortChange.supported) {
          return reply({
            error: 'selection_requires_new_chat',
            reason: runtime.capabilities.sessionEffortChange.reason,
          }, { status: 409 });
        }
        updates.effort = nextSelection.effort;
        // The person's own choice, so a goal's end has nothing to put back.
        (updates as Record<string, unknown>).effortBeforeGoal = null;
        executorChanged = true;
      }
    }
    // prNumber was lifted off chat_sessions onto the execution. Route it
    // to the execution row rather than the chat update below.
    contextual?.verify();
    if (nextSelection) assertTeamModelSelection(actorFromRequest(request.headers), existing.harness, nextSelection.model);
    let prChanged = false;
    if ('prNumber' in body) {
      const num = body.prNumber;
      if (num !== null && (typeof num !== 'number' || !Number.isInteger(num) || num <= 0)) {
        return reply(
          { error: 'Invalid prNumber. Expected a positive integer or null.' },
          { status: 400 },
        );
      }
      if (existing.executionId && num !== existing.prNumber) {
        setExecutionPR(existing.executionId, num ?? null);
        prChanged = true;
      }
    }

    // executionLabel is the execution's stable header title — also on the
    // execution row, so route it there (same pattern as prNumber). The
    // chat's own `label` above is untouched, keeping the two titles
    // independent.
    let executionChanged = false;
    if ('executionLabel' in body && existing.executionId) {
      const trimmed = typeof body.executionLabel === 'string' ? body.executionLabel.trim() : null;
      const next = trimmed || null;
      if (next !== (existing.execution?.label ?? null)) {
        setExecutionLabel(existing.executionId, next);
        executionChanged = true;
      }
    }

    if (executionChanged) publishSessionTitle(id, existing.executionId);

    // No-op when nothing on the chat row changed (e.g. PATCH with
    // permissionMode matching the current value). Drizzle's update()
    // throws "No values to set" with an empty patch, so short-circuit. A
    // prNumber/executionLabel-only change is applied to the execution
    // above, so reload the flattened row to reflect it.
    // A model or effort picked for this chat stays this chat's. Making it
    // the default is its own choice (docs/default-selection.md).
    if (Object.keys(updates).length === 0) {
      const current = prChanged || executionChanged ? getChatSessionWithExecution(id) : existing;
      return current ? reply(current) : reply({ error: 'Session not found' }, { status: 404 });
    }

    const row = updateChatSession(id, updates);
    if (!row) return reply({ error: 'Session not found' }, { status: 404 });
    if (updates.model && updates.model !== existing.model) recordHarnessModelUse(existing.harness, updates.model);
    if ('label' in body) {
      publishSessionTitle(id, row.executionId);
      void import('@/lib/sessions/derive-label').then(({ syncSessionTitle }) => syncSessionTitle(id))
        .catch((error) => console.warn(`[PATCH /api/sessions/:id] could not sync the title of ${id}:`, error));
    }

    if (executorChanged) {
      // Fire-and-forget: a fresh CLI process spawns on the next message.
      executor.recycleForModeChange(id).catch((err) => {
        console.error(`[PATCH /api/sessions/:id] recycleForModeChange failed for ${id}:`, err);
      });
    }

    // Return the flattened row so the client sees worktree/branch/pr state
    // sourced from the execution, consistent with GET.
    const current = getChatSessionWithExecution(id);
    return current ? reply(current) : reply({ error: 'Session not found' }, { status: 404 });
  } catch (err) {
    const denied = executionOperationFailure(err);
    if (denied) return denied;
    console.error('[PATCH /api/sessions/:id]', err);
    return reply({ error: String(err) }, { status: 400 });
  }
}

export const GETInput = rpcZ.object({ params: rpcZ.object({ "id": rpcZ.string().min(1) }).strict() }).strict();
export const PATCHInput = rpcZ.object({ params: rpcZ.object({ "id": rpcZ.string().min(1) }).strict(), body: rpcZ.object({ "label": rpcZ.union([rpcZ.null(), rpcZ.string()]).optional(), "executionLabel": rpcZ.union([rpcZ.null(), rpcZ.string()]).optional(), "permissionMode": rpcZ.enum(["auto_all", "auto_edits", "ask", "plan"]).optional(), "model": rpcZ.string().optional(), "modelVariant": rpcZ.union([rpcZ.null(), rpcZ.string()]).optional(), "serviceTier": rpcZ.string().trim().min(1).nullable().optional(), "ultracode": rpcZ.boolean().optional(), "effort": rpcZ.enum(EFFORT_LEVELS).nullable().optional(), "prNumber": rpcZ.union([rpcZ.null(), rpcZ.number().finite()]).optional(), "tabSortKey": rpcZ.union([rpcZ.null(), rpcZ.string()]).optional() }).strict().default({}) }).strict();
