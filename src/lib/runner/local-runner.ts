import { captureChatHarnesses } from './harness-processes';
import { generateRunnerTitle, setRunnerTitle, syncRunnerTitleSnapshot } from './titles';
/**
 * The local runner: harness sessions on this device (docs/homes-build.md,
 * "P2.1 The runner split").
 *
 * Owns every live `AgentSession` handle and the live state around it
 * (`live-state.ts`), keyed by our `chat_sessions.id`. It starts a session
 * from a `SessionSpec`, sends, interrupts, stops tasks, closes and recycles,
 * and answers pending prompts. Everything it learns goes to the runner sink:
 * chat events through the sink's writer, and running flags, background
 * tasks, prompts, native session ids and turn results as signals.
 *
 * It never reads the database. The home decides what a session needs and
 * sends it as the spec, and a mode the agent changes itself (leaving plan
 * mode) is tracked here from the spec's pre-plan mode. The same code serves
 * the home's own device in its server process and a connected device's
 * worker.
 *
 * Process restart empties the state. The next send passes the chat's native
 * session id in its spec, so the harness resumes its own on-disk session.
 * The harness processes don't die with the state, so each is recorded by
 * chat (`harness-processes.ts`): a chat's session never starts while an
 * earlier harness for it is still running.
 *
 * Lifecycle assumptions:
 *   - `provider.createSession({ cwd, onEvent, sessionParams })` returns a
 *     handle whose `send(message)` resolves when the message is accepted,
 *     with a `result` promise that settles when the turn ends.
 *   - `onEvent` fires for every `StreamEvent` across all turns; we parse
 *     and report each.
 *   - `onUserInputRequest` routes through `pending.ts`. In `auto_all` mode
 *     (the default for new sessions) tool permissions are auto-allowed
 *     without surfacing. `ask | auto_edits | plan` are translated per-harness
 *     in `permission-map.ts` and every prompt that comes back surfaces.
 *     AskUserQuestion always surfaces.
 */

import { getProvider, commandInventoryFromEvent } from '@agentex/agent';
import type { AgentSession, GoalState, ProviderConfig, SendHandle, StreamEvent, UserInputRequest, UserInputResponse } from '@agentex/agent';
import type { CreateChatEventInput, WorkerCommandActor } from '@/db/types';
import { conservativePlanReturn, harnessPermissionConfig } from '@/lib/executor/permission-map';
import { DEFAULT_PERMISSION_MODE } from '@/lib/permissions/modes';
import {
  clearSessionInstructions,
  providerDeliversSessionInstructions,
  writeSessionEnvironment,
  writeSessionInstructions,
} from '@/lib/executor/session-instructions';
import { renderEnvironment, resolveAgentFolders, resolveEnvironment, type EnvironmentReference } from './environment';
import { buildReferenceFolderSessionConfig, referenceFolderProviderWiring } from '@/lib/reference-folders/session-config';
import { resolveSkillDirsForSession } from '@/lib/executor/skills';
import { decodeBackgroundTaskEvent, isActiveBackgroundTaskEvent, mergeTaskFacts } from '@/lib/executor/background-task-event';
import { removeOwnedProjectSkillLinks } from '@/lib/agent-skills/shipped';
import { getHarnessRuntime, runtimeContextForHarness } from '@/lib/harness/runtime';
import { redactHarnessRuntimeValue } from '@/lib/harness/redaction';
import { perfScope } from '@/lib/perf/recorder';
import { harnessDefinition, type HarnessId } from '@/lib/harness/registry';
import { harnessHasUltracode } from '@/lib/harness/ultracode';
import { withAppSessionInstructions } from '@/lib/executor/prompts/standing-instructions';
import { ExecutorError } from './errors';
import { openFork } from './fork';
import { withFirstTurnPreamble } from './first-turn';
import { resolveSelectedSkills } from './selected-skills';
import { runnerState, isRunning, hasBackgroundTasks, sessionSelectionKey, unconfirmedCloseRefusal } from './live-state';
import { parseStreamEvent } from './parse';
import { isRateLimitFailure } from '@/lib/harness/rate-limit-failure';
import { blockingRateLimitReset, rateLimitResetFromEvent } from '@/lib/harness/rate-limit-reset';
import {
  answerRefusal,
  getPending,
  listForSession,
  register as registerPending,
  rejectAllForSession,
  resolveRequest,
} from './pending';
import { classifyRequest } from './pending-classify';
import { forgetHarnessProcess, recordHarnessProcess, stopStrayHarness, stopTrackedHarness } from './harness-processes';
import { runnerSink } from './sink';
import type {
  AnswerResult,
  EventWriter,
  ExecutionRunner,
  PermissionApprovalOptions,
  RunnerSignal,
  SendRequest,
  SendResult,
  SessionSpec,
  StopReport,
} from './types';
import { processState } from '@/lib/process-state';
import { FolderReservedError } from '@/lib/turn-snapshots/reservations';
import { beforeTurn, harnessClosed, streamTurnEnded, streamTurnStarted, turnAccepted, turnEnded, turnNotSent, warmUp, type SessionFolders } from '@/lib/turn-snapshots/windows';
import type { ChatGoal, GoalReport } from '@/lib/goals/goal';

const state = runnerState;

// ─── Running flag ─────────────────────────────────────────────

function report(chatSessionId: string, signal: RunnerSignal): void {
  try {
    runnerSink().signal(chatSessionId, signal);
  } catch (err) {
    console.error(`[runner] failed to report ${signal.type} for ${chatSessionId}:`, err);
  }
}

/** A failed close changes runtime even for an already idle chat. */
export function setCloseUnconfirmed(chatSessionId: string, unconfirmed: boolean, problem?: string): void {
  const changed = state.unconfirmedCloses.has(chatSessionId) !== unconfirmed || (problem !== undefined && state.closeProblems.get(chatSessionId) !== problem);
  if (unconfirmed) state.unconfirmedCloses.add(chatSessionId);
  else state.unconfirmedCloses.delete(chatSessionId);
  if (unconfirmed && problem) state.closeProblems.set(chatSessionId, problem);
  if (!unconfirmed) state.closeProblems.delete(chatSessionId);
  // Once per change, not per retry: the idle sweep retries every minute.
  if (changed && unconfirmed) console.warn(`[runner] ${chatSessionId}: its harness close is unconfirmed, so the chat waits${problem ? `. ${problem}` : ''}`);
  if (changed) report(chatSessionId, { type: 'running', running: isRunning(chatSessionId) });
}

/**
 * Mutate the running flag and report it. Only reports when the value
 * actually changes, so a same-state update doesn't burn cycles downstream.
 */
function setRunning(chatSessionId: string, running: boolean): void {
  const wasRunning = state.runningSessions.has(chatSessionId);
  if (running) state.runningSessions.add(chatSessionId);
  else state.runningSessions.delete(chatSessionId);
  if (!running) state.runningSince.delete(chatSessionId);
  else if (!wasRunning) state.runningSince.set(chatSessionId, Date.now());
  if (state.harnessSessions.has(chatSessionId)) state.lastActivityAt.set(chatSessionId, Date.now());
  if (wasRunning !== running) report(chatSessionId, { type: 'running', running });
  if (!running) drainPendingRecycle(chatSessionId);
}

/**
 * Recompute "is this session working" from both signals and report the union.
 *
 * Our own dispatch count cannot see the whole picture: Claude Code ends the
 * root turn when it launches a background task, then opens a *new* turn by
 * itself once that task finishes. `send()` has long since resolved, so a
 * dispatch-counted session reads finished while the agent is visibly editing
 * files — measured at eleven minutes on a real session.
 *
 * agentex 0.0.37 reports those turns as `turn_start`/`turn_end`. Taking the
 * union rather than replacing the counter keeps providers that emit no turn
 * events (Codex, OpenCode) working exactly as before: they only ever
 * contribute the dispatch side.
 */
function drainPendingRecycle(chatSessionId: string): void {
  if (isRunning(chatSessionId)) return;
  // A goal it may still have starts more turns, so that doesn't wait for what runs in the background.
  if (!state.unclearedGoals.delete(chatSessionId) && (hasBackgroundTasks(chatSessionId) || !state.pendingRecycles.has(chatSessionId))) return;
  void recycleForModeChange(chatSessionId).catch((err) => console.error(`[runner] deferred recycle failed for ${chatSessionId}:`, err));
}

function refreshRunning(chatSessionId: string): void {
  const dispatching = (state.inflightCount.get(chatSessionId) ?? 0) > 0;
  setRunning(chatSessionId, dispatching || state.openStreamTurns.has(chatSessionId) || state.goalGaps.has(chatSessionId));
}

/**
 * Sessions the provider says have a turn open right now.
 *
 * Every `turn_start` is closed by exactly one `turn_end` — including the
 * paths that produce no `result` (a message the CLI cancels, discards, or
 * refuses) and session teardown — so this cannot leak a permanently-working
 * session the way a `result`-only close would.
 */
function trackTurnBoundary(chatSessionId: string, event: StreamEvent, live: boolean): void {
  const type = (event as { type?: string }).type;
  if (type === 'turn_start') {
    state.openStreamTurns.add(chatSessionId);
    endGoalGap(chatSessionId);
    const { trigger, raw, turnId } = event as { trigger?: string; raw?: { command_uuid?: unknown }; turnId?: unknown };
    if (live) streamTurnStarted(chatSessionId, typeof turnId === 'string' && turnId ? turnId : null, trigger === 'resume', state.sessionInfo.get(chatSessionId)?.folders);
    if (live && trigger === 'resume') report(chatSessionId, { type: 'own_turn_started' });
    const commandUuid = typeof raw?.command_uuid === 'string' ? raw.command_uuid : null;
    const sends = state.sendRuns.get(chatSessionId);
    state.openTurnOpeners.set(chatSessionId, {
      commandUuid,
      resume: trigger === 'resume',
      ...(commandUuid && sends?.has(commandUuid) ? { runId: sends.get(commandUuid) ?? null } : {}),
      startedAt: Date.now(),
    });
  } else if (type === 'turn_end') {
    const opener = state.openTurnOpeners.get(chatSessionId);
    if (opener?.resume) holdForNextGoalTurn(chatSessionId);
    state.openStreamTurns.delete(chatSessionId);
    state.openTurnOpeners.delete(chatSessionId);
    // A turn the harness started on its own has no send, so no run and no
    // `turn_result`. The home still needs its end: that turn may be the one
    // that needs the person (docs/chat-sessions.md, "Pings at the end of a turn").
    const { turnId, reason } = event as { turnId?: unknown; reason?: unknown };
    if (live) streamTurnEnded(chatSessionId);
    reportOwnTurnEnded(chatSessionId, opener, typeof turnId === 'string' ? turnId : '', typeof reason === 'string' ? reason : 'result');
  } else return;
  refreshRunning(chatSessionId);
}

function reportOwnTurnEnded(
  chatSessionId: string,
  opener: { resume: boolean; startedAt: number } | undefined,
  turnId: string,
  reason: string,
): void {
  if (!opener?.resume) return;
  report(chatSessionId, { type: 'own_turn_ended', turnId, startedAt: new Date(opener.startedAt).toISOString(), reason });
}

// ─── Goals ────────────────────────────────────────────────────
//
// docs/goals.md. The harness works toward the goal and says how it stands.
// This reports each change, and keeps a chat reading as working between two
// turns that are one piece of work.

/** How long after a turn toward a goal the next one can take to start. Codex takes a second or two. */
export const GOAL_GAP_MS = 15_000;

/** How long after Claude Code's turn its verdict on the goal can take to be read from its transcript. */
const GOAL_VERDICT_MS = 3_000;

/** How long Stop waits for the goal to be paused before it ends the turn anyway. */
const GOAL_PAUSE_MS = 2_000;

type GoalNews = Pick<GoalState, 'objective' | 'status'> & Partial<Pick<GoalState, 'reason' | 'blockedReason' | 'errorMessage'>>;

/** The goal changed, or was only checked again: reported when it reads differently. */
function noteGoal(chatSessionId: string, goal: GoalNews): void {
  const send = state.goalSends.get(chatSessionId);
  // The goal it replaces is taken away first, which isn't news.
  if (goal.status === 'cleared' && send?.setting) return;
  const next: GoalReport = {
    objective: goal.objective,
    status: goal.status,
    reason: goal.reason ?? goal.errorMessage ?? null,
    blockedReason: goal.blockedReason ?? null,
  };
  const last = state.goals.get(chatSessionId);
  const set = send?.objective.trim() === next.objective.trim() && send.setting;
  if (next.status === 'cleared') state.goals.delete(chatSessionId);
  else state.goals.set(chatSessionId, next);
  if (set || !last || (Object.keys(next) as (keyof GoalReport)[]).some((key) => last[key] !== next[key])) {
    report(chatSessionId, { type: 'goal', goal: next, ...(set ? { eventId: send.eventId } : {}) });
  }
  // After the goal, so whoever hears the chat went quiet knows how it stands.
  if (next.status !== 'active' && endGoalGap(chatSessionId)) refreshRunning(chatSessionId);
}

function workingTowardGoal(chatSessionId: string): boolean {
  return state.goals.get(chatSessionId)?.status === 'active';
}

/** A turn ended with the goal still on: Codex starts another in a moment, so the chat is still working. */
function holdForNextGoalTurn(chatSessionId: string): void {
  const harness = state.sessionInfo.get(chatSessionId)?.harness;
  if (!harness || harnessDefinition(harness).goals !== 'more_turns' || !workingTowardGoal(chatSessionId)) return;
  endGoalGap(chatSessionId);
  const timer = setTimeout(() => {
    state.goalGaps.delete(chatSessionId);
    refreshRunning(chatSessionId);
  }, GOAL_GAP_MS);
  timer.unref?.();
  state.goalGaps.set(chatSessionId, timer);
}

/** The caller refreshes the running flag, once it knows what follows. */
function endGoalGap(chatSessionId: string): boolean {
  clearTimeout(state.goalGaps.get(chatSessionId));
  return state.goalGaps.delete(chatSessionId);
}

function forgetGoal(chatSessionId: string): void {
  endGoalGap(chatSessionId);
  state.goals.delete(chatSessionId);
  state.goalSends.delete(chatSessionId);
  state.unclearedGoals.delete(chatSessionId);
}

/** Give the harness the goal, with the message that starts it. Returns the turn that began. */
async function sendGoal(chatSessionId: string, handle: AgentSession, objective: string, message: string, eventId: string | null): Promise<SendHandle> {
  const send = { objective, eventId, setting: true };
  state.goalSends.set(chatSessionId, send);
  try {
    const { turn, mechanism, armed } = await handle.setGoal(objective, { message });
    // It let go of the last one for this.
    state.unclearedGoals.delete(chatSessionId);
    if (!turn) throw new ExecutorError('unsupported', "The goal wasn't set.");
    if (armed && mechanism !== 'emulated') {
      const goal = handle.getGoal();
      if (goal) noteGoal(chatSessionId, goal);
    } else {
      // Agentex would judge the goal itself, with turns of its own in the
      // chat. The message is sent already, so it's an ordinary one.
      await handle.clearGoal();
      noteGoal(chatSessionId, { objective, status: 'active' });
      noteGoal(chatSessionId, {
        objective, status: 'blocked', blockedReason: 'refused',
        reason: "Goals are off in the agent's own settings on this computer, or it needs an update. It got your message as an ordinary one.",
      });
    }
    return turn;
  } catch (error) {
    send.setting = false;
    const left = handle.getGoal();
    // The goal before this one went, and then the new one didn't start.
    if (!left || left.status === 'cleared') noteGoal(chatSessionId, { objective: state.goals.get(chatSessionId)?.objective ?? '', status: 'cleared' });
    else if (left.status === 'active' && left.objective.trim() !== objective.trim()) {
      throw new ExecutorError('invalid_state', "The agent didn't confirm it let go of its last goal, so the new one wasn't set. Stop the agent, then try again.");
    }
    throw error;
  } finally {
    send.setting = false;
  }
}

/**
 * Have the harness pause its goal or drop it. False when it didn't confirm, so
 * it may go on toward the goal. Only closing its session is sure to stop it.
 */
async function letGo(chatSessionId: string, handle: AgentSession, how: 'pause' | 'clear'): Promise<boolean> {
  let failed = false;
  try {
    await (how === 'pause' ? handle.pauseGoal() : handle.clearGoal());
  } catch (error) {
    failed = true;
    console.warn(`[runner] could not ${how} the goal of ${chatSessionId}:`, error);
  }
  const status = handle.getGoal()?.status;
  // With no goal in sight, a failure means it never said whether it has one.
  if (!status) return !failed;
  return status !== 'active' && (how === 'pause' || status === 'cleared' || status === 'met');
}

/**
 * A session just opened may come back with a goal on. Codex goes straight back
 * to work on it, and Claude Code with the next message. One the person paused
 * or cleared while the session was closed is paused or cleared first, and work
 * already started on it is stopped.
 */
async function matchReopenedGoal(chatSessionId: string, handle: AgentSession, home: ChatGoal['status'] | null | undefined): Promise<void> {
  const goal = handle.getGoal?.();
  const on = goal?.status === 'active';
  // No goal can also be a harness that didn't say, which is asked again. With none, asking does nothing.
  const how = home === 'cleared' ? 'clear' : home && home !== 'active' && (on || !goal) ? 'pause' : null;
  if (how && !await letGo(chatSessionId, handle, how)) {
    // Off already, so only the clear is left to do. The next time it opens.
    if (goal && !on) return;
    await close(chatSessionId);
    throw new ExecutorError('invalid_state', `The agent didn't confirm its goal was ${how === 'clear' ? 'cleared' : 'paused'}, so this message wasn't sent. Send it again.`);
  }
  if (how && handle.state !== 'idle') await handle.interrupt();
  if (how === 'clear') noteGoal(chatSessionId, { objective: goal?.objective ?? '', status: 'cleared' });
  else if (on) noteGoal(chatSessionId, handle.getGoal() ?? goal);
}

/**
 * Stop means stop working toward the goal too. Otherwise Codex starts the next
 * turn. `interrupt` ends the turn, and doesn't wait long for the pause. The
 * goal reads paused from here on, because it will be: a harness that never
 * confirms has its session closed, whether or not it took the stop, and the
 * pause is made when it reopens.
 */
async function stopWithGoal(chatSessionId: string, handle: AgentSession, interrupt: () => Promise<void>): Promise<void> {
  if (!workingTowardGoal(chatSessionId)) return interrupt();
  const note = () => {
    const goal = handle.getGoal();
    if (goal) noteGoal(chatSessionId, goal.status === 'active' ? { ...goal, status: 'paused' } : goal);
  };
  const paused = letGo(chatSessionId, handle, 'pause');
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([paused, new Promise((resolve) => { timer = setTimeout(resolve, GOAL_PAUSE_MS); })]);
  clearTimeout(timer);
  note();
  const stopping = interrupt().then(() => null, (error: unknown) => ({ error }));
  if (await paused) {
    const refused = await stopping;
    if (refused) throw refused.error;
    return;
  }
  // The stop had as long as the pause to get through. Closing ends the turn as well.
  await Promise.race([stopping, new Promise((resolve) => { timer = setTimeout(resolve, GOAL_PAUSE_MS); })]);
  clearTimeout(timer);
  note();
  console.warn(`[runner] ${chatSessionId}'s goal wasn't confirmed paused, so its session is closing`);
  const { closed, error } = await close(chatSessionId);
  if (!closed) throw new ExecutorError('already_running', unconfirmedCloseRefusal(chatSessionId, error));
}

/** Claude Code's one turn is over, so the goal is met or the turn failed. Its verdict is read a moment later. */
async function goalVerdict(chatSessionId: string): Promise<void> {
  const deadline = Date.now() + GOAL_VERDICT_MS;
  while (workingTowardGoal(chatSessionId) && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 50));
}

/** Take the chat's goal away. The turn under way finishes, and no other follows it. */
export async function clearGoal(chatSessionId: string): Promise<void> {
  const handle = state.harnessSessions.get(chatSessionId);
  // Cleared when the session next opens (`matchReopenedGoal`).
  if (!handle) return;
  const objective = handle.getGoal()?.objective ?? '';
  if (await letGo(chatSessionId, handle, 'clear')) {
    noteGoal(chatSessionId, { objective, status: 'cleared' });
    return;
  }
  // It may start another turn toward the goal, so its session goes when this
  // one ends, with anything it left running. The home keeps the goal as
  // cleared, for when it reopens.
  state.goals.delete(chatSessionId);
  state.unclearedGoals.add(chatSessionId);
  if (endGoalGap(chatSessionId)) refreshRunning(chatSessionId);
  if (!isRunning(chatSessionId)) await recycleNow(chatSessionId);
}

/**
 * The run a chat's output belongs to right now: that of the message that
 * opened the harness turn in progress (P2 review fixes). Overlapping
 * messages each have their own run, and a turn's result is charged to the
 * run of the message it answers, not to the newest one sent.
 *
 * - A turn the harness names the opener of (Claude, through agentex) is that
 *   message's.
 * - A message folded into a turn already running is answered by that turn,
 *   which is charged once, to the message that opened it. The folded one's
 *   run finishes with the turn and is charged nothing.
 * - A turn the harness started on its own (a background task finishing) is
 *   no message's, and no run's.
 * - A harness that doesn't say: the oldest message still out, since each
 *   turn answers the messages in the order they were sent.
 */
export function producingRun(chatSessionId: string): string | null {
  const turn = state.openTurnOpeners.get(chatSessionId);
  if (turn?.resume) return null;
  if (turn?.runId !== undefined) return turn.runId;
  const sends = state.sendRuns.get(chatSessionId);
  if (!sends) return null;
  if (turn?.commandUuid && sends.has(turn.commandUuid)) return sends.get(turn.commandUuid) ?? null;
  for (const runId of sends.values()) return runId;
  return null;
}

function recordSend(chatSessionId: string, commandUuid: string, runId: string | null): void {
  let sends = state.sendRuns.get(chatSessionId);
  if (!sends) state.sendRuns.set(chatSessionId, (sends = new Map()));
  sends.set(commandUuid, runId);
  // The turn it opened may have started before the send returned.
  const turn = state.openTurnOpeners.get(chatSessionId);
  if (turn && turn.commandUuid === commandUuid) turn.runId = runId;
}

function forgetSend(chatSessionId: string, commandUuid: string): void {
  const sends = state.sendRuns.get(chatSessionId);
  if (!sends) return;
  sends.delete(commandUuid);
  if (sends.size === 0) state.sendRuns.delete(chatSessionId);
}

/**
 * Fold one provider-neutral or legacy Claude lifecycle event into the active
 * background-task snapshot. Returns true when membership or classification changed.
 *
 * Exported as a test seam. The chat-event row remains the durable record while
 * this in-memory index keeps rail snapshots cheap.
 */
export function _recordBackgroundTaskEvent(chatSessionId: string, event: unknown): boolean {
  const task = decodeBackgroundTaskEvent(event);
  if (!task) return false;

  let ids = state.backgroundTasks.get(chatSessionId);
  let changed = false;
  if (isActiveBackgroundTaskEvent(task)) {
    if (!ids) {
      ids = new Set();
      state.backgroundTasks.set(chatSessionId, ids);
    }
    if (!ids.has(task.taskId)) {
      ids.add(task.taskId);
      changed = true;
    }
    const facts = state.backgroundTaskFacts.get(chatSessionId) ?? new Map<string, ReturnType<typeof mergeTaskFacts>>();
    const previous = facts.get(task.taskId);
    const next = mergeTaskFacts(previous, task);
    // Report a command moving to the background, but skip ordinary progress.
    changed ||= !previous || previous.taskType !== next.taskType ||
      previous.parentTaskId !== next.parentTaskId || previous.backgrounded !== next.backgrounded;
    facts.set(task.taskId, next);
    state.backgroundTaskFacts.set(chatSessionId, facts);
  } else if (ids) {
    changed = ids.delete(task.taskId);
    state.backgroundTaskFacts.get(chatSessionId)?.delete(task.taskId);
    if (ids.size === 0) {
      state.backgroundTasks.delete(chatSessionId);
      state.backgroundTaskFacts.delete(chatSessionId);
    }
  }

  if (!changed) return false;
  report(chatSessionId, {
    type: 'background_tasks',
    active: state.backgroundTasks.has(chatSessionId),
    taskIds: Array.from(state.backgroundTasks.get(chatSessionId) ?? []),
    facts: Object.fromEntries(state.backgroundTaskFacts.get(chatSessionId) ?? []),
  });
  if (!state.backgroundTasks.has(chatSessionId) && state.pendingRecycles.has(chatSessionId)) setImmediate(() => drainPendingRecycle(chatSessionId));
  return true;
}

function clearBackgroundTasks(chatSessionId: string): void {
  state.backgroundTaskFacts.delete(chatSessionId);
  if (!state.backgroundTasks.delete(chatSessionId)) return;
  report(chatSessionId, { type: 'background_tasks', active: false, taskIds: [] });
}

/** Forget a torn-down session's turn state so it cannot read working forever. */
function clearStreamTurn(chatSessionId: string): void {
  const opener = state.openTurnOpeners.get(chatSessionId);
  state.openTurnOpeners.delete(chatSessionId);
  if (!state.openStreamTurns.delete(chatSessionId)) return;
  reportOwnTurnEnded(chatSessionId, opener, '', 'session_closed');
  refreshRunning(chatSessionId);
}

/**
 * Record the runtime command inventory from a provider `system/init`
 * event. First non-null wins — subsequent init events for the same
 * session don't overwrite, so a re-handshake mid-session doesn't
 * clobber the original inventory the UI is reconciling against.
 *
 * Exported with the underscore prefix as a test seam — production
 * code reaches this through the session's `onEvent` callback.
 */
export function _recordSessionInventory(chatSessionId: string, event: StreamEvent): void {
  const inventory = commandInventoryFromEvent(event);
  if (inventory && !state.sessionInventories.has(chatSessionId)) {
    state.sessionInventories.set(chatSessionId, inventory);
    if (state.harnessSessions.has(chatSessionId)) report(chatSessionId, { type: 'inventory', inventory });
  }
}

/** Live and starting sessions, for Home lifecycle controls. No database policy lives here. */
export function listLiveHarnessSessions(): string[] {
  return [...new Set([...state.harnessSessions.keys(), ...startingSessions.keys()])];
}

/** Test seam: put a handle in the session cache as if it had spawned. */
export function _cacheHarnessSession(chatSessionId: string, handle: AgentSession): void {
  state.harnessSessions.set(chatSessionId, handle);
}

/** Test / dev escape hatch: drop everything. Not for production paths. */
export function _resetExecutorState(): void {
  // Retire every token handed out before the reset. The monotonic allocator is
  // deliberately not reset, so a late finalizer can never match new work.
  state.nextDispatchGeneration++;
  state.harnessSessions.clear();
  state.unconfirmedCloses.clear();
  state.closeProblems.clear();
  state.eventOwners.clear();
  closingSessions.clear();
  harnessCloses.promises = new WeakMap();
  state.sessionInfo.clear();
  state.runningSessions.clear();
  state.runningSince.clear();
  state.inflightCount.clear();
  state.activeDispatchCount.clear();
  state.dispatchGenerations.clear();
  state.interruptGenerations.clear();
  state.backgroundTasks.clear();
  state.backgroundTaskFacts.clear();
  state.openStreamTurns.clear();
  state.sessionInventories.clear();
  state.pendingRecycles.clear();
  state.lastActivityAt.clear();
  state.sendRuns.clear();
  state.openTurnOpeners.clear();
  for (const timer of state.goalGaps.values()) clearTimeout(timer);
  state.goalGaps.clear();
  state.goals.clear();
  state.goalSends.clear();
  startingSessions.clear();
}

// ─── Liveness ─────────────────────────────────────────────────

/**
 * True when a cached AgentSession exists AND its underlying subprocess
 * looks alive. False when there's no cache, the SDK self-reports
 * `state === 'closed'`, or the subprocess has exited/been killed.
 *
 * Health checks call this to distinguish "agent is processing" from
 * "handle is a corpse." The proc inspection is a defensive belt — the
 * SDK's exit handler should set state to 'closed', but the dns-tunnel
 * incident (May 2026) showed that signal can be missed.
 *
 * TODO(agentex): the `proc` peek reaches through `as unknown as` into
 * SDK internals. Push an `isAlive()` (or expose `proc` officially) on
 * `AgentSession` upstream so this layer doesn't have to. If the SDK
 * ever renames the field, we silently degrade to trusting `state`
 * alone — which is the failure mode we're working around in the
 * first place.
 */
export function isHarnessSessionAlive(chatSessionId: string): boolean {
  const handle = state.harnessSessions.get(chatSessionId);
  if (!handle) return false;
  if (state.unconfirmedCloses.has(chatSessionId) || closingSessions.has(chatSessionId)) return true;
  if (handle.state === 'closed') return false;
  const proc = harnessProcessOf(handle);
  if (!proc) return true;
  if (proc.exitCode !== null && proc.exitCode !== undefined) return false;
  if (proc.signalCode) return false;
  return true;
}

/**
 * The harness's own process, for the providers that run one per session
 * (Claude, Codex, Pi, ACP). A provider that runs one per turn reports each
 * through `onLifecycle` instead, and OpenCode's shared server is neither.
 * Same TODO(agentex) as above: reads SDK internals until `AgentSession`
 * exposes its process.
 */
function harnessProcessOf(
  handle: AgentSession,
): { pid?: number; killed?: boolean; exitCode?: number | null; signalCode?: string | null } | undefined {
  return (handle as unknown as { proc?: { pid?: number; killed?: boolean; exitCode?: number | null; signalCode?: string | null } | null }).proc ?? undefined;
}

/**
 * Drop a cached AgentSession without awaiting its close. Used by
 * health-check recovery when we've detected the handle is dead — the
 * subprocess is already gone, so there's nothing to gracefully shut
 * down. Next dispatch lazily spawns a fresh one.
 */
export function invalidateHarnessSession(chatSessionId: string): void {
  if (state.unconfirmedCloses.has(chatSessionId) || closingSessions.has(chatSessionId)) return;
  state.eventOwners.delete(chatSessionId);
  state.pendingRecycles.delete(chatSessionId);
  state.harnessSessions.delete(chatSessionId);
  state.sessionInfo.delete(chatSessionId);
  state.lastActivityAt.delete(chatSessionId);
  state.sessionInventories.delete(chatSessionId);
  harnessClosed(chatSessionId);
  forgetGoal(chatSessionId);
  clearBackgroundTasks(chatSessionId);
  clearStreamTurn(chatSessionId);
}

/**
 * Reset inflight count and runtime flag for a session. Health check
 * uses this after confirming a subprocess is dead — the in-memory
 * accounting drifted past whatever a send's finally would have
 * cleared, so we force it back to zero.
 */
export function forceClearInflight(chatSessionId: string): void {
  endGoalGap(chatSessionId);
  advanceDispatchGeneration(chatSessionId);
  state.inflightCount.delete(chatSessionId);
  state.activeDispatchCount.delete(chatSessionId);
  setRunning(chatSessionId, false);
}

// ─── Inflight reference counting ──────────────────────────────
//
// Concurrent send lets multiple sends overlap: the user types a follow-up
// while the previous turn is still in flight, the second send enters while
// the first is awaiting `result`. A plain `runningSessions.add/.delete` Set
// flips off the moment any one send finishes — even while peers are
// outstanding — causing the runtime-status SSE to flicker false and the UI's
// Stop button to revert to Send mid-turn. Counting solves it: the public
// `runningSessions` Set only transitions on 0→1 (start) and N→0 (everyone's
// done), so SSE subscribers see clean edges.

export type DispatchLifecycleRefKind = 'preparation' | 'active';

export interface DispatchLifecycleRef {
  readonly generation: number;
  readonly kind: DispatchLifecycleRefKind;
}

function currentDispatchGeneration(chatSessionId: string): number {
  const existing = state.dispatchGenerations.get(chatSessionId);
  if (existing !== undefined) return existing;
  const next = ++state.nextDispatchGeneration;
  state.dispatchGenerations.set(chatSessionId, next);
  return next;
}

function interruptGeneration(chatSessionId: string): number {
  const existing = state.interruptGenerations.get(chatSessionId);
  if (existing !== undefined) return existing;
  const next = ++state.nextDispatchGeneration;
  state.interruptGenerations.set(chatSessionId, next);
  return next;
}

function advanceDispatchGeneration(chatSessionId: string): number {
  const next = ++state.nextDispatchGeneration;
  state.dispatchGenerations.set(chatSessionId, next);
  return next;
}

function startInflight(chatSessionId: string, kind: DispatchLifecycleRefKind): DispatchLifecycleRef {
  const next = (state.inflightCount.get(chatSessionId) ?? 0) + 1;
  state.inflightCount.set(chatSessionId, next);
  if (next === 1) refreshRunning(chatSessionId);
  return { generation: currentDispatchGeneration(chatSessionId), kind };
}

function endInflight(chatSessionId: string, ref: DispatchLifecycleRef): void {
  if (state.dispatchGenerations.get(chatSessionId) !== ref.generation) return;
  const cur = state.inflightCount.get(chatSessionId) ?? 0;
  const next = cur - 1;
  if (next <= 0) {
    state.inflightCount.delete(chatSessionId);
    // Not necessarily idle: a provider-initiated turn may still be open.
    refreshRunning(chatSessionId);
  } else {
    state.inflightCount.set(chatSessionId, next);
  }
}

/**
 * Hold the public runtime flag across asynchronous preparation that happens
 * before a send enters its own lifecycle. The messages route persists and
 * acknowledges a user event before worktree repair and provider checks finish.
 * Counting this preparation prevents a false idle gap and balances safely with
 * the nested send count, including concurrent sends.
 */
export function beginDispatchPreparation(chatSessionId: string): DispatchLifecycleRef {
  return startInflight(chatSessionId, 'preparation');
}

export function endDispatchPreparation(chatSessionId: string, ref: DispatchLifecycleRef): void {
  if (ref.kind !== 'preparation') return;
  endInflight(chatSessionId, ref);
}

/**
 * Enter the provider-send portion of a dispatch. Preparation references are
 * intentionally excluded from the concurrency check. The messages route owns
 * one before it sends, so treating preparation as an active send would reject
 * every first request for providers without concurrent send.
 *
 * Exported as a narrow test seam for the accounting invariant.
 */
export function _beginActiveDispatch(chatSessionId: string, concurrentSendSupported: boolean): DispatchLifecycleRef {
  if (!concurrentSendSupported && state.activeDispatchCount.has(chatSessionId)) {
    throw new ExecutorError('already_running', 'This provider does not support concurrent send.');
  }
  state.activeDispatchCount.set(chatSessionId, (state.activeDispatchCount.get(chatSessionId) ?? 0) + 1);
  return startInflight(chatSessionId, 'active');
}

/** Complete one provider send while preserving any preparation references. */
export function _endActiveDispatch(chatSessionId: string, ref: DispatchLifecycleRef): void {
  if (ref.kind !== 'active' || state.dispatchGenerations.get(chatSessionId) !== ref.generation) return;
  const current = state.activeDispatchCount.get(chatSessionId) ?? 0;
  if (current <= 0) return;
  if (current === 1) state.activeDispatchCount.delete(chatSessionId);
  else state.activeDispatchCount.set(chatSessionId, current - 1);
  endInflight(chatSessionId, ref);
}

// ─── Sending ──────────────────────────────────────────────────

/**
 * Before a send starts a harness, the chat's previous one must be confirmed
 * stopped: two harnesses on one chat would both write its worktree and
 * transcript. Idle cleanup and settings recycling in flight are invisible to
 * a sender, which joins them. A close that couldn't be confirmed earlier is
 * retried here, exactly as Restart chat would, so the sender's message is
 * the recovery and nobody has to know a process was involved. Each send
 * makes one fresh attempt, a joined close counting as it, and refuses only
 * when the old harness still won't confirm.
 */
async function confirmPreviousClose(chatSessionId: string): Promise<void> {
  let attempted = false;
  let error: string | undefined;
  for (;;) {
    const closing = closingSessions.get(chatSessionId);
    if (closing) {
      ({ error } = await closing);
      attempted = true;
      continue;
    }
    if (!state.unconfirmedCloses.has(chatSessionId)) return;
    if (attempted) throw new ExecutorError('already_running', unconfirmedCloseRefusal(chatSessionId, error));
    attempted = true;
    ({ error } = await close(chatSessionId));
  }
}

/** A live handle for the chat, dropping a dead one on the way. */
function liveHandle(chatSessionId: string): AgentSession | null {
  const cached = state.harnessSessions.get(chatSessionId);
  // Rechecked at the handle, after preparation: a close can fail in between.
  if (state.unconfirmedCloses.has(chatSessionId)) throw new ExecutorError('already_running', unconfirmedCloseRefusal(chatSessionId));
  if (!cached) return null;
  if (isHarnessSessionAlive(chatSessionId)) return cached;
  // Stale corpse: the SDK or our liveness probe knows the subprocess is
  // gone. Drop it so the send starts a fresh one. Returning dead handles
  // produced silent "Session is closed" throws on the very next send.
  invalidateHarnessSession(chatSessionId);
  return null;
}

/**
 * The latest usage reading this live chat's harness reported, without
 * opening a session or asking for one (docs/send-later.md). Codex's limit
 * text sometimes says only "Try again later.", and its windows' resets are
 * then the best answer.
 */
export function chatRateLimitSnapshot(chatSessionId: string) {
  if (state.unconfirmedCloses.has(chatSessionId) || closingSessions.has(chatSessionId)) return null;
  const handle = isHarnessSessionAlive(chatSessionId) ? state.harnessSessions.get(chatSessionId) : undefined;
  return handle?.rateLimits?.getSnapshot().value ?? null;
}

/**
 * Send a message into the chat's harness, starting it from the spec when
 * there's no live session. Resolves once the harness accepted the message.
 * The turn's end is reported as `turn_result`, after the running flag for
 * this send has been released.
 *
 * Concurrent send (Claude + Codex): callable mid-turn. The CLI's own queue
 * handles ordering — Claude drains queued messages into the active turn as
 * `<system-reminder>` attachments on the next tool result; Codex merges
 * them as additional userMessage items in the same turn. Providers without
 * concurrent send (Cursor, OpenCode) reject an overlapping send with
 * `already_running`.
 */
export async function send(req: SendRequest): Promise<SendResult> {
  const { chatSessionId } = req;
  await confirmPreviousClose(chatSessionId);
  if (req.signal?.aborted) throw new ExecutorError('invalid_state', 'It was given up before it was sent.');
  const preparation = beginDispatchPreparation(chatSessionId);
  try { return await sendPrepared(req); }
  finally { endDispatchPreparation(chatSessionId, preparation); }
}

async function sendPrepared(req: SendRequest): Promise<SendResult> {
  const { chatSessionId } = req;
  const admittedGeneration = interruptGeneration(chatSessionId);
  const assertNotInterrupted = () => {
    if (interruptGeneration(chatSessionId) !== admittedGeneration) throw new ExecutorError('invalid_state', 'Interrupted before the message was sent.');
  };
  if (req.admission && !await req.admission()) throw new ExecutorError('unsupported', 'This result operation is no longer eligible to send.');
  const live = liveHandle(chatSessionId);
  const info = live ? state.sessionInfo.get(chatSessionId) : undefined;
  const harness = info?.harness ?? req.spec?.harness;
  const cwd = info?.cwd ?? req.spec?.cwd;
  if (!harness || (!live && !req.spec)) return { status: 'needs_spec' };

  const runtime = await getHarnessRuntime(harness, { cwd });
  if (!runtime.capabilities.sessions.supported) {
    throw new ExecutorError('unsupported', runtime.capabilities.sessions.reason ?? `${harness} sessions are unavailable`);
  }
  assertNotInterrupted();
  const ref = _beginActiveDispatch(chatSessionId, runtime.capabilities.concurrentSend.supported);
  let result: Promise<unknown>;
  let commandUuid: string;
  try {
    if (!live) warmUp(sessionFolders(req.spec!));
    const handle = live ?? (await startSessionOnce(req.spec!, req.admission));
    // Starting a session can take a while: the sender may have given up
    // meanwhile. The session stays, for the next message.
    if (req.signal?.aborted) throw new ExecutorError('invalid_state', 'It was given up before it was sent.');
    if (req.admission && !await req.admission()) {
      if (state.sessionInfo.get(chatSessionId)?.readOnlyReview) await close(chatSessionId);
      throw new ExecutorError('unsupported', 'This result operation ended while its runtime was starting.');
    }
    if (!live && !req.goal) await matchReopenedGoal(chatSessionId, handle, req.goalStatus);
    assertNotInterrupted();
    const currentInfo = state.sessionInfo.get(chatSessionId);
    const assigned = currentInfo?.readOnlyReview;
    if (assigned && (req.runId !== assigned.runId || req.message !== assigned.message)) {
      throw new ExecutorError('unsupported', 'A reviewer may submit only its saved exact assignment.');
    }
    const currentStanding = req.currentStandingInstructions?.() ?? req.standingInstructions ?? req.spec?.standingInstructions;
    const native = providerDeliversSessionInstructions(harnessDefinition(harness).agentexProviderId);
    if (currentInfo && currentStanding !== undefined && currentStanding !== currentInfo.standingInstructions) currentInfo.requiresMessageSnapshot = true;
    const fallbackInstructions = !native || currentInfo?.requiresMessageSnapshot
      ? [currentStanding, currentInfo?.messagePreamble].filter(Boolean).join('\n\n') || null
      : null;
    const instructions = [fallbackInstructions, currentInfo?.conversationInstructions].filter(Boolean).join('\n\n') || null;
    // The last thing before the message: a picture of the folders, taken when
    // nothing this turn does can be in it yet (docs/turn-changes-and-restore.md).
    // Everything that could refuse the send is checked again after it.
    await beforeTurn(chatSessionId, { turnId: req.turnId, sourceEventId: req.sourceEventId ?? null, runId: req.runId }, currentInfo?.folders)
      .catch((error: unknown) => { throw error instanceof FolderReservedError ? new ExecutorError('invalid_state', error.message) : error; });
    const selected = await resolveSelectedSkills(req.message,
      { cwd: currentInfo?.cwd ?? cwd!, harness, skillDirs: currentInfo?.skillDirs, inventory: state.sessionInventories.get(chatSessionId), selectedSkillNames: req.selectedSkillNames });
    assertNotInterrupted();
    if (req.signal?.aborted) throw new ExecutorError('invalid_state', 'It was given up before it was sent.');
    if (req.admission && !await req.admission()) throw new ExecutorError('unsupported', 'This request ended while its selected skills were loading.');
    const wrapped = withAppSessionInstructions(withFirstTurnPreamble(selected.message, takeFirstTurnPreamble(handle)), instructions);
    const message = selected.nativeCommand ? `${selected.nativeCommand}${wrapped ? ` ${wrapped}` : ''}` : wrapped;
    req.beforeSend?.(message);
    const provisional = `turn:${req.turnId}`;
    recordSend(chatSessionId, provisional, req.runId);
    report(chatSessionId, { type: 'producing_run', runId: producingRun(chatSessionId) });
    const sent = req.goal
      ? await sendGoal(chatSessionId, handle, req.goal.objective, message, req.sourceEventId ?? null)
      : await handle.send(message);
    result = sent.result;
    // A harness that names no message still has its sends kept apart.
    commandUuid = sent.uuid ?? `turn:${req.turnId}`;
    turnAccepted(chatSessionId, req.turnId, sent.uuid ?? null);
    // Before the turn's output can be stamped: a turn it opens is its run's.
    const sends = state.sendRuns.get(chatSessionId);
    if (sends) state.sendRuns.set(chatSessionId, new Map([...sends].map(([key, value]) => [key === provisional ? commandUuid : key, value])));
    report(chatSessionId, { type: 'producing_run', runId: producingRun(chatSessionId) });
    if (req.runId) report(chatSessionId, { type: 'input_accepted', runId: req.runId, producingRunId: producingRun(chatSessionId), deliveryIds: req.coordinationDeliveryIds });
  } catch (err) {
    turnNotSent(chatSessionId, req.turnId);
    forgetSend(chatSessionId, `turn:${req.turnId}`);
    _endActiveDispatch(chatSessionId, ref);
    throw err;
  }
  void result.then(
    async (value) => {
      if (harnessDefinition(harness).goals === 'one_turn' && workingTowardGoal(chatSessionId)) await goalVerdict(chatSessionId);
      const turn = value as { status?: string; summary?: string | null; errorCode?: string; errorMessage?: string } | null;
      // A turn the person stopped ends normally: its run completes and the
      // dispatch resolves. Every other unfinished status is a failure, and a
      // result operation must complete to count.
      const stopped = turn?.status === 'aborted' && !req.stopIsFailure;
      const error = turn?.status && turn.status !== 'completed' && !stopped
        ? turn.errorMessage ?? `The ${req.stopIsFailure ? 'result operation' : 'turn'} ended with runtime status ${turn.status}.`
        : null;
      // Antigravity reports its quota stop only on the turn's result, so the
      // limit gets its transcript row here, before the turn ends
      // (docs/send-later.md).
      if (harness === 'antigravity' && error && (turn?.errorCode === 'rate_limited'
        || (turn?.errorCode === 'process_exited' && isRateLimitFailure(error)))) {
        try {
          await runnerSink().writer.write(redactHarnessRuntimeValue({
            sessionId: chatSessionId,
            role: 'system',
            source: 'rate_limit',
            toolIsError: true,
            content: error,
            raw: { providerType: harness, errorCode: turn.errorCode },
          }));
        } catch (writeError) {
          console.warn('[runner] could not record the Antigravity usage limit:', writeError);
        }
      }
      finishTurn(req, ref, error, commandUuid, turn?.summary ?? null, stopped);
    },
    (err: unknown) => finishTurn(req, ref, err instanceof Error ? err.message : String(err), commandUuid),
  );
  return { status: 'delivered' };
}

function finishTurn(req: SendRequest, ref: DispatchLifecycleRef, error: string | null, commandUuid: string, summary: string | null = null, stopped = false): void {
  turnEnded(req.chatSessionId, req.turnId, error !== null ? 'failed' : stopped ? 'stopped' : 'completed');
  forgetSend(req.chatSessionId, commandUuid);
  report(req.chatSessionId, { type: 'producing_run', runId: producingRun(req.chatSessionId) });
  if (error === null && !stopped) holdForNextGoalTurn(req.chatSessionId);
  _endActiveDispatch(req.chatSessionId, ref);
  report(req.chatSessionId, { type: 'turn_result', turnId: req.turnId, runId: req.runId, ok: error === null, error, summary, ...(stopped ? { stopped: true } : {}) });
}

/**
 * Briefs waiting to ride the first message of a freshly spawned session,
 * for harnesses that drop session instructions (agent-main-chat.ts). Keyed
 * by the handle, so a recycled session never inherits a stale one.
 */
const firstTurnPreambles = processState('runner.first-turn-preambles', () => new WeakMap<AgentSession, string>());

function takeFirstTurnPreamble(handle: AgentSession): string | null {
  const preamble = firstTurnPreambles.get(handle) ?? null;
  if (preamble) firstTurnPreambles.delete(handle);
  return preamble;
}

/**
 * Sessions being started, per chat. Two messages sent to a chat with no live
 * session would otherwise each start a harness: the second replaced the
 * first, whose process was then never tracked or closed, and the two
 * messages went to different native sessions. The second waits for the
 * first's start instead.
 */
const STARTING_KEY = Symbol.for('@ri/runner-starting-sessions');
const startingRef = globalThis as unknown as { [STARTING_KEY]?: Map<string, Promise<AgentSession>> };
if (!startingRef[STARTING_KEY]) startingRef[STARTING_KEY] = new Map();
const startingSessions = startingRef[STARTING_KEY]!;

/** Whether the chat's harness is on its way up. It has no session to look at yet, and it isn't dead. */
export const isHarnessStarting = (chatSessionId: string) => startingSessions.has(chatSessionId);

function startSessionOnce(spec: SessionSpec, admission?: () => boolean | Promise<boolean>): Promise<AgentSession> {
  const inFlight = startingSessions.get(spec.chatSessionId);
  if (inFlight) return inFlight;
  const starting = startSession(spec, admission).finally(() => {
    if (startingSessions.get(spec.chatSessionId) === starting) startingSessions.delete(spec.chatSessionId);
  });
  startingSessions.set(spec.chatSessionId, starting);
  return starting;
}

/** A reference folder as this device resolved it, for the prompt block and the flags. */
function asReferenceFolder(ref: EnvironmentReference) {
  return { alias: ref.alias, absolutePath: ref.path!, description: ref.description, git: null, readOnly: ref.readOnly ?? null };
}

/**
 * The folders this chat's turns are pictured in: its own and the linked ones
 * agents may change. Only an execution has any. A main chat runs in the app's
 * folder or must not write, and a reviewer only reads.
 */
function sessionFolders(spec: SessionSpec): SessionFolders | null {
  if (spec.sessionType !== 'execution' || spec.readOnlyReview) return null;
  const references = spec.agentFolders ? resolveAgentFolders(spec.agentFolders).references : spec.environment?.references ?? [];
  return {
    harness: spec.harness,
    roots: [
      { path: spec.cwd, label: null },
      ...references.flatMap((ref) => (ref.state === 'ready' && ref.path && !ref.readOnly ? [{ path: ref.path, label: ref.alias }] : [])),
    ],
  };
}

/** Spawn the harness for a spec. The home decided what it needs; this adds what only this device knows. */
async function startSession(spec: SessionSpec, admission?: () => boolean | Promise<boolean>): Promise<AgentSession> {
  const providerType = harnessDefinition(spec.harness).agentexProviderId;
  const provider = getProvider(providerType);
  if (!provider.createSession) {
    throw new ExecutorError('unsupported', `Provider "${providerType}" does not implement multi-turn createSession`);
  }

  const [runtimeContext, runtime] = await Promise.all([
    runtimeContextForHarness(spec.harness, { cwd: spec.cwd }),
    getHarnessRuntime(spec.harness, { cwd: spec.cwd }),
  ]);
  if (!runtime.capabilities.sessions.supported) {
    throw new ExecutorError('unsupported', runtime.capabilities.sessions.reason ?? `${providerType} sessions are unavailable`);
  }
  // Translate the app-native permission mode into harness config at the one
  // boundary that owns it (see permission-map.ts). auto_all/plan ride agentex's
  // generic skipPermissions/planMode; ask/auto_edits become Claude flags.
  if (spec.readOnlyReview && (!runtime.capabilities.planMode.supported
    || (spec.effort && !runtime.capabilities.reasoningEffort.supported)
    || (spec.modelVariant && !runtime.capabilities.modelVariants.supported))) {
    throw new ExecutorError('unsupported', 'This reviewer cannot apply its saved read-only settings.');
  }
  const perm = harnessPermissionConfig(spec.readOnlyReview ? 'plan' : spec.permissionMode, providerType, {
    planMode: runtime.capabilities.planMode.supported,
  });
  const config: ProviderConfig = {
    ...runtimeContext.config,
    unattendedPermissionPolicy: 'deny',
    // The agent's own to-do list, which each harness ships switched off: it
    // is Progress at the end of the chat (lib/executions/plan.ts).
    planTools: true,
    ...(perm.skipPermissions ? { skipPermissions: true } : {}),
    ...(perm.planMode ? { planMode: true } : {}),
  };
  if (spec.model) config.model = spec.model;
  if (spec.modelVariant && runtime.capabilities.modelVariants.supported) config.modelVariant = spec.modelVariant;
  // Canonical id straight through. agentex owns the per-provider vocabulary
  // and translates at the flag boundary.
  if (spec.effort && runtime.capabilities.reasoningEffort.supported) config.effort = spec.effort;
  if (spec.serviceTier) {
    if (!runtime.capabilities.serviceTiers?.supported) {
      throw new ExecutorError('unsupported', 'Speed selection is unavailable for this harness on this device. Update it or choose another model.');
    }
    // Agentex validates this exact model, CLI, account routing and config before inference.
    config.serviceTier = spec.serviceTier;
  }
  if (spec.ultracode !== undefined && harnessHasUltracode(spec.harness)) {
    if (spec.ultracode && !runtime.capabilities.ultracode?.supported) {
      throw new ExecutorError('unsupported', runtime.capabilities.ultracode?.reason ?? 'Ultracode is unavailable on this device. Update Claude Code there or turn Ultracode off.');
    }
    // Off is sent too, so an `ultracode` in the person's own Claude settings
    // can't turn on what the chat shows as off.
    config.ultracode = spec.ultracode;
  }
  if (spec.strictMcpConfig) config.strictMcpConfig = true;
  if (spec.mcpServers.length > 0) config.mcpServers = spec.mcpServers;
  const disallowedTools = [...spec.disallowedTools];
  const referenceArgs: string[] = [];
  let instructions = spec.instructions;
  const firstTurnPreamble = spec.firstTurnPreamble;
  let messagePreamble = spec.messagePreamble ?? null;
  // A session elsewhere: the agent's folders as the home records them on
  // this device, checked here and now, once, and the reference folders
  // wired from that (docs/homes-spec.md §4.1). One that isn't there isn't
  // wired. The environment below shows the same paths.
  const agentFolders = spec.agentFolders ? resolveAgentFolders(spec.agentFolders) : null;
  if (agentFolders) {
    const refs = agentFolders.references.flatMap((ref) => (ref.state === 'ready' && ref.path ? [asReferenceFolder(ref)] : []));
    const refConfig = buildReferenceFolderSessionConfig(refs);
    if (refConfig.instructions) {
      const wiring = referenceFolderProviderWiring(refConfig, providerType);
      if (wiring.deliversInstructions) instructions = [instructions, refConfig.instructions].filter(Boolean).join('\n\n');
      else messagePreamble = [messagePreamble, refConfig.instructions].filter(Boolean).join('\n\n');
      referenceArgs.push(...wiring.extraArgs);
      disallowedTools.push(...wiring.disallowedTools);
      if (wiring.delivery !== 'full') {
        console.warn(
          wiring.delivery === 'prompt-only'
            ? `[runner] ${refConfig.readOnlyDirs.length} read-only linked folder(s) on provider "${providerType}": announced, not fenced off.`
            : `[runner] ${refs.length} linked folder(s) on provider "${providerType}": not delivered.`,
        );
      }
    }
  }
  if (disallowedTools.length > 0) config.disallowedTools = disallowedTools;
  // An execution's environment, resolved here and now: written beside the
  // instructions, and added to them where the harness reads instructions.
  if (spec.environment) {
    try {
      const environment = await resolveEnvironment({ ...spec.environment, cwd: spec.cwd }, new Date(), agentFolders ?? undefined);
      const file = writeSessionEnvironment(spec.chatSessionId, environment);
      if (providerDeliversSessionInstructions(providerType)) {
        instructions = [instructions, renderEnvironment(environment, file)].filter(Boolean).join('\n\n');
      } else messagePreamble = [messagePreamble, renderEnvironment(environment, file)].filter(Boolean).join('\n\n');
    } catch (err) {
      // Never worth losing the session over.
      console.warn('[runner] failed to resolve the execution environment:', err);
    }
  }
  if (instructions) config.instructionsFile = writeSessionInstructions(spec.chatSessionId, instructions);
  const extraArgs = [...perm.extraArgs, ...spec.extraArgs, ...referenceArgs];
  if (extraArgs.length > 0) config.extraArgs = extraArgs;

  // Shipped skills are discovered from the app root or the user's explicit
  // global install. Never pass them through skillDirs here. The Codex provider
  // materializes configured skillDirs inside the project, which previously
  // left an app-owned .agents/skills/tasks-notes symlink in every workspace.
  // Clean that legacy link only when it points to our shipped skill.
  if (spec.cleanLegacySkillLinks) {
    try {
      const cleanup = await removeOwnedProjectSkillLinks(spec.cwd);
      if (cleanup.entries.some((entry) => entry.status === 'error')) {
        console.warn('[runner] failed to clean one or more legacy project skill links');
      }
    } catch (err) {
      console.warn('[runner] failed to clean legacy project skill links:', err);
    }
  }

  // Author-neutral user-skill paths:
  //   - Ri's: <app-root>/skills/<name>/SKILL.md, less the ones the home
  //     left out for this chat (spec.excludeSkills)
  //   - Workspace: <workspace>/.ri/skills/<name>/SKILL.md (workspace wins
  //     on name collision)
  //   - Any the home added for this chat (spec.extraSkillDirs).
  // Global and project skills the harness reads itself. See
  // src/lib/executor/skills.ts and docs/skills.md.
  const skillDirs = resolveSkillDirsForSession(spec.cwd, { exclude: spec.excludeSkills, extra: spec.extraSkillDirs });
  if (skillDirs.length > 0) {
    if (spec.attachUserSkills) config.skillDirs = skillDirs;
    else {
      console.warn(
        `[runner] agent main chat on provider "${providerType}": user skills are not attached, ` +
          "because this harness would write them into the agent's folder.",
      );
    }
  }

  const chatSessionId = spec.chatSessionId;
  // Never two harnesses on one chat: one a previous server left running, or
  // one of ours we lost track of, is stopped before this one starts
  // (harness-processes.ts). Throws rather than start beside one that won't stop.
  let strays: number[];
  try { strays = await stopStrayHarness(chatSessionId); }
  catch (error) {
    setCloseUnconfirmed(chatSessionId, true, error instanceof Error ? error.message : String(error));
    throw error;
  }
  if (strays.length > 0) {
    console.warn(`[runner] stopped ${strays.length} earlier harness process(es) still running for ${chatSessionId}: ${strays.join(', ')}`);
  }
  const recordProcess = (pid: number) =>
    recordHarnessProcess(chatSessionId, pid).catch((err: unknown) => {
      console.warn(`[runner] couldn't record the harness process for ${chatSessionId}:`, err);
    });
  if (admission && !await admission()) throw new ExecutorError('unsupported', 'This result operation ended before its runtime could start.');
  const env = { ...runtimeContext.env, ...spec.env };
  // A fork's first message: its harness goes on in a copy of the other conversation.
  const forkOf = spec.nativeSessionId ? null : spec.fork ?? null;
  const opened = forkOf ? await openFork(provider, forkOf, { cwd: spec.cwd, env, config }) : null;
  if (opened?.extraArgs.length) config.extraArgs = [...(config.extraArgs ?? []), ...opened.extraArgs];
  const resumes = spec.nativeSessionId ?? opened?.sessionId;
  /** The chat's own conversation, never the one it was copied from, which is another chat's. */
  const own = (nativeSessionId: string | null | undefined) => (nativeSessionId === forkOf?.sessionId ? null : nativeSessionId);
  const pendingOwner = {};
  state.eventOwners.set(chatSessionId, pendingOwner);
  const handle = await provider.createSession({
    cwd: spec.cwd,
    env,
    sessionParams: resumes ? { sessionId: resumes } : undefined,
    config: Object.keys(config).length > 0 ? config : undefined,
    // A provider that runs a process per turn reports each one here.
    onLifecycle: (event) => {
      if (event.phase === 'running') void recordProcess(event.pid);
    },
    onUserInputRequest: req => state.eventOwners.get(chatSessionId) === pendingOwner
      ? handleUserInputRequest(chatSessionId, req, !!spec.readOnlyReview, pendingOwner)
      : Promise.resolve({ allow: false, reason: 'This harness session has closed.' }),
    onEvent: async (event) => {
      if (state.eventOwners.get(chatSessionId) !== pendingOwner) return;
      try {
        const safeEvent = redactHarnessRuntimeValue(event);
        // Account limits are per harness, not per chat (harness/rate-limits.ts).
        if (safeEvent.type === 'rate_limits') runnerSink().rateLimits?.(spec.harness, safeEvent.update);
        if (safeEvent.type === 'title_changed' && !safeEvent.parentToolCallId) {
          if (safeEvent.title) report(chatSessionId, { type: 'native_title', title: safeEvent.title });
          return;
        }
        if (safeEvent.type === 'goal_status') noteGoal(chatSessionId, safeEvent);
        _recordSessionInventory(chatSessionId, safeEvent);
        state.lastActivityAt.set(chatSessionId, Date.now());
        await persistStreamEvent(chatSessionId, safeEvent, runnerSink().writer, { trackBackgroundTaskRuntime: true });
        reportNativeSession(chatSessionId, own(safeEvent.sessionId));
      } catch (err) {
        // One bad event shouldn't crash the whole turn — log and keep going.
        console.error(`[runner] failed to report event for ${chatSessionId}:`, err);
      }
    },
  });

  // Written down before the first message reaches it.
  const pid = harnessProcessOf(handle)?.pid;
  if (pid) await recordProcess(pid);

  state.harnessSessions.set(chatSessionId, handle);
  state.sessionInfo.set(chatSessionId, {
    pendingOwner,
    harness: spec.harness,
    cwd: spec.cwd,
    skillDirs,
    permissionMode: spec.permissionMode,
    prePlanMode: spec.prePlanMode,
    nativeSessionId: spec.nativeSessionId,
    selectionKey: sessionSelectionKey(spec),
    effort: spec.effort,
    standingInstructions: spec.standingInstructions,
    messagePreamble,
    conversationInstructions: spec.conversationInstructions,
    requiresMessageSnapshot: spec.harness === 'antigravity' && !!spec.nativeSessionId,
    readOnlyReview: spec.readOnlyReview ?? null,
    folders: sessionFolders(spec),
  });
  if (spec.title) void syncRunnerTitleSnapshot(chatSessionId, handle, spec.title, (signal) => report(chatSessionId, signal)).catch(() => {});
  state.lastActivityAt.set(chatSessionId, Date.now());
  if (firstTurnPreamble) firstTurnPreambles.set(handle, firstTurnPreamble);

  // Service-backed providers can assign their session id before emitting any
  // stream event. Report it immediately so a host crash during the first turn
  // still leaves enough identity for durable history recovery.
  const record = handle.describeHistory?.() ?? handle.describe?.();
  const promotedId = typeof record?.params.sessionId === 'string' ? record.params.sessionId : handle.sessionId;
  reportNativeSession(chatSessionId, own(promotedId));
  return handle;
}

/**
 * Claude Code (and most providers) emit a `system` event near the start of a
 * session whose `sessionId` is the CLI's own session id. Report it when it
 * differs from what the chat already has, so future resumes work.
 */
function reportNativeSession(chatSessionId: string, nativeSessionId: string | null | undefined): void {
  if (!nativeSessionId) return;
  const info = state.sessionInfo.get(chatSessionId);
  if (info) {
    if (info.nativeSessionId === nativeSessionId) return;
    info.nativeSessionId = nativeSessionId;
  }
  report(chatSessionId, { type: 'native_session', nativeSessionId });
}

/** What a reviewer gets from Ri's results server (`/api/home/results`). */
const REVIEW_TOOLS = new Set(['mcp__results__get_result', 'mcp__results__report_result_review']);

/**
 * Translate an agentex tool-permission request into a pending prompt, report
 * it, then await the answer. Called once per tool call that needs approval
 * (every mutating tool in `ask` mode, Bash in `auto_edits` mode, etc.) and
 * once per AskUserQuestion.
 *
 * In `auto_all` mode tool permissions short-circuit. The mode is the one the
 * session started with, or the mode it returned to on leaving plan mode.
 */
async function handleUserInputRequest(chatSessionId: string, req: UserInputRequest, assignedReview = false, pendingOwner?: object): Promise<UserInputResponse> {
  const info = state.sessionInfo.get(chatSessionId);
  const mode = info?.permissionMode ?? DEFAULT_PERMISSION_MODE;
  const pending = classifyRequest(chatSessionId, req);
  if ((info?.readOnlyReview || assignedReview) && pending.kind === 'permission') {
    if (['ExitPlanMode', 'Write', 'Edit', 'MultiEdit', 'NotebookEdit', 'ApplyPatch'].includes(pending.toolName)) {
      return { allow: false, message: 'This reviewer is authorized to inspect and report only. It cannot edit the deliverable or enter implementation mode.' };
    }
    // Reading its assignment and reporting on it is the whole job. Claude Code
    // asks about both in plan mode, where the review would wait for an answer.
    if (REVIEW_TOOLS.has(pending.toolName)) return { allow: true, updatedInput: req.input };
  }

  // auto_all: only AskUserQuestion still needs UI. Auto-allowing a question
  // returns empty answers to Claude and the agent stalls — surface it.
  //
  // updatedInput must be present on every allow response. Claude's
  // PermissionAllowResultSchema requires it as a record; an empty object
  // is treated as "use original input" but the field still has to exist.
  // Without it Claude raises a Zod error and the tool call fails as if
  // we'd denied — except the agent reads it as a tool failure and retries.
  if (mode === 'auto_all' && pending.kind === 'permission') {
    return { allow: true, updatedInput: req.input };
  }

  report(chatSessionId, { type: 'pending_input', pending });
  const response = await registerPending(pending, pendingOwner);
  report(chatSessionId, { type: 'pending_resolved', pending, response });

  // Claude leaves plan mode itself when ExitPlanMode is allowed. Mirror it,
  // so later prompts in this session follow the mode it returned to.
  if (pending.kind === 'permission' && pending.toolName === 'ExitPlanMode' && response.allow && info?.permissionMode === 'plan') {
    info.permissionMode = info.prePlanMode ?? conservativePlanReturn(info.harness);
    info.prePlanMode = null;
  }
  return response;
}

/**
 * Answer a pending prompt. Only a prompt this chat raised can be answered
 * through it, so an answer can't reach another chat's harness.
 */
export function answerPendingInput(
  chatSessionId: string,
  requestId: string,
  response: UserInputResponse,
  actor: WorkerCommandActor,
  options?: PermissionApprovalOptions,
): AnswerResult {
  const pending = getPending(requestId);
  if (!pending || pending.sessionId !== chatSessionId) return { ok: false };
  const refused = answerRefusal(pending, response, actor);
  if (refused) return { ok: false, refused };
  if (options?.enableAutoMode) {
    const info = state.sessionInfo.get(chatSessionId);
    if (actor.source !== 'human' || pending.kind !== 'permission' || !response.allow || !info || info.readOnlyReview) {
      return { ok: false, refused: 'Auto mode requires a person approving a tool in an ordinary live chat.' };
    }
    info.permissionMode = 'auto_all';
    info.prePlanMode = null;
    // The native process still has its original flags. Retire it after this
    // turn, while allowing later tool callbacks in this turn without prompts.
    state.pendingRecycles.add(chatSessionId);
    for (const other of listForSession(chatSessionId)) {
      if (other.requestId !== requestId && other.kind === 'permission') {
        resolveRequest(other.requestId, { allow: true, updatedInput: other.input });
      }
    }
  }
  return resolveRequest(requestId, response);
}

// ─── Stream events ────────────────────────────────────────────

const REVISION_KEY = Symbol.for('@ri/runner-part-revision');
const revisionRef = globalThis as unknown as { [REVISION_KEY]?: number };

/**
 * A revision for a cumulative provider part (docs/homes-build.md, P2.3):
 * the home replaces a part only with a higher one. From the clock, in
 * microseconds, and never below the last one issued, so it keeps rising
 * across a restart of the runner, which a counter wouldn't.
 */
export function nextPartRevision(): number {
  const next = Math.max(Date.now() * 1000, (revisionRef[REVISION_KEY] ?? 0) + 1);
  revisionRef[REVISION_KEY] = next;
  return next;
}

export function persistStreamEvent(
  chatSessionId: string,
  event: StreamEvent,
  writer: EventWriter,
  options: { trackBackgroundTaskRuntime?: boolean } = {},
): Promise<void> {
  // One perf-log scope per stored event, by harness, so the log can tell how
  // much of the server's time goes to taking in agent output.
  return perfScope(`ingest:${event.providerType ?? 'unknown'}`, () => persist(chatSessionId, event, writer, options));
}

async function persist(
  chatSessionId: string,
  event: StreamEvent,
  writer: EventWriter,
  options: { trackBackgroundTaskRuntime?: boolean },
): Promise<void> {
  const safeEvent = redactHarnessRuntimeValue(event);
  // Runtime signal, not transcript content — and it has to be applied even
  // though the event persists nothing, which is why it runs before the
  // early return below.
  trackTurnBoundary(chatSessionId, safeEvent, !!options.trackBackgroundTaskRuntime);
  const row: CreateChatEventInput | null = parseStreamEvent(chatSessionId, safeEvent);
  if (!row) return;
  // A limit stop whose words give no reset ("Try again later."): the live
  // session's own usage reading does (docs/send-later.md).
  if (row.source === 'rate_limit' && row.toolIsError && options.trackBackgroundTaskRuntime
    && !rateLimitResetFromEvent({ ...row, createdAt: row.createdAt ?? new Date().toISOString() })) {
    const resetAt = blockingRateLimitReset(chatRateLimitSnapshot(chatSessionId));
    if (resetAt) row.raw = { ...(row.raw as Record<string, unknown> | null ?? {}), resetAt };
  }
  const cumulativeOpenCodePart = safeEvent.providerType === 'opencode'
    && Boolean(safeEvent.eventId)
    && (safeEvent.type === 'assistant' || safeEvent.type === 'thinking');
  try {
    if (cumulativeOpenCodePart && writer.replacePart) await writer.replacePart({ ...row, partRevision: nextPartRevision() });
    else await writer.write(row);
  } finally {
    // Durable transcript replay shares this persistence path but must never
    // mutate ephemeral runtime state. It can interleave with a live provider
    // callback and otherwise replay an older start after a newer terminal edge.
    if (options.trackBackgroundTaskRuntime) {
      _recordBackgroundTaskEvent(chatSessionId, safeEvent);
    }
  }
}

// ─── Control ──────────────────────────────────────────────────

/**
 * Interrupt the current turn for a chat_session, if any. The agent
 * receives SIGTERM / equivalent and the in-flight turn ends (typically
 * with a `result` event flagged as aborted).
 */
export async function abort(chatSessionId: string): Promise<void> {
  state.interruptGenerations.set(chatSessionId, ++state.nextDispatchGeneration);
  const handle = state.harnessSessions.get(chatSessionId);
  if (!handle) return;
  const pendingOwner = state.sessionInfo.get(chatSessionId)?.pendingOwner;
  await stopWithGoal(chatSessionId, handle, async () => {
    await handle.interrupt();
    // A prompt the interrupted turn was waiting on can't be answered now:
    // deny it, so its tool call ends and the prompt leaves the screen
    // (docs/homes-build.md, P0.4 gap 8).
    rejectAllForSession(chatSessionId, 'Interrupted', pendingOwner);
  });
}

/**
 * Stop a single background task (a backgrounded shell/server or async subagent)
 * without disturbing the session or its other tasks. Forwards to the live
 * `AgentSession.stopTask` (agentex 0.0.22+), which sends the CLI's `stop_task`
 * control request; the harness owns the process and performs the kill, so the
 * model isn't involved. Returns `{ stopped: false }` when there's no live
 * session, the provider lacks per-task stop (`capabilities.stopTask === false`),
 * or the task is unknown / already ended. The task's next lifecycle event
 * (`task_updated`/`task_notification`) reflects the kill.
 */
export async function stopTask(chatSessionId: string, taskId: string): Promise<{ stopped: boolean }> {
  const handle = state.harnessSessions.get(chatSessionId);
  if (!handle) return { stopped: false };
  return handle.stopTask(taskId);
}

/**
 * Tear down the cached AgentSession for a chat_session — used when we
 * archive the chat_session or want to force resume on next send.
 *
 * Returns whether the underlying handle closed cleanly. Most callers ignore the
 * result, but a coordinated "stop the running agent"
 * needs to know honestly whether the process was actually torn down, so it can
 * refuse to claim the agent stopped when the close failed.
 */
// agentex can wait 1s for EOF, 5s for SIGTERM and 1s after SIGKILL, then
// flush queued output and clean up. Our deadline must outlast that budget.
export const SESSION_CLOSE_TIMEOUT_MS = 10_000;

const closingSessions = processState('runner.closing-sessions', () => new Map<string, Promise<StopReport>>());
const harnessCloses = processState('runner.harness-closes', () => ({ promises: new WeakMap<AgentSession, Promise<void>>() }));
type CloseSnapshot = { handle: AgentSession; pids: number[] };

function closeHandle(handle: AgentSession): Promise<void> {
  const existing = harnessCloses.promises.get(handle);
  if (existing) return existing;
  let closing: Promise<void>;
  try { closing = Promise.resolve(handle.close()); } catch (error) { closing = Promise.reject(error); }
  harnessCloses.promises.set(handle, closing);
  // A deadline leaves the SDK close in flight, so retries must join it. A
  // completed rejection can recover on a new attempt, still with PID checks.
  void closing.catch(() => { if (harnessCloses.promises.get(handle) === closing) harnessCloses.promises.delete(handle); });
  return closing;
}

/** Concurrent controls join one confirmed close, rather than racing record cleanup. */
export function close(chatSessionId: string): Promise<StopReport> {
  const owner = state.sessionInfo.get(chatSessionId)?.pendingOwner;
  return closeOnce(chatSessionId).then(report => {
    // A manual close may have joined a settings recycle that preserves
    // prompts. This caller still owns explicit cancellation of the old ones.
    if (report.closed) rejectAllForSession(chatSessionId, 'Session closed', owner);
    return report;
  });
}
function closeOnce(chatSessionId: string, snapshot?: CloseSnapshot, preservePending = false): Promise<StopReport> {
  const existing = closingSessions.get(chatSessionId);
  if (existing) return existing;
  const result = Promise.withResolvers<StopReport>();
  closingSessions.set(chatSessionId, result.promise);
  const release = () => {
    if (closingSessions.get(chatSessionId) === result.promise) closingSessions.delete(chatSessionId);
  };
  void closeSession(chatSessionId, snapshot, preservePending).then(
    report => { release(); result.resolve(report); },
    error => { release(); result.reject(error); },
  );
  return result.promise;
}

async function closeSession(chatSessionId: string, snapshot?: CloseSnapshot, preservePending = false): Promise<StopReport> {
  state.interruptGenerations.set(chatSessionId, ++state.nextDispatchGeneration);
  const starting = startingSessions.get(chatSessionId);
  if (starting) {
    let deadline: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([starting.catch(() => {}), new Promise<never>((_, reject) => { deadline = setTimeout(() => reject(new Error('The harness is still starting. Retry closing this chat.')), SESSION_CLOSE_TIMEOUT_MS); deadline.unref?.(); })]);
    } catch (error) {
      setCloseUnconfirmed(chatSessionId, true);
      return { closed: false, error: error instanceof Error ? error.message : String(error) };
    } finally { if (deadline) clearTimeout(deadline); }
  }
  const handle = state.harnessSessions.get(chatSessionId);
  const pendingOwner = state.sessionInfo.get(chatSessionId)?.pendingOwner;
  // Close the process FIRST, while the handle is still tracked. If close fails
  // the process may still be alive, so we keep the handle cached (still
  // trackable / retryable) and DO NOT clear running state or the caches — losing
  // the handle here would leave an untrackable live process. Only after a clean
  // close (or no handle at all) do we drop the cached state.
  if (handle) {
    let failure: unknown;
    let recorded: number[] = [];
    let deadline: ReturnType<typeof setTimeout> | undefined;
    try {
      recorded = snapshot?.handle === handle ? snapshot.pids : await captureChatHarnesses(chatSessionId);
      await Promise.race([closeHandle(handle), new Promise<never>((_, reject) => {
        deadline = setTimeout(() => reject(new Error('The harness did not confirm it closed in time.')), SESSION_CLOSE_TIMEOUT_MS);
        deadline.unref?.();
      })]);
    } catch (err) {
      failure = err;
    } finally { if (deadline) clearTimeout(deadline); }
    // Re-read lifecycle records after waiting too: a per-turn PID can be
    // recorded after close began. A resolved SDK close alone is not proof.
    const proc = harnessProcessOf(handle), pid = proc?.pid;
    // SIGKILL delivery can precede Node's exit/reap event. Observe the
    // known ChildProcess briefly, without ever signalling an unrecorded PID.
    if (!failure && proc?.killed && proc.exitCode == null && proc.signalCode == null) {
      for (let attempt = 0; attempt < 40 && proc.exitCode == null && proc.signalCode == null; attempt++) await new Promise(resolve => setTimeout(resolve, 25));
    }
    const exited = proc?.exitCode != null || proc?.signalCode != null;
    let confirmed = false;
    try {
      const pids = new Set([...recorded, ...await captureChatHarnesses(chatSessionId), ...(pid ? [pid] : [])]);
      // Never kill by chat ID alone: a late close cannot kill a replacement.
      confirmed = state.harnessSessions.get(chatSessionId) === handle && (pids.size
        ? (await Promise.all([...pids].map(value => stopTrackedHarness(chatSessionId, value, undefined, value === pid && exited)))).every(Boolean)
        : !failure);
    } catch (error) { failure = error; }
    if (!confirmed) {
      setCloseUnconfirmed(chatSessionId, true);
      return { closed: false, error: failure instanceof Error ? failure.message : 'The harness process tree could not be confirmed closed.' };
    }
    forgetClosedHarness(chatSessionId, handle);
  } else {
    // A recycle, health check or earlier process may have lost its handle.
    // A known recorded process must still stop before archive can remove code.
    try {
      await stopStrayHarness(chatSessionId);
    } catch (error) {
      setCloseUnconfirmed(chatSessionId, true, error instanceof Error ? error.message : String(error));
      return { closed: false, error: error instanceof Error ? error.message : String(error) };
    }
  }
  setCloseUnconfirmed(chatSessionId, false);
  state.eventOwners.delete(chatSessionId);
  if (!preservePending) rejectAllForSession(chatSessionId, 'Session closed', pendingOwner);
  // A delayed close belongs to its original handle, never a replacement.
  if (state.harnessSessions.get(chatSessionId) !== handle) return { closed: true };
  state.pendingRecycles.delete(chatSessionId);
  state.harnessSessions.delete(chatSessionId);
  state.sessionInfo.delete(chatSessionId);
  state.lastActivityAt.delete(chatSessionId);
  state.sessionInventories.delete(chatSessionId);
  forgetGoal(chatSessionId);
  advanceDispatchGeneration(chatSessionId);
  state.inflightCount.delete(chatSessionId);
  state.activeDispatchCount.delete(chatSessionId);
  setRunning(chatSessionId, false);
  harnessClosed(chatSessionId);
  clearBackgroundTasks(chatSessionId);
  clearStreamTurn(chatSessionId);
  clearSessionInstructions(chatSessionId);
  return { closed: true };
}

/**
 * Close every cached harness that's idle, for an update (desktop
 * maintenance): one mid-turn, with background tasks, or waiting on a
 * permission is left alone. Throws if an idle one won't close, so the update
 * waits rather than restart under a live process.
 */
export async function closeIdleForMaintenance(): Promise<void> {
  const { listSessionsWithPending } = await import('./pending');
  const pending = new Set(listSessionsWithPending());
  await Promise.all(
    [...state.harnessSessions.keys()].map(async (id) => {
      if (isRunning(id) || hasBackgroundTasks(id) || pending.has(id)) return;
      const result = await close(id);
      if (!result.closed) throw new Error('An idle harness did not close.');
    }),
  );
}

/**
 * Recycle a session now if it is idle, or as soon as its current turn ends.
 * Settings changes use this rather than `recycleForModeChange`, because
 * closing a handle mid-turn cuts the turn off.
 */
export async function recycleWhenIdle(chatSessionId: string): Promise<void> {
  // Already waiting on a confirmed stop: the next send retries it and starts
  // the harness with the saved settings. A settings save doesn't wait on it.
  if (state.unconfirmedCloses.has(chatSessionId)) return;
  if (isRunning(chatSessionId) || hasBackgroundTasks(chatSessionId)) {
    state.pendingRecycles.add(chatSessionId);
    return;
  }
  await recycleNow(chatSessionId);
}

async function recycleNow(chatSessionId: string): Promise<void> {
  try {
    await recycleForModeChange(chatSessionId);
  } catch (error) {
    // The configuration has already been persisted. Report recovery through
    // runtime, retaining the handle and dispatch block, rather than claiming
    // that a successful save failed. Explicit lifecycle controls remain strict.
    if (!state.unconfirmedCloses.has(chatSessionId)) throw error;
  }
}

/**
 * Close every cached session for one harness after its credential store
 * changes. Agentex retires its runtime generation, while this clears handles
 * that captured the old environment or retired OpenCode server.
 */
export async function recycleHarnessSessions(harness: HarnessId): Promise<void> {
  const affected: string[] = [];
  for (const [sessionId, info] of state.sessionInfo) {
    if (info.harness === harness) affected.push(sessionId);
  }
  await Promise.all(affected.map((sessionId) => close(sessionId)));
}

/**
 * Drop the cached AgentSession without closing pending requests. Used when
 * selection changes require the next send to spawn a fresh CLI process and
 * resume the conversation through its native session id.
 *
 * Confirmed close on the tracked handle. Selection-changing routes reject
 * changes during an active turn before reaching this function. Other callers
 * use it for lifecycle invalidation where closing the old handle is expected.
 */
export async function recycleForModeChange(chatSessionId: string): Promise<void> {
  // An earlier unconfirmed close is retried by this one, as a send retries it.
  state.pendingRecycles.delete(chatSessionId);
  const report = await closeOnce(chatSessionId, undefined, true);
  if (!report.closed) throw new ExecutorError('already_running', unconfirmedCloseRefusal(chatSessionId, report.error));
}

/** After a clean close: its process is gone, so drop it from the record. */
function forgetClosedHarness(chatSessionId: string, handle: AgentSession): void {
  const pid = harnessProcessOf(handle)?.pid;
  if (!pid) return;
  void forgetHarnessProcess(chatSessionId, pid).catch((err: unknown) => {
    console.warn(`[runner] couldn't update the harness record for ${chatSessionId}:`, err);
  });
}

// ─── Idle close ───────────────────────────────────────────────

/** How long a session may sit with nothing happening before its process is closed. */
export const IDLE_CLOSE_MS = 30 * 60 * 1000;

/**
 * Close sessions idle for `idleMs`: nothing running, no pending prompt, no
 * background task, no recycle owed. The next message resumes the harness
 * from its native session id, so closing only frees the process. Returns
 * the chats it closed.
 */
export async function closeIdleSessions(now = Date.now(), idleMs = IDLE_CLOSE_MS): Promise<string[]> {
  const idle: string[] = [];
  for (const chatSessionId of state.harnessSessions.keys()) {
    const last = state.lastActivityAt.get(chatSessionId);
    if (last === undefined || now - last < idleMs) continue;
    if (state.runningSessions.has(chatSessionId)) continue;
    if ((state.inflightCount.get(chatSessionId) ?? 0) > 0) continue;
    if (state.backgroundTasks.has(chatSessionId)) continue;
    if (state.pendingRecycles.has(chatSessionId)) continue;
    if (listForSession(chatSessionId).length > 0) continue;
    idle.push(chatSessionId);
  }
  const closed: string[] = [];
  for (const chatSessionId of idle) {
    const stillIdle = () => {
      const last = state.lastActivityAt.get(chatSessionId);
      return !(last === undefined || now - last < idleMs || state.runningSessions.has(chatSessionId)
      || (state.inflightCount.get(chatSessionId) ?? 0) > 0 || state.backgroundTasks.has(chatSessionId)
      || startingSessions.has(chatSessionId) || closingSessions.has(chatSessionId)
      || state.pendingRecycles.has(chatSessionId) || listForSession(chatSessionId).length > 0);
    };
    if (!stillIdle()) continue;
    const handle = state.harnessSessions.get(chatSessionId);
    if (!handle) continue;
    // Do the asynchronous record work before closing admission. A message
    // arriving during it wins, and the final check and close are synchronous.
    const pids = await captureChatHarnesses(chatSessionId);
    if (!stillIdle() || state.harnessSessions.get(chatSessionId) !== handle) continue;
    const result = await closeOnce(chatSessionId, { handle, pids });
    if (result.closed) closed.push(chatSessionId);
  }
  return closed;
}

/**
 * Close every harness session this runner holds, running or not: when the
 * process running it stops, so nothing it started outlives it. A chat resumes
 * from its native session on its next message. Returns the chats whose
 * process wouldn't close.
 */
export async function closeAllSessions(): Promise<string[]> {
  const failed: string[] = [];
  for (const chatSessionId of [...state.harnessSessions.keys()]) {
    const result = await close(chatSessionId);
    if (!result.closed) failed.push(chatSessionId);
  }
  return failed;
}

// ─── The runner interface ─────────────────────────────────────

export const localRunner: ExecutionRunner = {
  async generateTitle(chatSessionId, request) {
    await generateRunnerTitle(chatSessionId, liveHandle(chatSessionId), request, (signal) => report(chatSessionId, signal));
  },
  async setTitle(chatSessionId, title, revision) {
    await setRunnerTitle(chatSessionId, liveHandle(chatSessionId), title, revision);
  },
  send,
  recycle: recycleWhenIdle,
  interrupt: abort,
  stopTask,
  clearGoal,
  stop: close,
  answerPendingInput,
};
