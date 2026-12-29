import { conservativePlanReturn } from './permission-map';
/**
 * Applying what a runner reports, at home (docs/homes-build.md, P2.3).
 *
 * One set of functions for every placement: the home's own runner reports
 * through the home sink, which applies each event or signal in its own
 * transaction, and a worker's journaled events arrive at
 * `POST /api/workers/me/events`, where each is applied in a transaction that
 * also advances the device's journal position. Everything is idempotent by
 * key, so a replay changes nothing:
 *
 * - a chat event inserts by id, and nothing happens on conflict;
 * - a cumulative part replaces only with a higher revision;
 * - a turn result finishes its run only while it's still running;
 * - a native session id is set only when it differs.
 *
 * Notifications are queued inside the transaction, and realtime publishes
 * and waking waiters happen after commit.
 */

import type { StreamEvent, UserInputResponse } from '@agentex/agent';
import type { ChatEventSource, CreateChatEventInput, PermissionMode, RunRecord } from '@/db/types';
import { recordCoordinationProducer } from '@/lib/coordination/run-context';
import { acceptAgentDeliveriesForRun, noteCoordinationHumanDirection } from '@/lib/db/queries';
import {
  chatPlacement,
  clearChatTurnStatus,
  getAckedEventSeq,
  getChatEventById,
  getChatSession,
  getRun,
  nextQueuedMessage,
  runFromPullWatch,
  setChatGoal,
  adoptNativeChatSessionLabel,
  setGeneratedChatSessionLabel,
  heldPlacement,
  insertChatEvent,
  replaceChatEventPart,
  restoreLevelBeforeGoal,
  sendForRun,
  sendForTurn,
  setAckedEventSeq,
  updateChatSession,
  getOpenPlacement,
  getHome,
  recordNativeSession,
} from '@/lib/db/queries';
import { recordTurnChanges } from '@/lib/turn-changes/queries';
import { turnWindowSchema } from '@/lib/turn-snapshots/types';
import { titleSettled } from '@/lib/sessions/title-progress';
import { publishTurnChanges, publishBackgroundTaskActivity, publishPendingInput, publishRuntime, publishSessionChanged, publishSessionTitle } from '@/lib/realtime/bus';
import { queueMidTurnMessage, queueNeedsInput } from '@/lib/notifications/emit';
import { recordRunTelemetry } from '@/lib/runs/event-hooks';
import { finishRunInTransaction } from '@/lib/runs/finish';
import { DEFAULT_PERMISSION_MODE } from '@/lib/permissions/modes';
import { inTransaction, type AfterCommit } from '@/lib/effects/after-commit';
import type { PendingInput } from '@/lib/runner/pending';
import type { RunnerSignal } from '@/lib/runner/types';
import type { WorkerEvent } from '@/lib/workers/protocol';
import { currentRemoteSignal, mirrorSignal } from './remote-live';
import { settleTurn } from './turns';
import { drainQueue, lastTurnFinishedNormally, noteTurnEnded } from '@/lib/sessions/message-queue-state';
import { noteTurnEndedForLimit } from '@/lib/sessions/chat-limit';
import { turnFinished } from '@/lib/sessions/turn-finished';
import { closePlanIfWorkFinished } from '@/lib/sessions/plan-close';
import { recordAgentRequestOutput, queueAgentBlockedUpdates, recordConversationOutput, conversationThreadForSession, queueConversationOutput } from '@/lib/db/queries';
import { isProgressNote } from '@/lib/executions/progress-note';
import { timestampEpoch } from '@/lib/utils/timestamps';
import { goalAfterReport, goalChangedSince, goalStopped, parseGoalCommand, type ChatGoal } from '@/lib/goals/goal';

/**
 * A chat event: inserted, or for a cumulative provider part replacing an
 * older revision. A result event it inserted also feeds run telemetry: to
 * `runId` when given (null charges nothing), otherwise to the chat's active
 * run here, which is right only for the home's own runner. A message the agent
 * sent while its turn goes on also pings the person, through `after`. Returns
 * whether anything changed.
 */
export function applyChatEvent(row: CreateChatEventInput, opts: { cumulative: boolean; runId?: string | null }, after?: AfterCommit): boolean {
  const stored = opts.cumulative ? replaceChatEventPart(row) : insertChatEvent(row);
  // A progress note shows in the chat but is never the reply a delegated
  // request or a conversation thread gets back (isProgressNote).
  if (stored && stored.source === 'agent' && stored.content && !stored.externalParentToolCallId && !isProgressNote(stored)) {
    recordAgentRequestOutput(opts.runId, stored.id);
    recordConversationOutput(row.sessionId, opts.runId, stored.id);
  }
  if (stored && !opts.cumulative && after) {
    try {
      const queued = queueMidTurnMessage(stored);
      if (queued) after.notifications.push(queued);
    } catch (err) {
      // The message is in the chat either way.
      console.warn(`[notify] could not ping a message from ${row.sessionId}:`, err);
    }
  }
  if (stored && !opts.cumulative && row.source === 'result' && row.raw && opts.runId !== null) {
    try {
      recordRunTelemetry(row.sessionId, row.raw as unknown as StreamEvent, opts.runId);
    } catch (err) {
      // Dropping a telemetry event is preferable to losing the event itself.
      console.warn(`[runs] telemetry hook failed for ${row.sessionId}:`, err);
    }
  }
  return stored !== null;
}

/**
 * Apply one signal. `from` names the connected device that reported it,
 * whose live state the home mirrors; absent for the home's own runner, whose
 * state the facade reads directly.
 */
export function applyRunnerSignal(
  chatSessionId: string,
  signal: RunnerSignal,
  after: AfterCommit,
  from: { deviceId: string; eventPosition?: number } | null = null,
): void {
  const current = !from || currentRemoteSignal(from.deviceId, from.eventPosition);
  if (from) after.tasks.push(() => mirrorSignal(from.deviceId, chatSessionId, signal, from.eventPosition));
  switch (signal.type) {
    case 'producing_run':
      if (current && !from) recordCoordinationProducer(chatSessionId, signal.runId);
      return;
    case 'input_accepted':
      acceptAgentDeliveriesForRun(signal.runId, chatSessionId, signal.deliveryIds, signal.producingRunId);
      return;
    case 'native_title': {
      // Heartbeats contain live runtime state, but no title metadata. A journaled
      // name still needs applying after a newer heartbeat, with ownership guards.
      const row = adoptNativeChatSessionLabel(chatSessionId, signal.title);
      if (row) after.tasks.push(() => {
        publishSessionTitle(chatSessionId, row.executionId);
        // Advance the runner's revision fence without rewriting an existing native name.
        void import('@/lib/sessions/derive-label').then(({ syncSessionTitle }) => syncSessionTitle(chatSessionId, { syncNative: false }));
      });
      return;
    }
    case 'title_suggestion': {
      const row = signal.title && signal.source ? setGeneratedChatSessionLabel(chatSessionId, {
        label: signal.title, source: signal.source, expectedRevision: signal.expectedRevision,
      }) : null;
      // Taken or not, no title is on its way any more.
      after.tasks.push(() => titleSettled(chatSessionId, { tell: !row }));
      if (row) after.tasks.push(() => {
        publishSessionTitle(chatSessionId, row.executionId);
        void import('@/lib/sessions/derive-label').then(({ syncSessionTitle }) => syncSessionTitle(chatSessionId, { syncNative: signal.syncNative !== false }));
      });
      return;
    }

    case 'running':
      if (current) after.tasks.push(() => {
        publishRuntime(chatSessionId, signal.running);
        if (!signal.running) scheduleQuietWorkResultDispatch(chatSessionId);
      });
      return;
    case 'background_tasks':
      if (current) after.tasks.push(() => {
        publishBackgroundTaskActivity(chatSessionId, signal.active, signal.taskIds);
        if (!signal.active) scheduleQuietWorkResultDispatch(chatSessionId);
      });
      return;
    case 'inventory':
      // Read through the live-state facade when the slash-command list asks.
      return;
    case 'native_session': {
      const session = getChatSession(chatSessionId);
      if (session && session.externalSessionId !== signal.nativeSessionId) {
        updateChatSession(chatSessionId, { externalSessionId: signal.nativeSessionId });
      }
      // And its history, with where it ran (P4.3): a continuation starts a
      // fresh session elsewhere, and the earlier ones are kept.
      if (session) {
        after.tasks.push(() => {
          const open = session.executionId ? getOpenPlacement(session.executionId) : null;
          recordNativeSession({
            chatSessionId,
            harness: session.harness,
            nativeSessionId: signal.nativeSessionId,
            deviceId: from?.deviceId ?? getHome()?.hostDeviceId ?? null,
            placementId: open?.id ?? null,
          });
        });
      }
      return;
    }
    case 'pending_input':
      recordPendingRequest(chatSessionId, signal.pending, after, current);
      return;
    case 'pending_resolved':
      recordPendingResponse(chatSessionId, signal.pending, signal.response);
      return;
    case 'pending_changed':
      if (current) after.tasks.push(() => publishPendingInput(chatSessionId, signal.pending));
      return;
    case 'turn_result':
      if (signal.runId) finishRunInTransaction(signal.runId, turnOutcome(signal), after);
      if (signal.ok) revertFromGoalLevel(chatSessionId, !!signal.stopped, after);
      after.tasks.push(() => {
        void settleWorkResultTurn(chatSessionId, signal).catch((error) => console.warn('[results] turn completion failed', error)).finally(() => settleTurn(signal.turnId, signal.ok ? null : signal.error ?? 'The turn failed'));
        // The chat's queue moves on only after a turn that finished normally,
        // and not past a goal that stopped in it. After that, what they had
        // queued before it stopped still waits for their word: a turn from a
        // schedule, from another chat or sent at its time isn't that.
        const run = signal.runId ? getRun(signal.runId) : null;
        const goal = getChatSession(chatSessionId)?.goal;
        const stuck = goalStopped(goal) && !!run && ((!sentByPersonNow(run) && queuedBefore(chatSessionId, goal.statusAt))
          || goalChangedSince(goal, run.startedAt ?? run.createdAt, { onHomeClock: true }));
        noteTurnEnded(chatSessionId, signal.ok && !signal.stopped && !stuck);
        // A usage limit that stopped the turn starts the chat's wait for its
        // reset, and a normal finish ends one (docs/send-later.md).
        try {
          noteTurnEndedForLimit(chatSessionId, { finished: signal.ok && !signal.stopped, stopped: !!signal.stopped });
        } catch (error) {
          console.warn('[limit] could not note the turn for its usage limit:', error);
        }
        scheduleQueueDrain(chatSessionId);
        if (signal.ok && !signal.stopped) {
          if (current) closeFinishedPlan(chatSessionId);
          turnFinished(chatSessionId);
        }
      });
      return;
    case 'turn_window':
      recordWindow(chatSessionId, signal.window, after, null);
      return;
    case 'goal': {
      // Its own order, whatever a heartbeat said since: a goal is kept, not mirrored.
      const goal = getChatSession(chatSessionId)?.goal ?? null;
      const message = signal.eventId ? getChatEventById(signal.eventId) : null;
      const command = message?.sessionId === chatSessionId ? parseGoalCommand(message.content ?? '') : null;
      const next = goalAfterReport(goal, signal.goal, {
        set: signal.eventId !== undefined,
        typed: command?.kind === 'set' ? command.objective : null,
      });
      if (next === goal) return;
      setChatGoal(chatSessionId, next);
      after.tasks.push(() => {
        publishSessionChanged(chatSessionId);
        if (next && next.status !== goal?.status) noteGoalStopped(chatSessionId, next);
      });
      return;
    }
    case 'own_turn_started':
      // A normal turn clears this at message admission. An autonomous turn
      // has no message, but starts with the same clean status.
      if (current) clearChatTurnStatus(chatSessionId);
      return;
    case 'own_turn_ended':
      // No run to finish: the ping is all it needs (notifications/turn-pings.ts).
      if (current) after.tasks.push(() => {
        if (signal.reason === 'result') closeFinishedPlan(chatSessionId);
        const goal = getChatSession(chatSessionId)?.goal;
        if (goalChangedSince(goal, signal.startedAt)) noteGoalStopped(chatSessionId, goal);
        void import('@/lib/notifications/turn-pings')
          .then((pings) => pings.notifyOwnTurnEnded(chatSessionId, signal))
          .catch((error) => console.warn(`[notify] could not ping the end of ${chatSessionId}'s turn:`, error));
      });
      return;
  }
}

/** Whether the message the queue would send next was queued before then. */
function queuedBefore(chatSessionId: string, at: string): boolean {
  const next = nextQueuedMessage(chatSessionId);
  return !!next && timestampEpoch(next.createdAt) < timestampEpoch(at);
}

/** Whether the person sent the run's message themselves, there and then. */
function sentByPersonNow(run: RunRecord): boolean {
  if (run.triggerId || runFromPullWatch(run.id)) return false;
  const message = run.sourceEventId ? getChatEventById(run.sourceEventId) : null;
  const raw = message?.raw as { sentLater?: unknown; limitContinue?: unknown; afterRestart?: unknown } | null | undefined;
  return message?.source === 'user' && !message.senderSessionId && !raw?.sentLater && !raw?.limitContinue && !raw?.afterRestart;
}

/**
 * The chat's goal stopped, perhaps in a turn the harness started itself,
 * which has no `turn_result` to say so. As when a turn is stopped or fails,
 * the queue waits for the person: what they queued earlier isn't the answer to
 * what the agent asks now. A usage limit also starts the chat's wait for its
 * reset. Safe to call again: the failure's own row can land after the goal does.
 */
function noteGoalStopped(chatSessionId: string, goal: ChatGoal | null | undefined): void {
  if (!goalStopped(goal)) return;
  noteTurnEnded(chatSessionId, false);
  if (goal.blockedReason !== 'usage_limit') return;
  try {
    noteTurnEndedForLimit(chatSessionId, { finished: false, stopped: false });
  } catch (error) {
    console.warn('[limit] could not note the goal for its usage limit:', error);
  }
}

// ─── A worker's journal ───────────────────────────────────────

/**
 * Store a batch of a worker's journaled events, in order, one transaction
 * each, advancing the device's journal position with it. A position at or
 * below the stored one is a replay and is skipped. A gap stops the batch, and
 * the worker resends from the position returned.
 *
 * An event for a chat that doesn't run on this device is not applied, and
 * its position still advances: the worker can't make it applicable by
 * resending it, and holding the journal on it would stop everything after.
 */
export function applyWorkerEvents(
  deviceId: string,
  events: WorkerEvent[],
): { acked: number; refused: number[] } {
  const refused: number[] = [];
  let acked = getAckedEventSeq(deviceId);
  for (const event of [...events].sort((a, b) => a.position - b.position)) {
    if (event.position <= acked) continue;
    if (event.position !== acked + 1) break;
    const outcome = inTransaction((after) => {
      // Read the position again inside the transaction: another request for
      // the same device may have applied this event already.
      const current = getAckedEventSeq(deviceId);
      if (event.position <= current) return { position: current, refused: false };
      if (event.position !== current + 1) return { position: current, refused: false };
      const standing = eventStanding(deviceId, event);
      const allowed = standing !== 'refused';
      if (allowed) applyWorkerEvent(deviceId, event, after, standing === 'history');
      setAckedEventSeq(deviceId, event.position);
      return { position: event.position, refused: !allowed };
    });
    if (outcome.refused) refused.push(event.position);
    if (outcome.position !== event.position) break;
    acked = outcome.position;
  }
  if (refused.length > 0) {
    console.warn(`[workers] ${deviceId} sent events for chats that don't run on it, at positions ${refused.join(', ')}`);
  }
  return { acked, refused };
}

/**
 * Whether a device may report this event, and how it counts (P2 protocol,
 * Fencing and Events): `current` from the chat's placement now, `history`
 * from a placement this device held before, which is stored because it
 * happened but changes no live state, or `refused`.
 */
function eventStanding(deviceId: string, event: WorkerEvent): 'current' | 'history' | 'refused' {
  if (!getChatSession(event.chatSessionId)) return 'refused';
  const placement = chatPlacement(event.chatSessionId);
  if (!placement) return 'refused';
  if (placement.executionId === null) return placement.deviceId === deviceId && !placement.isHome ? 'current' : 'refused';
  // The worker stamps the generation that ran it. Without one, there's no
  // telling which placement it belongs to, and the one here now isn't a
  // guess worth making (P2 review fixes).
  const generation = event.generation;
  if (generation === null) return 'refused';
  if (placement.deviceId === deviceId && placement.generation === generation) return 'current';
  return heldPlacement(placement.executionId, deviceId, generation) ? 'history' : 'refused';
}

/**
 * The run a worker's event belongs to, when it's the run of one of this
 * device's sends for that chat. Anything else a worker names about runs or
 * turns is ignored: its chat being its own doesn't make another chat's run
 * or turn its to finish.
 */
function ownRun(deviceId: string, chatSessionId: string, runId: string | null | undefined): string | null {
  if (!runId) return null;
  return sendForRun(deviceId, chatSessionId, runId) ? runId : null;
}

function applyWorkerEvent(deviceId: string, event: WorkerEvent, after: AfterCommit, historyOnly: boolean): void {
  if (event.kind === 'chat_event') {
    // Files a device names never become chips here: their bytes would be
    // on that device only (P2.5, "Attachments and artifacts"). A result's
    // cost goes to the run the worker says it came from, when that run is
    // one of its sends, and never to whatever run is active here now: an
    // old placement's result must not charge the new one's run.
    applyChatEvent(
      { ...event.chatEvent, attachments: undefined, id: event.eventId, sessionId: event.chatSessionId },
      { cumulative: event.cumulative, runId: ownRun(deviceId, event.chatSessionId, event.runId) },
      historyOnly ? undefined : after,
    );
    return;
  }
  let { signal } = event;
  if (signal.type === 'input_accepted') {
    const command = sendForRun(deviceId, event.chatSessionId, signal.runId);
    if (!command) return;
    signal = { ...signal, deliveryIds: (command.payload as {coordinationDeliveryIds?: string[]}).coordinationDeliveryIds };
  }
  if (signal.type === 'input_accepted' && signal.producingRunId && !ownRun(deviceId, event.chatSessionId, signal.producingRunId)) return;
  if ((signal.type === 'producing_run' || signal.type === 'input_accepted') && signal.runId && !ownRun(deviceId, event.chatSessionId, signal.runId)) return;
  if (!historyOnly && signal.type === 'input_accepted' && signal.producingRunId && sendForRun(deviceId, event.chatSessionId, signal.runId)?.actor.source === 'human') {
    const producingRunId = signal.producingRunId;
    after.tasks.push(() => noteCoordinationHumanDirection(producingRunId, event.chatSessionId));
  }
  if (signal.type === 'turn_result') {
    // Bound to the send that started the turn: this device's, for this
    // chat, from the placement that ran it. Its run is the send's.
    const send = sendForTurn(deviceId, event.chatSessionId, signal.turnId);
    if (!send || (send.executionId !== null && send.generation !== event.generation)) {
      console.warn(`[workers] ${deviceId} reported a turn it wasn't sent, for ${event.chatSessionId}. Ignored.`);
      return;
    }
    const runId = (send.payload as { runId?: string | null } | null)?.runId ?? null;
    // An old placement's turn still ends its own run. Nothing else it
    // reports touches the placement here now.
    if (historyOnly) {
      if (runId) finishRunInTransaction(runId, turnOutcome(signal), after);
      after.tasks.push(() => settleTurn(signal.turnId, signal.ok ? null : signal.error ?? 'The turn failed'));
      return;
    }
    applyRunnerSignal(event.chatSessionId, { ...signal, runId }, after, { deviceId, eventPosition: event.position });
    return;
  }
  if (signal.type === 'turn_window') {
    // What happened there happened, even once the chat has moved on.
    recordWindow(event.chatSessionId, signal.window, after, { deviceId, generation: event.generation ?? null });
    return;
  }
  if (historyOnly) return;
  applyRunnerSignal(event.chatSessionId, signal, after, { deviceId, eventPosition: event.position });
}

/** What a device saw of a turn's folders. `from` is a connected device, whose words are checked first. */
function recordWindow(chatSessionId: string, reported: unknown, after: AfterCommit, from: { deviceId: string; generation: number | null } | null): void {
  const window = turnWindowSchema.safeParse(reported);
  if (!window.success) {
    console.warn(`[turn-changes] couldn't read what was reported about a turn of ${chatSessionId}:`, window.error.message);
    return;
  }
  const placement = chatPlacement(chatSessionId);
  const deviceId = from?.deviceId ?? getHome()?.hostDeviceId;
  if (!deviceId || !getChatSession(chatSessionId)) return;
  const place = { deviceId, executionId: placement?.executionId ?? null, generation: from ? from.generation : placement?.generation ?? null };
  if (recordTurnChanges(chatSessionId, place, window.data)) after.tasks.push(() => publishTurnChanges(chatSessionId));
}

function turnOutcome(signal: Extract<RunnerSignal, { type: 'turn_result' }>) {
  return signal.ok
    ? { ok: true as const, ...(signal.stopped ? { stopped: true } : {}) }
    : { ok: false as const, errorCode: 'agent_error', errorMessage: signal.error ?? 'The turn failed' };
}

// ─── Pending prompts ──────────────────────────────────────────

/**
 * A prompt the agent is blocked on: a transcript row so the request is
 * visible in chat history (alongside the live overlay), and a notification.
 * The rows' ids come from the request id, so a replayed or retried prompt
 * inserts once.
 */
function recordPendingRequest(chatSessionId: string, pending: PendingInput, after: AfterCommit, notify = true): void {
  insertChatEvent(buildPendingRequestEvent(chatSessionId, pending));
  const conversation = conversationThreadForSession(chatSessionId);
  if (conversation && notify) {
    queueConversationOutput(conversation.id, `pending:${pending.requestId}`, pending.kind === 'permission'
      ? `Permission required: ${pending.title ?? pending.toolName}. Open this chat in Ri to approve it.`
      : `Please answer: ${pending.questions.map(question => [question.question, ...(question.options ?? []).map(option => `• ${option.label}${option.description ? `: ${option.description}` : ''}`)].join('\n')).join('\n\n')}`, 'question');
  }
  if (!notify) return;
  const updates = queueAgentBlockedUpdates(chatSessionId, pending.requestId, pending.kind === 'permission'
    ? `Permission required: ${pending.title ?? pending.toolName}. Only a person can approve it.`
    : `The agent is waiting for an answer: ${JSON.stringify(pending.questions)}`);
  if (updates) after.tasks.push(() => { void import('@/lib/coordination/service').then(({ drainAgentCoordination }) => drainAgentCoordination()); });
  // Notifier: the agent is blocked on the human (§2.4).
  const queued = queueNeedsInput({
    sessionId: chatSessionId,
    requestId: pending.requestId,
    title: pending.kind === 'permission' ? `Permission: ${pending.toolName}` : 'Agent has a question',
    body:
      pending.kind === 'permission'
        ? pending.title ?? pending.description ?? 'The agent needs permission to continue.'
        : 'The agent is waiting for your answer.',
  });
  if (queued) after.notifications.push(queued);
}

function recordPendingResponse(chatSessionId: string, pending: PendingInput, response: UserInputResponse): void {
  insertChatEvent(buildPendingResponseEvent(chatSessionId, pending, response));
  // Auto-revert plan mode on ExitPlanMode allow. Claude transitions its own
  // internal mode when the tool call succeeds, and the runner mirrors it. The
  // session row follows, so the UI flips back to whatever the user had
  // before plan (or `auto_all` if they came in fresh). No CLI recycle needed.
  if (pending.kind === 'permission' && pending.toolName === 'ExitPlanMode' && response.allow) {
    revertFromPlanMode(chatSessionId);
  }
}

function revertFromPlanMode(chatSessionId: string): void {
  const session = getChatSession(chatSessionId);
  if (!session || session.permissionMode !== 'plan' || session.surfaceKind === 'result_review') return;
  const target: PermissionMode = (session.prePlanMode as PermissionMode | null) ?? (getHome()?.kind === 'team' ? conservativePlanReturn(session.harness) : DEFAULT_PERMISSION_MODE);
  updateChatSession(chatSessionId, { permissionMode: target, prePlanMode: null });
}

/**
 * `/goal` turned Persistent on for one piece of work, which has ended: met, or
 * stopped by the person. One that ended to ask them something hasn't, so their
 * answer goes on in it. Nor has one that failed, and Ri's Continue after a
 * usage limit does the same.
 */
function revertFromGoalLevel(chatSessionId: string, stopped: boolean, after: AfterCommit): void {
  if (!stopped && getChatSession(chatSessionId)?.turnStatus?.needsYou) return;
  if (restoreLevelBeforeGoal(chatSessionId)) after.tasks.push(() => publishSessionChanged(chatSessionId));
}

function buildPendingRequestEvent(chatSessionId: string, pending: PendingInput): CreateChatEventInput {
  const base = {
    sessionId: chatSessionId,
    externalEventId: `pending-request:${pending.requestId}`,
    externalToolCallId: pending.toolUseId,
    role: 'system',
    createdAt: pending.createdAt,
  };
  if (pending.kind === 'question') {
    return {
      ...base,
      source: 'question_request' satisfies ChatEventSource,
      content: null,
      toolInput: { questions: pending.questions } as Record<string, unknown>,
      raw: { kind: 'question', questions: pending.questions },
    };
  }
  return {
    ...base,
    source: 'permission_request' satisfies ChatEventSource,
    content: pending.title ?? pending.description ?? null,
    toolName: pending.toolName,
    toolInput: pending.input,
    raw: {
      kind: 'permission',
      title: pending.title,
      description: pending.description,
    },
  };
}

function buildPendingResponseEvent(
  chatSessionId: string,
  pending: PendingInput,
  response: UserInputResponse,
): CreateChatEventInput {
  const base = {
    sessionId: chatSessionId,
    externalEventId: `pending-response:${pending.requestId}`,
    externalToolCallId: pending.toolUseId,
    role: 'system',
    createdAt: new Date().toISOString(),
  };
  if (pending.kind === 'question') {
    const answers = (response.updatedInput?.answers ?? null) as Record<string, string> | null;
    return {
      ...base,
      source: 'question_response' satisfies ChatEventSource,
      content: answers ? formatAnswerSummary(answers) : 'declined',
      toolInput: { answers, allow: response.allow } as Record<string, unknown>,
      raw: { allow: response.allow, answers },
    };
  }
  return {
    ...base,
    source: 'permission_response' satisfies ChatEventSource,
    content: response.allow ? 'allowed' : (response.message ?? 'denied'),
    toolName: pending.toolName,
    toolIsError: !response.allow,
    raw: {
      allow: response.allow,
      message: response.message ?? null,
    },
  };
}

function formatAnswerSummary(answers: Record<string, string>): string {
  return Object.entries(answers).map(([q, a]) => `${q}: ${a}`).join('\n');
}

/** Finish explicit completion envelopes before releasing the dispatch waiter. */
async function settleWorkResultTurn(sessionId: string, signal: Extract<RunnerSignal, { type: 'turn_result' }>): Promise<void> {
  const session = getChatSession(sessionId);
  const runtime = await import('@/lib/work-results/runtime');
  await runtime.settleWorkResultOperationTurn(sessionId, signal.runId, signal);
  if (session?.surfaceKind !== 'result_review') {
    void runtime.dispatchQueuedWorkResultOperations(sessionId);
    void import('@/lib/work-results/automatic').then((m) => m.dispatchAutomaticWorkResultReviews(sessionId)).catch(() => {});
  }
}

/** Give an immediate provider continuation its boundary before draining saved work. */
function scheduleQuietWorkResultDispatch(sessionId: string): void {
  setImmediate(() => {
    void import('./live-state').then(async ({ isRunning, hasBackgroundTasks }) => {
      if (isRunning(sessionId) || hasBackgroundTasks(sessionId)) return;
      // A report the last turn promised on work that has now ended.
      void import('@/lib/notifications/turn-pings').then((pings) => pings.noteChatQuiet(sessionId)).catch(() => {});
      const automatic = await import('@/lib/work-results/automatic');
      await automatic.dispatchAutomaticWorkResultReviews(sessionId);
      const runtime = await import('@/lib/work-results/runtime');
      await runtime.dispatchQueuedWorkResultOperations(sessionId);
    }).catch(() => {}).finally(() => scheduleQueueDrain(sessionId));
  });
}

/**
 * Send the chat's next queued message if it's due (docs/message-queue.md).
 * Asked both when a turn's result lands and when the chat goes quiet, since
 * either can come second. The queue itself checks the rest.
 */
function scheduleQueueDrain(sessionId: string): void {
  if (!lastTurnFinishedNormally(sessionId)) return;
  setImmediate(() => {
    void drainQueue(sessionId)
      .catch((error) => console.warn(`[queue] could not send the next queued message for ${sessionId}:`, error));
  });
}

/** A turn ended normally. If that finished the work, Progress closes its checklist. */
function closeFinishedPlan(sessionId: string): void {
  try {
    closePlanIfWorkFinished(sessionId);
  } catch (error) {
    console.warn(`[plan] could not close the checklist for ${sessionId}:`, error);
  }
}
