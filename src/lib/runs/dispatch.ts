/**
 * Unified runs dispatcher — the single chokepoint that creates a `runs`
 * row, resolves the right `executions`/`chat_sessions` pair, runs the
 * execution-level mutex check, and hands off to the executor.
 *
 * Three callers reach this file:
 *   - Scheduler tick (`@/lib/scheduler/runner`) for scheduled fires
 *   - Webhook intake (`/api/webhooks/triggers/[public_id]`) for HMAC-verified
 *     external triggers
 *   - The existing executor adapter (manual chat sends) — added in
 *     task #12, so manual chat shows up in the same run history
 *
 * Behavior derives from `trigger.kind` + `trigger.targetKind` per
 * docs/executions-spec.md §6. No `session_strategy` enum. A `session`
 * target names one existing chat and sends into it (`dispatchToChat`).
 */

import { assertPersonalCapability } from '@/lib/home/authority';
import { existsSync as fsExistsSync } from 'node:fs';
import { worktreeOutOfReach } from '@/lib/workspaces/worktrees-folder';
import { uuidv7 } from 'uuidv7';
import { getDb } from '@/lib/db';
import { chatSessions as chatSessionsTable } from '@/lib/db/schema';
import { DEFAULT_PERMISSION_MODE } from '@/lib/permissions/modes';
import { eq } from 'drizzle-orm';
import type {
  TriggerRecord,
  RunRecord,
  RunTrigger,
  ChatSessionRecord,
  ExecutionRecord,
} from '@/db/types';
import {
  createExecutionWithChat,
  getExecution,
  getWorkerCommand,
  updateTrigger,
  createRun,
  markRunStarted,
  markRunHeld,
  updateRun,
  getTrigger,
  setTriggerLastRun,
  findActiveRunForExecution,
  findActiveRunForTrigger,
  findActiveRunForChatSession,
  getChatSession,
  getChatSessionWithExecution,
  hasPendingCoordinationSend,
  bumpSessionOutcome,
  getWorkspace,
  insertChatEvent,
  resetExecutionForReprovision,
  placementOf,
  getHome,
} from '@/lib/db/queries';
import { finishRun } from './finish';
import { withdrawQueuedSend } from '@/lib/workers/undelivered';
import { withApiLease } from '@/lib/runs/rate-lease';
import { dispatch as executorDispatch, abort as executorAbort, type DispatchOptions } from '@/lib/executor/adapter';
import { isRunning, hasBackgroundTasks } from '@/lib/executor/live-state';
import { isImportMirror } from '@/lib/import/mirror';
import { provisionWorktreeForSession } from '@/lib/sessions/dispatch';
import { runArtifactBucket } from './artifact-bucket';
import { budgetGate, BUDGET_DISABLED_REASON } from './budget';
import { RESERVED_TRIGGER_IDS } from '@/lib/triggers/reserved';
import { composeHeartbeatPrompt } from '@/lib/heartbeat/prompt';
import { checkInContext } from '@/lib/heartbeat/notes';
import { homeCantRun } from '@/lib/setups/run-on';
import { resolveTriggerSelection } from '@/lib/triggers/model-speed';
import { lateBy } from '@/lib/triggers/lateness';

export interface DispatchRunArgs {
  trigger: TriggerRecord;
  triggerKind: RunTrigger;
  /** Raw webhook payload (kind='webhook' only). */
  triggerPayload?: Record<string, unknown> | string | null;
  /** The slot this fire was due. A late one says so in its message. */
  scheduledFor?: string | null;
}

export interface DispatchedRunResult {
  run: RunRecord;
  /** Null for `skipped` outcomes (no chat created). */
  chatSession: ChatSessionRecord | null;
}

/**
 * The full dispatch lifecycle for a scheduled (or webhook-triggered)
 * fire. Returns the created run row whatever the outcome (skipped /
 * queued / running). Caller doesn't await the underlying executor —
 * this function returns once the run row is durable + the executor
 * subprocess has been spawned.
 */
export async function dispatchRun(args: DispatchRunArgs): Promise<DispatchedRunResult> {
  // A team space has no schedules or triggers (docs/homes-spec.md §9.2).
  assertPersonalCapability('Schedules');
  const { trigger, triggerKind, triggerPayload = null, scheduledFor = null } = args;

  // 0. Budget guard. Block + auto-pause scheduled fires at 100%. The
  //    user_state.monthly_budget_usd is the single ceiling; in-flight
  //    runs are allowed to complete. See docs/async-agents-v1.md §4.7.
  if (budgetGate() === 'block') {
    updateTrigger(trigger.id, {
      enabled: false,
      disabledReason: BUDGET_DISABLED_REASON,
    });
    const skipped = recordSkipped({
      trigger,
      executionId: null,
      workspaceId: trigger.workspaceId ?? null,
      chatSessionId: null,
      triggerKind,
      triggerPayload,
      scheduledFor,
      reason: BUDGET_DISABLED_REASON,
    });
    setTriggerLastRun(trigger.id, skipped.id, 'skipped');
    return { run: skipped, chatSession: null };
  }

  // A chat target sends into that chat as it is: its own engine, model and
  // folder. No execution to resolve and no chat to create.
  if (trigger.targetKind === 'session') return dispatchToChat(args);

  // Resolve before inserting any chat. A NULL model follows the same live
  // catalog used for speed validation, for both new and existing executions.
  let selected: Awaited<ReturnType<typeof resolveTriggerSelection>>;
  try {
    selected = await resolveTriggerSelection(trigger);
  } catch (err) {
    return recordTargetFailure(args, 'invalid_selection', err instanceof Error ? err.message : String(err));
  }

  // 1. Resolve the target execution (or null for coordinator triggers)
  //    + the chat session this run will speak through.
  let resolved: ReturnType<typeof resolveTarget>;
  try {
    resolved = resolveTarget(trigger, selected);
  } catch (err) {
    if (!(err instanceof NotRunnableHere)) throw err;
    // New work starts on the home and nowhere else (spec §7): an agent
    // with no folder here fails this fire, saying why, rather than run in
    // the wrong place or start a second execution elsewhere.
    return recordTargetFailure(args, 'not_set_up_here', err.message);
  }

  // 2. Concurrency gate per docs/executions-spec.md §5. Defer the new
  //    fire per the *firing* trigger's `concurrencyPolicy`, regardless
  //    of whether the blocker is the same or a different trigger
  //    sharing the execution.
  //
  //    Workspace-target override: `allow_concurrent` degrades to
  //    `skip_if_running` (with a one-line warn) because V1 doesn't
  //    support true parallel worktree mutation — two runs writing to
  //    the same .git directory race. True parallel is a V2 feature.
  //    Coordinator targets have no shared worktree, so
  //    `allow_concurrent` falls through naturally and a second run
  //    spawns.
  const blocker = resolved.execution
    ? findActiveRunForExecution(resolved.execution.id)
    : findActiveRunForTrigger(trigger.id);
  if (blocker) {
    let policy = trigger.concurrencyPolicy;
    if (policy === 'allow_concurrent' && resolved.execution) {
      console.warn(
        `[dispatch] trigger "${trigger.name}": allow_concurrent treated as ` +
          `skip_if_running for workspace target (executions-spec §5). True ` +
          `parallel execution mutation is a V2 feature.`,
      );
      policy = 'skip_if_running';
    }
    const desiredReason = triggerConcurrencyReason(policy);
    if (desiredReason !== null) {
      const wantsCoalesce = policy === 'coalesce_if_active';
      const canCoalesce = wantsCoalesce && !!blocker.chatSessionId;
      // For coalesce paths, append the new prompt + source marker into
      // the blocker's chat. The agent's running session picks it up on
      // the next turn (Claude/Codex both queue concurrent sends). When
      // the blocker has no chat to land in (rare — manual fire-paths
      // can spawn that), we degrade to a plain skip so the recorded
      // `statusReason` doesn't claim a delivery that never happened.
      if (canCoalesce) {
        appendCoalescedMessage({
          blockerChatSessionId: blocker.chatSessionId!,
          trigger,
          triggerPayload,
          scheduledFor,
        });
      }
      // For workspace targets that have a blocker from a different
      // trigger, the appropriate reason code is `execution_busy`
      // (not `trigger_busy`) so the run row tells the truth about
      // why it deferred.
      let reason: string;
      if (canCoalesce) {
        reason = desiredReason;
      } else if (resolved.execution && blocker.triggerId !== trigger.id) {
        reason = 'execution_busy';
      } else {
        reason = 'trigger_busy';
      }
      const skipped = recordSkipped({
        trigger,
        executionId: resolved.execution?.id ?? null,
        workspaceId: resolved.execution?.workspaceId ?? trigger.workspaceId ?? null,
        // Link the skipped row back to the chat that absorbed the
        // prompt so it isn't orphaned in the inbox; null when we
        // degraded to plain skip.
        chatSessionId: canCoalesce ? blocker.chatSessionId : null,
        triggerKind,
        triggerPayload,
        scheduledFor,
        reason,
      });
      setTriggerLastRun(trigger.id, skipped.id, 'skipped');
      return { run: skipped, chatSession: null };
    }
  }

  // 3. Materialize the chat session for this fire. Recurring workspace
  //    triggers accumulate chats inside the owned execution; one-offs
  //    and coordinator triggers get a fresh chat each fire. If
  //    resolveTarget already created one (eager-creation path), reuse it.
  const chat = resolved.chat ?? createChatForFire(trigger, resolved.execution, selected.selection);

  // 4. Insert the run row in `queued`. Trigger payload is JSON.stringified
  //    by the column's json mode automatically.
  const run = createRun({
    triggerId: trigger.id,
    workspaceId: resolved.execution?.workspaceId ?? trigger.workspaceId ?? null,
    executionId: resolved.execution?.id ?? null,
    chatSessionId: chat.id,
    harness: trigger.harness,
    triggerKind,
    triggerPayload,
    scheduledFor,
    status: 'queued',
  });

  // First fire against this chat → record the creator. Subsequent runs
  // through the same chat don't mutate this — they're tracked via
  // `runs.chatSessionId` instead. See docs/async-agents-v1.md §4.3.
  if (!chat.createdByRunId) {
    const db = getDb();
    db.update(chatSessionsTable)
      .set({ createdByRunId: run.id })
      .where(eq(chatSessionsTable.id, chat.id))
      .run();
  }

  // 5. Move to running + spawn the executor. Errors during run-time
  //    land on the run row via the result-event handler (cost +
  //    summary + artifact capture) wired in src/lib/executor/adapter.ts.
  markRunStarted(run.id);
  void runUnderLease(run.id, chat.id, trigger, resolved.execution, triggerPayload, scheduledFor);

  return { run, chatSession: chat };
}

function chatIsBusy(chatId: string): boolean {
  return isRunning(chatId) || hasBackgroundTasks(chatId) || hasPendingCoordinationSend(chatId)
    || !!findActiveRunForChatSession(chatId);
}

/**
 * Whether a due one-time job should wait instead of firing. It has no later
 * slot, so the skip a repeating schedule can shrug off would lose it for good.
 * The scheduler leaves it due and asks again next tick, until the chat is free
 * or its Hold is released. A chat that's gone isn't waited for: the fire fails
 * and pauses the trigger, saying why. Run now never comes through here, and
 * still skips and shows the reason.
 */
export function oneTimeFireMustWait(trigger: TriggerRecord): boolean {
  if (trigger.kind !== 'at' || trigger.targetKind !== 'session' || !trigger.targetSessionId) return false;
  const chat = getChatSession(trigger.targetSessionId);
  if (!chat || chat.status !== 'active') return false;
  if (chat.coordinationHeldAt) return true;
  return trigger.concurrencyPolicy !== 'coalesce_if_active' && chatIsBusy(chat.id);
}

/** Why a chat target can't take a fire at all. Pauses the trigger. */
export const TARGET_CHAT_UNAVAILABLE = 'target_chat_unavailable';

/**
 * A fire for a `session` target: the trigger's prompt goes into that existing
 * chat as a message from the trigger, as its own run. Nothing is created, and
 * the chat keeps its engine, model, folder and coordination policy.
 *
 * - A chat that is archived, deleted or can't take messages fails the fire
 *   and pauses the trigger, so it never fires into nothing every interval.
 * - A chat whose incoming messages are paused (Hold) skips the fire. Hold is
 *   the person taking the chat back, and a trigger is automatic input.
 * - A busy chat (a turn in flight here or on its device, background tasks, a
 *   send not yet taken, or this trigger's earlier fire) follows the
 *   trigger's concurrency policy: coalesce adds the prompt to the turn under
 *   way, anything else skips. One chat runs one turn at a time, so
 *   `allow_concurrent` skips too. "Busy" is the same reading coordination
 *   uses before it delivers a message (`busy` in coordination/service.ts).
 */
async function dispatchToChat(args: DispatchRunArgs): Promise<DispatchedRunResult> {
  const { trigger, triggerKind, triggerPayload = null, scheduledFor = null } = args;
  const chat = trigger.targetSessionId ? getChatSession(trigger.targetSessionId) : undefined;
  const unavailable = !chat ? 'The chat this trigger sends to no longer exists.'
    : chat.status !== 'active' ? 'The chat this trigger sends to is archived.'
    : chat.surfaceKind === 'team_chat' || chat.surfaceKind === 'result_review' || isImportMirror(chat)
      ? 'The chat this trigger sends to cannot take messages.'
      : null;
  if (!chat || unavailable) {
    updateTrigger(trigger.id, { enabled: false, disabledReason: TARGET_CHAT_UNAVAILABLE });
    return recordTargetFailure(args, TARGET_CHAT_UNAVAILABLE, `${unavailable} The trigger is paused.`);
  }

  const skip = (reason: string): DispatchedRunResult => {
    const skipped = recordSkipped({
      trigger,
      executionId: chat.executionId,
      workspaceId: chat.workspaceId,
      chatSessionId: chat.id,
      triggerKind,
      triggerPayload,
      scheduledFor,
      reason,
    });
    setTriggerLastRun(trigger.id, skipped.id, 'skipped');
    return { run: skipped, chatSession: null };
  };
  if (chat.coordinationHeldAt) return skip('chat_paused');
  if (chatIsBusy(chat.id)) {
    if (trigger.concurrencyPolicy !== 'coalesce_if_active') return skip('chat_busy');
    appendCoalescedMessage({ blockerChatSessionId: chat.id, trigger, triggerPayload, scheduledFor });
    return skip(triggerConcurrencyReason('coalesce_if_active')!);
  }

  const execution = chat.executionId ? getExecution(chat.executionId) ?? null : null;
  const run = createRun({
    triggerId: trigger.id,
    workspaceId: chat.workspaceId,
    executionId: chat.executionId,
    chatSessionId: chat.id,
    // The chat's engine, which a harness switch may have changed since the
    // trigger was made.
    harness: chat.harness,
    triggerKind,
    triggerPayload,
    scheduledFor,
    status: 'queued',
  });
  // The chat already existed, so this run did not create it:
  // `createdByRunId` stays as it was.
  markRunStarted(run.id);
  void runUnderLease(run.id, chat.id, trigger, execution, triggerPayload, scheduledFor);
  return { run, chatSession: chat };
}

/**
 * Resolve the (executionId, chatSession) target for this fire per the
 * derived dispatch rules. Side-effects: may insert a new execution row
 * and/or update `triggers.owning_execution_id`. Synchronous because
 * everything in the queries layer is synchronous.
 *
 * For fresh git-workspace executions we set `setupStartedAt` so the UI
 * lights up the "setting up" state immediately; the actual worktree
 * provisioning happens inside `runUnderLease` (awaited so the agent
 * lands in the correct cwd, not the bare workspace).
 */
/** New work for an agent the home can't run: see `homeCantRun`. */
class NotRunnableHere extends Error {}

/** Refuse a new execution the home can't run, before creating anything. */
function assertHomeCanRun(workspaceId: string): void {
  const problem = homeCantRun(workspaceId);
  if (problem) throw new NotRunnableHere(problem);
}

function resolveTarget(trigger: TriggerRecord, selected: Awaited<ReturnType<typeof resolveTriggerSelection>>): {
  execution: ExecutionRecord | null;
  /** Pre-existing reusable chat — set only when we explicitly want to
   *  coalesce into a known target. Otherwise null = create a fresh chat. */
  chat: ChatSessionRecord | null;
} {
  // Coordinator targets: no execution, always fresh chat.
  if (trigger.targetKind === 'coordinator') {
    return { execution: null, chat: null };
  }

  // One-off semantics: `at` (a scheduled single fire) and `manual`
  // (no cadence, only fires via Run now) both create a fresh
  // execution + fresh chat per dispatch. Recurring kinds reuse the
  // owning execution below.
  if (trigger.kind === 'at' || trigger.kind === 'manual') {
    if (!trigger.workspaceId) {
      throw new Error(`Trigger ${trigger.id} targets workspace but has no workspace_id`);
    }
    assertHomeCanRun(trigger.workspaceId);
    const ws = getWorkspace(trigger.workspaceId);
    const { execution, session } = createExecutionWithChat({
      workspaceId: trigger.workspaceId,
      harness: trigger.harness,
      label: trigger.name,
      setupStartedAt: ws?.isGit ? new Date().toISOString() : null,
      model: selected.selection.model,
      modelVariant: selected.selection.variant,
      effort: selected.selection.effort,
      serviceTier: selected.selection.serviceTier,
      ultracode: selected.selection.ultracode,
      modelCatalog: selected.modelCatalog,
      agentCoordinationPolicy: 'allow',
    });
    return { execution, chat: session };
  }

  // Workspace recurring (cron / every): reuse the trigger's owning
  // execution if active, else create one and persist the FK.
  if (!trigger.workspaceId) {
    throw new Error(`Trigger ${trigger.id} targets workspace but has no workspace_id`);
  }
  let execution: ExecutionRecord | null = null;
  // Discovery yielded. Another fire may have created the owning execution
  // since this trigger snapshot was read. Keep resolution, the concurrency
  // check and run insertion synchronous after refreshing that binding.
  const owningExecutionId = getTrigger(trigger.id)?.owningExecutionId ?? trigger.owningExecutionId;
  if (owningExecutionId) {
    const existing = getExecution(owningExecutionId);
    if (existing && existing.status === 'active') execution = existing;
  }
  if (!execution) {
    assertHomeCanRun(trigger.workspaceId);
    const ws = getWorkspace(trigger.workspaceId);
    const created = createExecutionWithChat({
      workspaceId: trigger.workspaceId,
      harness: trigger.harness,
      label: trigger.name,
      setupStartedAt: ws?.isGit ? new Date().toISOString() : null,
      model: selected.selection.model,
      modelVariant: selected.selection.variant,
      effort: selected.selection.effort,
      serviceTier: selected.selection.serviceTier,
      ultracode: selected.selection.ultracode,
      modelCatalog: selected.modelCatalog,
      agentCoordinationPolicy: 'allow',
    });
    execution = created.execution;
    updateTrigger(trigger.id, { owningExecutionId: execution.id });
    // Reuse the eagerly-created chat for the *first* fire so we don't
    // spawn an empty sibling.
    return { execution, chat: created.session };
  }
  // Existing execution → always fresh chat (the speed payoff of the lift).
  return { execution, chat: null };
}

/**
 * Materialize a brand-new chat against an execution (or no execution,
 * for coordinator fires). Always creates a `type='execution'` chat
 * when there's a workspace, `type='coordinator'` otherwise.
 */
function createChatForFire(
  trigger: TriggerRecord,
  execution: ExecutionRecord | null,
  selection: Awaited<ReturnType<typeof resolveTriggerSelection>>['selection'],
): ChatSessionRecord {
  const db = getDb();
  const id = uuidv7();
  return db
    .insert(chatSessionsTable)
    .values({
      id,
      harness: trigger.harness,
      type: execution ? 'execution' : 'coordinator',
      workspaceId: execution?.workspaceId ?? trigger.workspaceId ?? null,
      executionId: execution?.id ?? null,
      label: trigger.name,
      status: 'active',
      // Policy default set explicitly (this raw insert bypasses
      // createChatSession, so it must not lean on the DB default). Keeps
      // trigger-fired chats auto-allow rather than inheriting a stale default.
      permissionMode: DEFAULT_PERMISSION_MODE,
      // Enabling an automation authorizes communication for its assignment.
      // A new run chat must not fall back to the interactive Ask first policy.
      agentCoordinationPolicy: 'allow',
      // Propagate the trigger's per-run overrides onto the chat so the
      // executor adapter's `ensureHarnessSession` picks them up via the
      // session row (it reads model/effort/permissionMode/etc. fresh
      // each turn). Trigger edits to model/effort take effect on the
      // next fire's chat — existing chats keep their snapshot.
      model: selection.model,
      modelVariant: selection.variant,
      effort: selection.effort,
      serviceTier: selection.serviceTier,
      ultracode: selection.ultracode,
    })
    .returning()
    .get();
}

/**
 * Map a trigger's concurrency policy to the skip reason recorded on a
 * blocked run. Returns null when the policy says "spawn anyway" — the
 * caller proceeds normally.
 */
function triggerConcurrencyReason(
  policy: TriggerRecord['concurrencyPolicy'],
): string | null {
  switch (policy) {
    case 'skip_if_running':
      return 'trigger_busy';
    case 'coalesce_if_active':
      return 'coalesced_into_active';
    case 'allow_concurrent':
      return null;
  }
}

interface RecordSkippedArgs {
  trigger: TriggerRecord;
  executionId: string | null;
  workspaceId: string | null;
  chatSessionId: string | null;
  triggerKind: RunTrigger;
  triggerPayload: Record<string, unknown> | string | null;
  scheduledFor: string | null;
  reason: string;
}

/**
 * Coalesce path: deliver the new fire's prompt into the blocker's
 * active chat as a follow-up user message. Both Claude and Codex
 * support concurrent send — the message lands as a `<system-reminder>`
 * attachment on the next tool result (Claude) or as an extra
 * userMessage in the same turn (Codex). The blocker's run row owns the
 * cost + summary; we record a `skipped` row separately so the trigger
 * history shows the fire happened and where it went.
 *
 * The `[from trigger <name>]` source marker keeps the transcript
 * legible when the blocker chat is owned by a different trigger.
 */
function appendCoalescedMessage(args: {
  blockerChatSessionId: string;
  trigger: TriggerRecord;
  triggerPayload: Record<string, unknown> | string | null;
  scheduledFor: string | null;
}): void {
  const content = composeCoalescedContent(args.trigger, args.triggerPayload, args.scheduledFor);
  let sourceEventId: string | null = null;
  try {
    sourceEventId = insertChatEvent({
      sessionId: args.blockerChatSessionId,
      role: 'user',
      source: 'user',
      content,
      createdAt: new Date().toISOString(),
    })?.id ?? null;
  } catch (err) {
    console.warn(`[dispatch] coalesce: failed to persist user event for ${args.blockerChatSessionId}:`, err);
    return;
  }
  // Fire-and-forget — the blocker's run will surface the result when
  // its current turn completes. We catch the rejection ourselves so an
  // unhandled rejection doesn't trip the Node process. Tied to its event,
  // so a move holding the blocker holds it too, rather than refuse it.
  void executorDispatch(args.blockerChatSessionId, content, { internalCall: true, sourceEventId })
    .catch((err) => {
      console.warn(`[dispatch] coalesce: executor send failed for ${args.blockerChatSessionId}:`, err);
    });
}

/**
 * A fire's prompt as it lands in a chat someone else is already using: a
 * coalesced fire, or any fire for a `session` target. The marker names the
 * trigger for the person reading the chat, and gives the agent the id to
 * change or pause it with.
 */
function composeCoalescedContent(
  trigger: TriggerRecord,
  triggerPayload: Record<string, unknown> | string | null,
  scheduledFor: string | null,
): string {
  const header = `[from trigger ${trigger.name} (${trigger.id})]`;
  return `${header}\n\n${withLateNote(promptForTrigger(trigger, triggerPayload), trigger, scheduledFor)}`;
}

/**
 * The sentence a late fire starts with. A prompt can assume the time it was
 * written for ("verify the open", "restart in the 10 AM window"), and a fresh
 * chat has no other way to know that time has passed: the computer was asleep,
 * the scheduler was down, or a one-time job waited for its chat. Nobody may be
 * watching, so doing the work is the default: a late nightly job should still
 * run, and a production step past its window shouldn't.
 */
export function lateFireNote(
  scheduledFor: string | null,
  timezone: string | null,
  now: Date = new Date(),
): string | null {
  const late = lateBy(scheduledFor, now);
  if (!scheduledFor || !late) return null;
  const dueAt = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone ?? 'UTC',
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    timeZoneName: 'short',
  }).format(new Date(scheduledFor));
  return `This scheduled run was due at ${dueAt} and is starting ${late} late. Do the work unless being this late makes it pointless or unsafe. If you skip it, say why.`;
}

function withLateNote(
  prompt: string,
  trigger: Pick<TriggerRecord, 'timezone'>,
  scheduledFor: string | null,
): string {
  const note = lateFireNote(scheduledFor, trigger.timezone);
  return note ? `${note}\n\n${prompt}` : prompt;
}

function recordTargetFailure(args: DispatchRunArgs, errorCode: string, errorMessage: string): DispatchedRunResult {
  const now = new Date().toISOString();
  const run = createRun({
    triggerId: args.trigger.id,
    workspaceId: args.trigger.workspaceId ?? null,
    executionId: null,
    chatSessionId: null,
    harness: args.trigger.harness,
    triggerKind: args.triggerKind,
    triggerPayload: args.triggerPayload ?? null,
    scheduledFor: args.scheduledFor ?? null,
    status: 'failed',
    errorCode,
    errorMessage,
    queuedAt: now,
    completedAt: now,
  });
  setTriggerLastRun(args.trigger.id, run.id, 'failed');
  return { run, chatSession: null };
}

function recordSkipped(args: RecordSkippedArgs): RunRecord {
  const now = new Date().toISOString();
  return createRun({
    triggerId: args.trigger.id,
    executionId: args.executionId,
    workspaceId: args.workspaceId,
    chatSessionId: args.chatSessionId,
    harness: args.trigger.harness,
    triggerKind: args.triggerKind,
    triggerPayload: args.triggerPayload,
    scheduledFor: args.scheduledFor,
    status: 'skipped',
    statusReason: args.reason,
    queuedAt: now,
    completedAt: now,
  });
}

/**
 * Run the executor under the global API lease, then mark the run
 * terminal. Two awaited phases:
 *
 *   1. Worktree provisioning (git workspaces only) — awaited so the
 *      agent's cwd resolves to the worktree, not the source checkout.
 *      Failed provisioning marks the run failed without invoking the
 *      executor and surfaces `setupError` on the execution for the UI.
 *   2. Executor dispatch — the detailed cost/summary/artifact capture
 *      lands via the result-event handler wired in
 *      `src/lib/executor/adapter.ts`; here we bracket success vs
 *      failure and stamp the timing rows the handler doesn't own.
 */
async function runUnderLease(
  runId: string,
  chatSessionId: string,
  trigger: TriggerRecord,
  execution: ExecutionRecord | null,
  triggerPayload: Record<string, unknown> | string | null,
  scheduledFor: string | null,
): Promise<void> {
  try {
    const ready = await ensureWorktreeReady(chatSessionId, execution);
    if (!ready.ok) {
      finalizeRunFailure(runId, new ProvisioningError(ready.error));
      // Auto-pause the trigger. Without this the tick re-fires every
      // minute, each fire failing the same way — the user's inbox fills
      // with identical failure rows until `consecutiveFailures >= 3`
      // lights the banner. The disabledReason lets the trigger detail
      // surface explain why we paused (and the user can resume after
      // fixing the underlying repo state).
      updateTrigger(trigger.id, {
        enabled: false,
        disabledReason: 'worktree_setup_failed',
      });
      bumpSessionOutcome(chatSessionId);
      return;
    }
    const prompt = trigger.targetKind === 'session'
      ? composeCoalescedContent(trigger, triggerPayload, scheduledFor)
      : withLateNote(promptForTrigger(trigger, triggerPayload), trigger, scheduledFor);
    // Persist a user chat_event mirroring the route layer's pattern
    // for normal sends. Without this, scheduled chats show only the
    // agent's responses with no record of what triggered them — and
    // run history becomes ambiguous if the trigger's prompt later
    // changes. The agent's stream output still arrives via the
    // adapter's onEvent callback unchanged. The run keeps it, so a move
    // that holds it delivers it as this run (P3 re-check).
    let sourceEventId: string | null = null;
    try {
      sourceEventId = insertChatEvent({
        sessionId: chatSessionId,
        role: 'user',
        source: 'user',
        content: prompt,
        createdAt: new Date().toISOString(),
      })?.id ?? null;
      if (sourceEventId) updateRun(runId, { sourceEventId });
    } catch (err) {
      console.warn(`[dispatch] failed to persist scheduled prompt event for ${chatSessionId}:`, err);
    }
    // The prompt's event carries its delivery when the execution runs
    // on another device, so the chat shows it waiting (P3.2).
    const sent = await sendAsRun(runId, chatSessionId, trigger.timeoutSeconds, execution, prompt, { sourceEventId });
    // Held by a move: it waits, as this run, until the move delivers it.
    if (sent === 'held') markRunHeld(runId);
    else finalizeRunSuccessIfPending(runId);
  } catch (err) {
    finalizeRunFailure(runId, err);
  }
  // The chat's lastOutcomeEventAt is bumped by the event-writer on
  // every assistant message — but a failure before any assistant turn
  // would leave the inbox quiet. Touch it so failed runs surface.
  bumpSessionOutcome(chatSessionId);
}

/**
 * Send a scheduled fire's message as its run: under the trigger's time
 * limit, collecting what it changes, and under the API lease when it runs
 * here. The lease caps provider sessions on this device. An execution on
 * another device runs on that device's harness, and can wait there for
 * hours while it sleeps: holding a lease for that would starve the home's
 * own scheduled work (P3.4). Says whether a move held it instead.
 */
async function sendAsRun(
  runId: string,
  chatSessionId: string,
  timeoutSeconds: number | null,
  execution: ExecutionRecord | null,
  message: string,
  options: Omit<DispatchOptions, 'internalCall' | 'runId' | 'onQueuedCommand' | 'signal' | 'onHeld'>,
): Promise<'done' | 'held'> {
  let held = false;
  const send = () =>
    runArtifactBucket.runWith(runId, chatSessionId, () =>
      runWithTimeout(chatSessionId, timeoutSeconds, ({ onQueuedCommand, signal }) =>
        executorDispatch(chatSessionId, message, {
          ...options,
          internalCall: true,
          runId,
          onQueuedCommand,
          signal,
          onHeld: () => {
            held = true;
          },
        }),
      ),
    );
  if (runsElsewhere(execution)) await send();
  else await withApiLease(send);
  return held ? 'held' : 'done';
}

/**
 * Deliver a scheduled fire's message that a move held (`deliverHeld`, P3
 * re-check), as the same run: started now, under its trigger's time limit
 * from now, and finished by its turn. Held again by another move, it waits
 * again. A delivery that fails before anything took the message leaves it
 * held and the run waiting, for the move's "Send them again". Unless its
 * time ran out: then the run fails on time, and the move lets the message
 * go (`onAccepted`), so it never runs late.
 */
export async function deliverHeldFire(run: RunRecord, message: string, options: DispatchOptions): Promise<void> {
  const chatSessionId = run.chatSessionId!;
  const timeoutSeconds = run.triggerId ? (getTrigger(run.triggerId)?.timeoutSeconds ?? null) : null;
  const execution = run.executionId ? (getExecution(run.executionId) ?? null) : null;
  let accepted = false;
  markRunStarted(run.id);
  try {
    const sent = await sendAsRun(run.id, chatSessionId, timeoutSeconds, execution, message, {
      ...options,
      onAccepted: () => {
        accepted = true;
        options.onAccepted?.();
      },
    });
    if (sent === 'held') markRunHeld(run.id);
    else finalizeRunSuccessIfPending(run.id);
  } catch (err) {
    if (accepted || err instanceof RunTimeoutError) {
      finalizeRunFailure(run.id, err);
      if (!accepted) options.onAccepted?.();
    } else {
      markRunHeld(run.id);
    }
    throw err;
  } finally {
    bumpSessionOutcome(chatSessionId);
  }
}

/** Whether an execution is placed on a device other than the home. */
function runsElsewhere(execution: ExecutionRecord | null): boolean {
  if (!execution) return false;
  const placement = placementOf(execution.id);
  return !!placement?.placementId && placement.deviceId !== getHome()?.hostDeviceId;
}

/**
 * For git workspaces, ensure the execution's worktree is provisioned
 * before we hand off to the executor. Skips when there's no execution
 * (coordinator targets), the workspace isn't git, or the worktree is
 * already there (subsequent fires reuse the artifact — the V1 speed
 * payoff). Returns `{ ok: false }` with a human-readable error when
 * provisioning has failed in a way the run row should reflect.
 */
export async function ensureWorktreeReady(
  chatSessionId: string,
  execution: ExecutionRecord | null,
): Promise<{ ok: true } | { ok: false; error: string }> {
  if (!execution) return { ok: true };
  // An execution placed on a connected device has its worktree there. Its
  // worker prepares it; the home can't see it, and must never provision one
  // here instead (P2.4). Nothing to wait for either: a send queued now runs
  // there after the prepare, since that device carries out an execution's
  // commands in order. A preparation that failed is the one thing to say.
  if (runsElsewhere(execution)) {
    return execution.setupError ? { ok: false, error: execution.setupError } : { ok: true };
  }
  const ws = getWorkspace(execution.workspaceId);
  if (!ws) return { ok: false, error: `Workspace ${execution.workspaceId} not found` };
  if (!ws.isGit) return { ok: true };

  // A chat from before the agent's folder was a git repository works in that
  // folder (`agentFolderHere`). Its next message doesn't move it to a worktree.
  if (!execution.worktreePath && getChatSessionWithExecution(chatSessionId)?.worktreePath) return { ok: true };

  // Trust the recorded path only if the directory still exists on
  // disk. A worktree can be torn down out-of-band (archive sweep,
  // manual `git worktree remove`, dev resets) — without this check we
  // silently fall through `resolveCwd`'s graceful fallback and run the
  // agent against the source checkout, breaking the per-execution
  // isolation invariant.
  if (execution.worktreePath && fsExistsSync(execution.worktreePath)) {
    return { ok: true };
  }

  // Out of reach isn't gone. On a drive that isn't connected, the worktree still
  // holds the chat's work, and the reset below would forget where it is and
  // which branch it's on, so the chat would start over once the drive is back.
  if (execution.worktreePath) {
    const outOfReach = await worktreeOutOfReach(execution.worktreePath, ws.worktreeRoot);
    if (outOfReach) return { ok: false, error: outOfReach };
    // Looking can take a while on a slow drive. Start again from how things are
    // now if the worktree came back, or another message made a new one.
    const current = getExecution(execution.id);
    if (!current) return { ok: false, error: `Execution ${execution.id} vanished` };
    if (current.worktreePath !== execution.worktreePath || fsExistsSync(execution.worktreePath)) {
      return ensureWorktreeReady(chatSessionId, current);
    }
  }

  // The path is null OR points at a dir that no longer exists. Reset
  // the worktree-identity fields so the provisioner produces a fresh
  // clone instead of trying to attach to the stale path, then
  // (re)provision. `resetExecutionForReprovision` also clears
  // setupError so we don't get caught by the auto-pause guard below
  // when the previous failure was the missing dir.
  if (execution.worktreePath && !fsExistsSync(execution.worktreePath)) {
    console.warn(
      `[dispatch] execution ${execution.id} worktreePath ${execution.worktreePath} is missing, reprovisioning`,
    );
    resetExecutionForReprovision(execution.id);
  } else if (execution.setupError) {
    // First-time setup that previously failed — don't silently
    // hammer the broken clone every minute. User-driven retry is the
    // recovery path; the trigger has been auto-paused upstream.
    return { ok: false, error: `Worktree setup previously failed: ${execution.setupError}` };
  }

  await provisionWorktreeForSession({
    ws,
    executionId: execution.id,
    sessionId: chatSessionId,
    label: execution.label,
    baseBranchOverride: null,
    prNumber: execution.prNumber ?? null,
  });

  const refreshed = getExecution(execution.id);
  if (!refreshed) return { ok: false, error: `Execution ${execution.id} vanished mid-provision` };
  if (refreshed.setupError) {
    return { ok: false, error: refreshed.setupError };
  }
  if (!refreshed.worktreePath || !fsExistsSync(refreshed.worktreePath)) {
    return { ok: false, error: 'Worktree provisioning produced no usable path' };
  }
  return { ok: true };
}

class ProvisioningError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ProvisioningError';
  }
}

/**
 * Sentinel for a scheduled run that exceeded its `timeoutSeconds`. We
 * own the timeout at this layer because `@agentex/agent` only honors
 * `ProviderConfig.timeoutSec` for single-shot `exec()` calls — its
 * `AgentSession.send()` lifecycle has no per-turn timeout (the only
 * `setTimeout` in the claude session module is the 5s SIGTERM→SIGKILL
 * grace in `close()`). Long-term fix lives upstream; this is the V1
 * workaround.
 */
class RunTimeoutError extends Error {
  constructor(public timeoutSeconds: number) {
    super(`Run exceeded ${timeoutSeconds}s timeout`);
    this.name = 'RunTimeoutError';
  }
}

/**
 * Race the executor body against the trigger's `timeoutSeconds`. On
 * timeout we interrupt the agent (best-effort — `interrupt()` sends a
 * graceful control request) and reject so the run row lands as failed
 * with `errorCode: 'timeout'`. Treat `timeoutSeconds <= 0` as "no
 * timeout" so users who don't care can opt out by setting 0; the
 * trigger default (900s / 15min) ships in the create_trigger
 * action.
 *
 * The clock is the execution's (P3 review). Here it starts at once. For
 * an execution on another device it starts when that device takes the
 * message out of its queue: a fire waiting for a laptop that's asleep
 * waits there, as P3.4 promises, and runs once it wakes, the way the home
 * fires an overdue trigger once when it next ticks. So a run never fails
 * on time while its message is still queued to run later.
 *
 * Until the message is queued, the same limit bounds preparing it here.
 * Time running out then fails the run, and the send boundary refuses the
 * message (`signal`), so it never reaches a queue after the run has failed
 * (P3 re-check).
 */
async function runWithTimeout<T>(
  chatSessionId: string,
  seconds: number | null,
  body: (clock: { onQueuedCommand: (commandId: string) => void; signal?: AbortSignal }) => Promise<T>,
): Promise<T> {
  if (!seconds || seconds <= 0) return body({ onQueuedCommand: () => {} });
  const expired = new AbortController();
  let settled = false;
  let timer: NodeJS.Timeout | null = null;
  let watch: NodeJS.Timeout | null = null;
  let expire!: (err: Error) => void;
  const timeout = new Promise<never>((_, reject) => {
    expire = reject;
  });
  const start = () => {
    if (timer || settled) return;
    timer = setTimeout(() => {
      timer = null;
      expired.abort();
      // Interrupt is fire-and-forget — the agent's pending `send()`
      // will resolve with an aborted result, but we've already
      // rejected the race. Catch defensively so an unhandled
      // rejection here doesn't trip the process.
      executorAbort(chatSessionId).catch(() => { /* best-effort */ });
      expire(new RunTimeoutError(seconds));
    }, seconds * 1000);
  };
  const onQueuedCommand = (commandId: string) => {
    if (settled) {
      // The run is over. The send boundary refuses a send once time is
      // up, and one it let through reports here in the same tick, so this
      // shouldn't happen: but a failed run must never leave a message
      // queued to run when its device wakes.
      if (expired.signal.aborted) withdrawQueuedSend(commandId);
      return;
    }
    // Queued for a device elsewhere: the clock waits for it to take it.
    if (timer) clearTimeout(timer);
    timer = null;
    watch = setInterval(() => {
      const command = getWorkerCommand(commandId);
      if (command && command.state === 'queued') return;
      if (watch) clearInterval(watch);
      watch = null;
      start();
    }, 1_000);
  };
  start();
  try {
    return await Promise.race([body({ onQueuedCommand, signal: expired.signal }), timeout]);
  } finally {
    settled = true;
    // Always clear the timer so a fast finish doesn't leak a pending
    // `setTimeout`. Without this, the reject above eventually still
    // fires on a closed chat — harmless but noisy in logs.
    if (timer) clearTimeout(timer);
    if (watch) clearInterval(watch);
  }
}

/**
 * What a fire sends the agent. The heartbeat's prompt is the user's own
 * instructions, so it goes out wrapped in the app's ground rules
 * (src/lib/heartbeat/prompt.ts). Every other trigger's prompt goes out as is.
 * The persisted first chat event is this same string, so the transcript shows
 * exactly what the agent received.
 */
export function promptForTrigger(
  trigger: Pick<TriggerRecord, 'id' | 'prompt' | 'timezone' | 'intervalSeconds'>,
  payload: Record<string, unknown> | string | null,
): string {
  const base =
    trigger.id === RESERVED_TRIGGER_IDS.heartbeat ? composeHeartbeatPrompt(trigger.prompt, checkInContext(trigger)) : trigger.prompt;
  return composePromptWithPayload(base, payload);
}

/**
 * Render the trigger's prompt with the trigger payload appended when
 * present. For webhook intake, the payload is the entire body the
 * external system sent — wrap as fenced JSON so the agent sees it
 * cleanly without us forcing a JSON-only assumption.
 */
function composePromptWithPayload(
  prompt: string,
  payload: Record<string, unknown> | string | null,
): string {
  if (payload == null) return prompt;
  if (typeof payload === 'string') {
    return `${prompt}\n\n--- trigger payload ---\n${payload}`;
  }
  return `${prompt}\n\n--- trigger payload (JSON) ---\n\`\`\`json\n${JSON.stringify(payload, null, 2)}\n\`\`\``;
}

/**
 * The turn's result normally finished the run already (the home sink calls
 * `finishRun` on `turn_result`), so this is a no-op then. It still covers a
 * turn that ended without one.
 */
function finalizeRunSuccessIfPending(runId: string): void {
  finishRun(runId, { ok: true });
}

function finalizeRunFailure(runId: string, err: unknown): void {
  const message = err instanceof Error ? err.message : String(err);
  const errorCode =
    err instanceof ProvisioningError ? 'worktree_setup_failed' :
    err instanceof RunTimeoutError ? 'timeout' :
    'agent_error';
  finishRun(runId, { ok: false, errorCode, errorMessage: message });
}
