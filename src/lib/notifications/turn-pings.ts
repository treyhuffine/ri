/**
 * Pings at the end of a turn (docs/chat-sessions.md, "Pings at the end of a
 * turn"). `turn-end.ts` holds the rule. This gathers its facts, for a run Ri
 * sent (`emit.ts`) and for a turn the harness started on its own
 * (`notifyOwnTurnEnded`), says what the ping reads, and keeps the promise the
 * rule makes when it holds a ping back for work still running: if that work
 * stops and no turn follows to report on it, the person hears that instead
 * (`noteChatQuiet`).
 */
import type { ChatSessionRecord, RunRecord } from '@/db/types';
import { getChatSession, getExecution, latestRunForChat, markSessionUnread, runAnswersAnotherChat, runFromPullWatch } from '@/lib/db/queries';
import { hasBackgroundTasks, isRunning } from '@/lib/executor/live-state';
import { processState } from '@/lib/process-state';
import type { RunnerSignal } from '@/lib/runner/types';
import { blockedGoalLine, goalActive, goalChangedSince, type ChatGoal } from '@/lib/goals/goal';
import { subagentsRunning } from '@/lib/sessions/continuing';
import type { ChatTurnStatus } from '@/lib/sessions/turn-status';
import { FULL_BODY_MAX, LINE_BODY_MAX, fitText, oneLine } from './message-text';
import { notify } from './notify';
import { turnEndPing, type TurnEndPing, type TurnStarter } from './turn-end';
import { turnReplyText } from './turn-reply';
import type { NotificationEvent } from './types';

/**
 * How long a chat stays quiet, after the work it left running ends, before
 * Ri says it stopped. Claude opens the turn that reports within a second or
 * two of a task finishing, so this only ever waits out a turn that never comes.
 */
export const STOPPED_GRACE_MS = 60_000;

/** A turn's start comes from the runner's clock, which may be another device's. */
const CLOCK_SLACK_MS = 2_000;

export interface TurnEndDecision {
  ping: TurnEndPing | null;
  /** What a needs-you ping leads with: the agent's own status line, or why its goal stopped. */
  line: string | null;
  /** A subagent is still running, or the agent is still working toward a goal, so a later turn reports. */
  workRunning: boolean;
}

/** Whose work a run is doing. */
export function runStarter(run: Pick<RunRecord, 'id' | 'triggerId'>): TurnStarter {
  if (run.triggerId) return 'schedule';
  // The watch itself says when what the person waits for is true, or that it isn't.
  if (runFromPullWatch(run.id)) return 'pull_watch';
  if (runAnswersAnotherChat(run.id)) return 'another_chat';
  return 'you';
}

/** The status the agent set since the turn started. A status from an earlier turn isn't this one's. */
function statusThisTurn(chat: Pick<ChatSessionRecord, 'turnStatus'>, startedAt: string | null): ChatTurnStatus | null {
  const status = chat.turnStatus;
  if (!status) return null;
  const since = startedAt ? Date.parse(startedAt) : NaN;
  if (Number.isFinite(since) && Date.parse(status.at) < since - CLOCK_SLACK_MS) return null;
  return status;
}

export function decideTurnEnd(
  chat: Pick<ChatSessionRecord, 'id' | 'turnStatus' | 'goal'>,
  /** `onHomeClock`: the home gave the start, as it does a run's. */
  turn: { failed: boolean; starter: TurnStarter; startedAt: string | null; onHomeClock?: boolean },
): TurnEndDecision {
  const status = statusThisTurn(chat, turn.startedAt);
  const workRunning = subagentsRunning(chat.id) || goalActive(chat.goal);
  const goalChanged = goalChangedSince(chat.goal, turn.startedAt, { onHomeClock: turn.onHomeClock });
  const goalBlocked = goalChanged && chat.goal?.status === 'blocked';
  const goalPaused = goalChanged && chat.goal?.status === 'paused';
  return {
    ping: turnEndPing({ failed: turn.failed, starter: turn.starter, status, goalBlocked, goalPaused, workRunning }),
    line: status?.needsYou ? status.line : goalBlocked ? goalLine(chat.goal!) : null,
    workRunning,
  };
}

/** Why the goal stopped, in one line. */
function goalLine(goal: ChatGoal): string {
  const line = `Goal: ${blockedGoalLine(goal).toLowerCase()}.`;
  return goal.reason ? `${line} ${goal.reason}` : line;
}

/** A ping that needs the person leads with that, never with a check mark. */
export function turnPingTitle(ping: TurnEndPing | 'stopped', label: string): string {
  if (ping === 'needs_you' || ping === 'stopped') return `Needs you · ${label}`;
  return `${ping === 'done' ? '✅' : '❌'} ${label}`;
}

/**
 * What a needs-you ping says: the agent's own line first, since it starts
 * with what the person needs to do, then the turn's reply for channels with
 * room for it.
 */
export function needsYouText(line: string, reply: string | null): Pick<NotificationEvent, 'body' | 'fullBody'> {
  const body = fitText(oneLine(line), LINE_BODY_MAX);
  const fullBody = fitText(reply ? `${line}\n\n${reply}` : line, FULL_BODY_MAX);
  return fullBody === body ? { body } : { body, fullBody };
}

function replyText(chatSessionId: string, fallback: string): Pick<NotificationEvent, 'body' | 'fullBody'> {
  const text = turnReplyText(chatSessionId) || fallback;
  const body = fitText(oneLine(text), LINE_BODY_MAX);
  const fullBody = fitText(text, FULL_BODY_MAX);
  return fullBody === body ? { body } : { body, fullBody };
}

// ─── Work left running ────────────────────────────────────────

/**
 * Chats whose last turn held its ping back for work still running, each with
 * when that turn ended. Process-wide: runner signals can be applied from more
 * than one bundle.
 */
const leftRunning = processState('notifications.turnPings.leftRunning', () => new Map<string, { at: string }>());

/** Remember how a chat's turn ended, so a later quiet can tell whether a report is still owed. */
export function recordTurnEnd(chatSessionId: string, decision: TurnEndDecision): void {
  if (!decision.ping && decision.workRunning) leftRunning.set(chatSessionId, { at: new Date().toISOString() });
  else leftRunning.delete(chatSessionId);
}

/** The person cleared the goal, so no turn toward it owes them a report. A subagent still running does. */
export function noteGoalCleared(chatSessionId: string): void {
  if (!subagentsRunning(chatSessionId)) leftRunning.delete(chatSessionId);
}

/** Test seam: the turn a chat is still owed a report on, if any. */
export function _owedReport(chatSessionId: string): { at: string } | undefined {
  return leftRunning.get(chatSessionId);
}

/**
 * The chat has no turn running and nothing left running. If its last turn
 * promised a report on that work, wait a moment for the turn that brings it.
 * When none comes (the harness went away, or a harness that doesn't wake
 * itself), tell the person the work stopped. A goal can also settle after its
 * turn ended: then the person hears how, unless they paused or cleared it.
 */
export function noteChatQuiet(chatSessionId: string): void {
  const token = leftRunning.get(chatSessionId);
  if (!token) return;
  const goal = getChatSession(chatSessionId)?.goal;
  if (goalChangedSince(goal, token.at) && !goalActive(goal)) {
    leftRunning.delete(chatSessionId);
    if (goal.status !== 'met' && goal.status !== 'blocked') return;
    void notifyGoalSettled(chatSessionId, goal).catch((error) => console.warn(`[notify] could not say how ${chatSessionId}'s goal ended:`, error));
    return;
  }
  const timer = setTimeout(() => {
    if (leftRunning.get(chatSessionId) !== token) return;
    if (isRunning(chatSessionId) || hasBackgroundTasks(chatSessionId)) return;
    leftRunning.delete(chatSessionId);
    void notifyStopped(chatSessionId).catch((error) => console.warn(`[notify] could not say ${chatSessionId} stopped:`, error));
  }, STOPPED_GRACE_MS);
  timer.unref?.();
}

async function notifyStopped(chatSessionId: string): Promise<void> {
  const chat = getChatSession(chatSessionId);
  // Closed or archived on purpose: the person already knows.
  if (!chat?.executionId || chat.status !== 'active') return;
  const execution = getExecution(chat.executionId);
  if (!execution) return;
  markSessionUnread(chat.id);
  await notify({
    type: 'execution.finished',
    userId: execution.userId,
    dedupeKey: `execution.finished:stopped:${chat.id}:${Date.now()}`,
    title: turnPingTitle('stopped', execution.label ?? 'Execution'),
    body: 'Its work stopped before it reported back. Open the chat to see where it got to.',
    url: `/?session=${chat.id}`,
  });
}

async function notifyGoalSettled(chatSessionId: string, goal: ChatGoal): Promise<void> {
  const chat = getChatSession(chatSessionId);
  if (!chat?.executionId || chat.status !== 'active') return;
  const execution = getExecution(chat.executionId);
  if (!execution) return;
  const met = goal.status === 'met';
  await notify({
    type: 'execution.finished',
    userId: execution.userId,
    dedupeKey: `execution.finished:goal:${chat.id}:${goal.statusAt}`,
    title: turnPingTitle(met ? 'done' : 'needs_you', execution.label ?? 'Execution'),
    ...(met ? replyText(chat.id, 'Execution completed.') : needsYouText(goalLine(goal), turnReplyText(chat.id))),
    url: `/?session=${chat.id}`,
  });
}

// ─── A turn the harness started on its own ────────────────────

type OwnTurnEnded = Extract<RunnerSignal, { type: 'own_turn_ended' }>;

/**
 * The ping for a turn the harness started on its own: Claude, woken when a
 * subagent or command it started finished, or Codex, carrying on toward a
 * goal. It carries on the chat's newest
 * run's work, so it's for whoever that run was for. Only an execution's chat
 * pings at a turn's end, as with runs.
 */
export function ownTurnEndedNotification(chatSessionId: string, signal: OwnTurnEnded): NotificationEvent | null {
  const chat = getChatSession(chatSessionId);
  if (!chat?.executionId) return null;
  if (signal.reason === 'session_closed') {
    // Cut off mid-turn. If Ri itself is going down, it's gone before the
    // grace runs out, and a person who closed the chat already knows.
    leftRunning.set(chatSessionId, { at: new Date().toISOString() });
    noteChatQuiet(chatSessionId);
    return null;
  }
  if (signal.reason !== 'result') {
    // Cancelled, refused or discarded: nothing was said, and a person stopping it is there.
    leftRunning.delete(chatSessionId);
    return null;
  }
  const execution = getExecution(chat.executionId);
  if (!execution) return null;
  const run = latestRunForChat(chat.id, chat.executionId);
  // A message sent while this turn ran (⌘Enter) joined it, and its run pings
  // when the turn ends. One ping for one end.
  if (run && Date.parse(run.createdAt) >= Date.parse(signal.startedAt)) return null;
  const decision = decideTurnEnd(chat, { failed: false, starter: run ? runStarter(run) : 'you', startedAt: signal.startedAt });
  recordTurnEnd(chat.id, decision);
  if (!decision.ping) return null;
  const label = execution.label ?? 'Execution';
  return {
    type: 'execution.finished',
    userId: execution.userId,
    dedupeKey: `execution.finished:own:${chat.id}:${signal.startedAt}`,
    title: turnPingTitle(decision.ping, label),
    ...(decision.ping === 'needs_you' && decision.line
      ? needsYouText(decision.line, turnReplyText(chat.id))
      : replyText(chat.id, 'Execution completed.')),
    url: `/?session=${chat.id}`,
  };
}

export async function notifyOwnTurnEnded(chatSessionId: string, signal: OwnTurnEnded): Promise<void> {
  const event = ownTurnEndedNotification(chatSessionId, signal);
  if (event) await notify(event);
}
