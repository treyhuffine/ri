/**
 * Typed emission helpers the app's lifecycle code calls at durable state transitions (spec §2.4).
 * They build the `NotificationEvent` (stable dedupeKey, title/body/deep-link) and hand it to
 * `notify()`. All best-effort — callers `void` them; nothing here throws into the lifecycle path.
 */
import type { ChatEventRecord, ChatSessionRecord, RunRecord } from '@/db/types';
import { chatUnderReviewBy, getRun, getExecution, getTrigger, getChatSession, getUserState, getWorkspace } from '@/lib/db/queries';
import { notify, queueNotification, type NotifyOptions, type QueuedNotification } from './notify';
import type { NotificationEvent } from './types';
import { FULL_BODY_MAX, LINE_BODY_MAX, fitText, messageText, oneLine } from './message-text';
import { turnReply, turnReplyText, nameEntity } from './turn-reply';
import { checkInNoteForRun } from '@/lib/heartbeat/handoff';
import { midTurnMessage } from '@/lib/executions/mid-turn-message';
import { isNoMessageReply } from '@/lib/heartbeat/prompt';
import { resolveCoordinatorName } from '@/lib/coordinator/name';
import { RESERVED_TRIGGER_IDS } from '@/lib/triggers/reserved';
import { decideTurnEnd, needsYouText, recordTurnEnd, runStarter, turnPingTitle, type TurnEndDecision } from './turn-pings';

type BuiltNotification = { event: NotificationEvent; options?: NotifyOptions };

/**
 * A run reached a terminal status. Picks the event by target:
 *   - coordinator-target scheduled run (no execution) → `trigger.run_completed` (binding routing,
 *     delivered to the trigger's `deliverResultTo[]`);
 *   - an execution run (manual or scheduled) → `execution.finished` (matrix routing), when the
 *     turn-end rule says it pings (turn-end.ts): it needs you, it's done, or it failed;
 *   - the main agent's turn on a heartbeat check-in's note → `agent.message` (matrix routing).
 * A check-in itself never notifies: what it found reaches the user as the main agent's message.
 * dedupeKey is the runId, so calling this from multiple terminal call-sites never double-sends.
 */
export function runTerminalNotification(runId: string): BuiltNotification | null {
  return runTerminal(runId).notification;
}

/** The notification, and for an execution's turn how it ended, which `recordTurnEnd` keeps. */
function runTerminal(runId: string): { notification: BuiltNotification | null; turn?: { chatSessionId: string; decision: TurnEndDecision } } {
  const notification = (built: BuiltNotification | null) => ({ notification: built });
  const run = getRun(runId);
  if (!run || (run.status !== 'completed' && run.status !== 'failed')) return notification(null);
  if (run.triggerId === RESERVED_TRIGGER_IDS.heartbeat) return notification(null);
  const ok = run.status === 'completed';
  const note = !run.executionId && !run.triggerId ? checkInNoteForRun(runId) : null;
  if (note) return notification(agentMessageNotification(run, note));
  const trigger = run.triggerId ? getTrigger(run.triggerId) : undefined;

  if (!run.executionId && trigger?.targetKind === 'coordinator') {
    const deliverTo = trigger.deliverResultTo ?? [];
    if (deliverTo.length === 0) return notification(null); // digest not bound to any channel
    return notification({
      event: {
        type: 'trigger.run_completed',
        userId: trigger.userId,
        dedupeKey: `trigger.run_completed:${runId}`,
        title: trigger.name,
        ...runText(run, ok ? 'Scheduled run completed.' : 'Scheduled run failed.'),
        url: `/triggers/${trigger.id}`,
      },
      options: { deliverTo },
    });
  }

  if (!run.executionId) return notification(null);
  const execution = getExecution(run.executionId);
  if (!execution) return notification(null);
  const chat = run.chatSessionId ? getChatSession(run.chatSessionId) : undefined;
  const decision = chat ? decideOrPing(chat, run, ok) : null;
  const turn = chat && decision ? { chatSessionId: chat.id, decision } : undefined;
  const ping = decision ? decision.ping : ok ? 'done' : 'failed';
  if (!ping) return { notification: null, turn };
  return {
    notification: {
      event: {
        type: 'execution.finished',
        userId: execution.userId,
        dedupeKey: `execution.finished:${runId}`,
        title: turnPingTitle(ping, execution.label ?? 'Execution'),
        ...(ping === 'needs_you' && decision?.line
          ? needsYouText(decision.line, run.chatSessionId ? turnReplyText(run.chatSessionId) : null)
          : runText(run, ok ? 'Execution completed.' : 'Execution failed.')),
        // Deep-link opens the chat where the transcript lives. The home route is
        // the only surface that renders a session (`?session=<chatSessionId>`);
        // there is no `/executions/<id>` page. `runs.chatSessionId` is the exact
        // chat that ran (null for coordinator/content chats → fall back to home).
        url: run.chatSessionId ? `/?session=${run.chatSessionId}` : '/',
      },
    },
    turn,
  };
}

/**
 * The main agent told the user something from a check-in: its own message,
 * whole. It stays silent if the agent declined. If its turn failed, the
 * check-in's note goes out instead, so something urgent still arrives.
 */
function agentMessageNotification(run: RunRecord, note: NonNullable<ReturnType<typeof checkInNoteForRun>>): { event: NotificationEvent } | null {
  const chat = run.chatSessionId ? getChatSession(run.chatSessionId) : undefined;
  if (!chat) return null;
  const name = resolveCoordinatorName(getUserState()?.coordinatorName);
  const failed = run.status !== 'completed';
  if (!failed && isNoMessageReply(turnReply(chat.id))) return null;
  const text = failed ? messageText(note.payload.content, nameEntity) : turnReplyText(chat.id);
  if (!text) return null;
  const body = fitText(oneLine(text), LINE_BODY_MAX);
  const fullBody = fitText(text, FULL_BODY_MAX);
  return {
    event: {
      type: 'agent.message',
      userId: chat.userId,
      dedupeKey: `agent.message:${run.id}`,
      title: failed ? 'Heartbeat' : name,
      ...(fullBody === body ? { body } : { body, fullBody }),
      // Home is where the main agent lives.
      url: failed && note.sourceSessionId ? `/?session=${note.sourceSessionId}` : '/',
    },
  };
}

/**
 * What a finished run says: its reply as one `body` line every channel can show, and whole as
 * `fullBody` for channels with room for it (render.ts). The reply is the turn that just ended,
 * so a turn that wrote nothing never sends an earlier one's. Without one, a failed run says why.
 */
/**
 * How the run's turn ended, for the ping. This runs inside the run's finish,
 * so a failure here must not undo that: it pings as before instead, the side
 * of the rule that never leaves the person unaware.
 */
function decideOrPing(chat: ChatSessionRecord, run: RunRecord, ok: boolean): TurnEndDecision | null {
  try {
    return decideTurnEnd(chat, { failed: !ok, starter: runStarter(run), startedAt: run.startedAt ?? run.createdAt, onHomeClock: true });
  } catch (error) {
    console.warn(`[notify] could not tell how ${chat.id}'s turn ended, so it pings:`, error);
    return null;
  }
}

function runText(run: RunRecord, fallback: string): Pick<NotificationEvent, 'body' | 'fullBody'> {
  const reply = run.chatSessionId ? turnReplyText(run.chatSessionId) : run.summary;
  const approvalBlock = run.status === 'failed' && run.errorCode === 'coordination_approval_required' ? run.errorMessage?.trim() : null;
  const text = approvalBlock || reply || (run.status === 'failed' && run.errorMessage?.trim()) || fallback;
  const body = fitText(oneLine(text), LINE_BODY_MAX);
  const fullBody = fitText(text, FULL_BODY_MAX);
  return fullBody === body ? { body } : { body, fullBody };
}

/**
 * A run reached a terminal status: notify now. `queueRunTerminal` is the same notification
 * recorded inside a transaction, to send after commit.
 */
export async function notifyRunTerminal(runId: string): Promise<void> {
  const { notification: built, turn } = runTerminal(runId);
  if (turn) recordTurnEnd(turn.chatSessionId, turn.decision);
  if (built) await notify(built.event, built.options);
}

export function queueRunTerminal(runId: string): QueuedNotification | null {
  const { notification: built, turn } = runTerminal(runId);
  if (turn) recordTurnEnd(turn.chatSessionId, turn.decision);
  return built ? queueNotification(built.event, built.options) : null;
}

/** An agent asked the human for input (a permission/question request was persisted, spec §2.4). */
export interface NeedsInputArgs {
  sessionId: string;
  requestId: string;
  title: string;
  body: string;
}

export function needsInputNotification(args: NeedsInputArgs): NotificationEvent | null {
  const session = getChatSession(args.sessionId);
  if (!session) return null;
  // A reviewer isn't a chat to open. What it asks shows in the chat whose work it reads.
  const chatId = (session.surfaceKind === 'result_review' && chatUnderReviewBy(session.id)) || session.id;
  return {
    type: 'execution.needs_input',
    userId: session.userId,
    dedupeKey: `execution.needs_input:${args.requestId}`,
    title: args.title,
    body: args.body,
    // `?session=` opens the chat that needs input (there is no `/executions/<id>` page).
    url: `/?session=${chatId}`,
  };
}

export async function notifyNeedsInput(args: NeedsInputArgs): Promise<void> {
  const event = needsInputNotification(args);
  if (event) await notify(event);
}

/**
 * A message the agent sent while its turn goes on (`midTurnMessage`), recorded
 * inside the transaction that stored it, to send after commit. A question
 * needs the person. Anything else is news from work still running.
 */
export function queueMidTurnMessage(event: ChatEventRecord): QueuedNotification | null {
  const message = midTurnMessage(event);
  if (!message) return null;
  const chat = getChatSession(event.sessionId);
  const text = messageText(event.content ?? '', nameEntity);
  if (!chat || !text) return null;
  const label = (chat.executionId ? getExecution(chat.executionId)?.label : null)
    ?? chat.label
    ?? (chat.workspaceId ? getWorkspace(chat.workspaceId)?.name : null)
    ?? resolveCoordinatorName(getUserState()?.coordinatorName);
  const body = fitText(oneLine(text), LINE_BODY_MAX);
  const fullBody = fitText(text, FULL_BODY_MAX);
  return queueNotification({
    type: message.asks ? 'execution.needs_input' : 'agent.message',
    userId: chat.userId,
    dedupeKey: `mid-turn:${event.id}`,
    title: message.asks ? turnPingTitle('needs_you', label) : label,
    ...(fullBody === body ? { body } : { body, fullBody }),
    url: `/?session=${chat.id}`,
  });
}

/** What a pull request watch tells the person (src/lib/github/watch/service.ts), to send after commit. */
export function queuePullWatchNote(args: { sessionId: string; key: string; text: string; done: boolean }): QueuedNotification | null {
  const session = getChatSession(args.sessionId);
  if (!session) return null;
  const label = session.label ?? (session.executionId ? getExecution(session.executionId)?.label : null) ?? 'Pull request';
  return queueNotification({
    type: args.done ? 'execution.finished' : 'execution.needs_input',
    userId: session.userId,
    dedupeKey: `pull-watch:${args.key}`,
    title: turnPingTitle(args.done ? 'done' : 'needs_you', label),
    body: args.text,
    url: `/?session=${args.sessionId}`,
  });
}

/** The needs-input notification recorded inside a transaction, to send after commit. */
export function queueNeedsInput(args: NeedsInputArgs): QueuedNotification | null {
  const event = needsInputNotification(args);
  return event ? queueNotification(event) : null;
}
