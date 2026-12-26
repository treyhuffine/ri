/**
 * A chat's message queue (docs/message-queue.md).
 *
 * While a chat is working, a message the person sends waits here instead of
 * going to the agent. The home sends the next one as the chat's next message
 * once the chat goes quiet after a turn that finished normally. A turn the
 * person stopped, or one that failed, holds the queue until they act: Send
 * now on a message, or a message of their own. Send now gives a message to
 * the agent at once. A harness that takes messages mid-turn (Claude, Codex)
 * gets it in the turn under way. One that can't has its turn stopped first.
 *
 * A message can also wait for a time (`send_at`, docs/send-later.md): the
 * person's Send later, or the Continue Ri queues when a usage limit stops a
 * turn (`chat-limit.ts`). Once its time comes it goes as soon as the chat is
 * quiet, ahead of the rest, even while the queue is held: its time was chosen.
 * In Persistent or toward a goal the chat may work for hours, so there it goes
 * into the turn (docs/persistent-mode.md, docs/goals.md).
 *
 * The queue lives on the home, so it keeps moving with no screen open, and
 * every screen showing the chat sees the same queue. Only personal chats
 * queue: a team's shared chat already runs one member's turn at a time.
 */
import { ActionError } from '@/lib/actions/types';
import type { Attachment, ChatEventRecord, QueuedMessageRecord, WorkerCommandActor } from '@/db/types';
import * as q from '@/lib/db/queries';
import * as executor from '@/lib/executor/adapter';
import { harnessCapabilitiesOn } from '@/lib/executor/devices';
import { worksForHours } from '@/lib/goals/goal';
import { isImportMirror } from '@/lib/import/mirror';
import { processState } from '@/lib/process-state';
import { normalizeTimestamp } from '@/lib/utils/timestamps';
import { admitNewMessage, sendHumanMessage } from './send-message';
import { holdQueue, lastTurnFinishedNormally, provideQueueSender } from './message-queue-state';
import { queueContinueNow, setLimitAutoContinue, takeLimitPlace } from './chat-limit';
import { publishQueue, queueSnapshot, queuedMessageView, type QueueSnapshot, type QueuedMessageView } from './queue-view';
import { timedHistoryItem, type TimedHistoryItem } from './timed-history';

export { queuedMessageView, type QueueSnapshot, type QueuedMessageView } from './queue-view';

/** The chat's queue, and the usage limit it waits out, if any. */
export function listQueue(chatSessionId: string): QueueSnapshot {
  queueChat(chatSessionId);
  return queueSnapshot(chatSessionId);
}

/** What already arrived in the chat by time, newest first, for Send later's History. */
export function timedHistory(chatSessionId: string): TimedHistoryItem[] {
  queueChat(chatSessionId);
  return q.listTimedMessages(chatSessionId)
    .map((row) => timedHistoryItem(row))
    .filter((item): item is TimedHistoryItem => item !== null);
}

/** The soonest and latest a person can schedule a message for. */
const MIN_SEND_LATER_MS = 10_000;
const MAX_SEND_LATER_MS = 366 * 24 * 60 * 60_000;

/** A time a person picked for a message, normalized, or a refusal. */
function sendLaterTime(value: string, now = Date.now()): string {
  const at = Date.parse(value);
  if (!Number.isFinite(at)) throw new ActionError('invalid_params', 'That time is not a time.');
  if (at < now + MIN_SEND_LATER_MS) throw new ActionError('invalid_params', 'Choose a time in the future.');
  if (at > now + MAX_SEND_LATER_MS) throw new ActionError('invalid_params', 'Choose a time within a year.');
  return new Date(at).toISOString();
}

/** Chats being sent from their queue now, so two quiet edges can't send twice. */
const sending = processState('message-queue.sending', () => new Set<string>());

/** A personal chat that takes the person's messages, or a refusal saying why not. */
function queueChat(chatSessionId: string) {
  const chat = q.getChatSessionWithExecution(chatSessionId);
  if (!chat) throw new ActionError('not_found', 'This chat no longer exists.');
  if (chat.surfaceKind === 'team_chat') throw new ActionError('unsupported', 'A shared chat already takes one message at a time.');
  if (chat.surfaceKind === 'result_review') throw new ActionError('unsupported', 'A background reviewer cannot receive messages.');
  if (isImportMirror(chat)) throw new ActionError('unsupported', 'Continue this chat here before sending to it.');
  return chat;
}

/** Working, by the same reading coordination uses before it delivers a message. */
function busy(chatSessionId: string): boolean {
  return executor.isRunning(chatSessionId) || executor.hasBackgroundTasks(chatSessionId) || q.hasPendingCoordinationSend(chatSessionId);
}

/** Working in Persistent or toward a goal, which may take hours. */
function workingForHours(chatSessionId: string): boolean {
  return executor.isRunning(chatSessionId) && worksForHours(q.getChatSession(chatSessionId));
}

export interface QueueMessageInput {
  chatSessionId: string;
  /** The client's id for it, so a retried add finds the first. Becomes the sent message's id. */
  id: string;
  content: string;
  attachments: Attachment[];
  draft: Record<string, unknown> | null;
  /** App context frozen when it was queued (`freezeConnectedContext`). */
  appContext: unknown[] | null;
  apiKeyId: string | null;
  /** It's about to be sent now (`sendQueuedNow`), so the queue mustn't take it first. */
  sendingNow?: boolean;
  /** Send it at this time (Send later). Otherwise it goes after the current turn. */
  sendAt?: string | null;
  /**
   * The workstream's pad as the person saw it when they queued this, for an
   * `@scratchpad` mention. What's shared is fixed now, so the message doesn't
   * pick up what they write while it waits (docs/scratchpad.md).
   */
  sharedScratchpad?: string | null;
}

/**
 * Put a message at the end of the chat's queue, or, with `sendAt`, among
 * the ones waiting for a time. While the chat waits out a usage limit, the
 * first message queued takes the wait's place and goes at its time. If the
 * chat went quiet after a finished turn while it was on its way, it goes at
 * once.
 */
export function queueMessage(input: QueueMessageInput): QueuedMessageView {
  const chat = queueChat(input.chatSessionId);
  if (chat.status === 'archived') throw new ActionError('conflict', 'This chat is archived. Open it again to send to it.');
  const content = input.content.trim();
  if (!content) throw new ActionError('invalid_params', 'There is nothing to queue.');
  if (q.getChatEventById(input.id)) throw new ActionError('conflict', 'This message was sent already.');
  if (input.sendAt && input.sendingNow) throw new ActionError('invalid_params', 'A message is sent now or later, not both.');
  const existing = q.getQueuedMessage(chat.id, input.id);
  const scheduled = input.sendAt ? { sendAt: sendLaterTime(input.sendAt), limitEventId: null }
    : !input.sendingNow && !existing ? takeLimitPlace(chat.id)
    : null;
  const { message, created } = q.addQueuedMessage({
    id: input.id,
    chatSessionId: chat.id,
    content,
    attachments: input.attachments,
    draft: input.draft,
    appContext: input.appContext?.length ? input.appContext : null,
    apiKeyId: input.apiKeyId,
    sendAt: scheduled?.sendAt ?? null,
    limitEventId: scheduled?.limitEventId ?? null,
    automatic: false,
  });
  if (created) q.shareScratchpadWithMessage({ messageId: message.id, chatSessionId: chat.id, content, visible: input.sharedScratchpad });
  if (created) publishQueue(chat.id);
  if (!input.sendingNow) void drainMessageQueue(chat.id);
  return queuedMessageView(message);
}

/** Move a queued message to another time (Send later's "Change when it sends"). */
export function rescheduleQueued(chatSessionId: string, id: string, sendAt: string): QueuedMessageView {
  queueChat(chatSessionId);
  const moved = q.updateQueuedMessage(chatSessionId, id, { sendAt: sendLaterTime(sendAt) });
  if (!moved) throw new ActionError('not_found', 'That message has left the queue.');
  publishQueue(chatSessionId);
  return queuedMessageView(moved);
}

/**
 * The limit line's checkbox: on queues Ri's Continue for the reset (or for
 * `at`, when the provider didn't say), off takes it away. Remembered as the
 * default for the next limit.
 */
export function setChatLimitAutoContinue(chatSessionId: string, on: boolean, at?: string): QueueSnapshot {
  queueChat(chatSessionId);
  setLimitAutoContinue(chatSessionId, on, at ? sendLaterTime(at) : undefined);
  return queueSnapshot(chatSessionId);
}

/** The limit line's Continue, once the reset has passed: Ri's Continue goes now. */
export async function continueAfterLimit(chatSessionId: string): Promise<QueueSnapshot> {
  const chat = queueChat(chatSessionId);
  if (chat.status === 'archived') throw new ActionError('conflict', 'This chat is archived. Open it again to send to it.');
  queueContinueNow(chatSessionId);
  await drainMessageQueue(chatSessionId);
  return queueSnapshot(chatSessionId);
}

/** Take a message out of the queue: deleted, or back in the composer to edit. */
export function removeFromQueue(chatSessionId: string, id: string): QueuedMessageView | null {
  queueChat(chatSessionId);
  const removed = q.removeQueuedMessage(chatSessionId, id);
  // Queued again after an edit, it shares the pad as it is then.
  if (removed) q.forgetSharedScratchpad(id);
  if (removed) publishQueue(chatSessionId);
  return removed ? queuedMessageView(removed) : null;
}

/**
 * A scheduled message stops waiting for its time: it stays queued as an
 * ordinary message, held for the person.
 */
function releaseFromSchedule(chatSessionId: string, messages: readonly QueuedMessageRecord[]): void {
  for (const message of messages) {
    // Ri's own Continue belongs to its limit. Kept as a plain message, it
    // would go into whatever the chat is doing next, so it goes instead.
    if (message.automatic) q.removeQueuedMessage(chatSessionId, message.id);
    else q.updateQueuedMessage(chatSessionId, message.id, { sendAt: null, limitEventId: null });
  }
  if (messages.length > 0) publishQueue(chatSessionId);
}

/**
 * Send the chat's next queued message, if one is due and the chat is quiet
 * with nothing else sending from its queue. A scheduled message whose time has
 * come goes first, even while the queue is held. Otherwise the oldest queued
 * message goes, once the last turn finished normally. Called when a turn
 * ends, when the chat goes quiet, when a message is queued and on the
 * scheduler's tick. A chat working in Persistent or toward a goal takes a
 * scheduled message into its turn. A message the chat refuses (its budget is spent, a source
 * it names is gone) stays queued, without a time, and the chat says why.
 */
export async function drainMessageQueue(chatSessionId: string): Promise<void> {
  if (sending.has(chatSessionId)) return;
  const working = busy(chatSessionId);
  if (working && !workingForHours(chatSessionId)) return;
  const now = new Date().toISOString();
  const due = q.nextDueScheduledMessage(chatSessionId, now);
  const next = due ?? (!working && lastTurnFinishedNormally(chatSessionId) ? q.nextQueuedMessage(chatSessionId) : null);
  if (!next) return;
  const chat = q.getChatSessionWithExecution(chatSessionId);
  if (!chat) return;
  if (chat.status !== 'active') {
    // Nothing goes into an archived chat. A message whose time came waits,
    // without a time, for the chat to be opened again.
    if (due) {
      releaseFromSchedule(chatSessionId, q.listQueuedMessages(chatSessionId)
        .filter((message) => message.sendAt && message.sendAt <= now));
    }
    return;
  }
  sending.add(chatSessionId);
  try {
    if (working && !await takesMessagesMidTurn(chat)) return;
    // "Sent later" only for a message that really waited: not the limit line's Continue, sent on the click.
    const waited = !!due && Date.parse(due.sendAt!) - Date.parse(normalizeTimestamp(due.createdAt)) >= 60_000;
    await sendQueued(chat, next, { sentLater: waited });
  } catch (error) {
    // It stays queued, and a scheduled one loses its time so it isn't tried
    // again every minute. Saying so once is enough: the queue waits for the person.
    if (due) releaseFromSchedule(chatSessionId, [due]);
    const reason = error instanceof Error ? error.message : String(error);
    const said = due?.automatic
      ? `Ri's Continue after the usage limit wasn't sent: ${reason}`
      : `Your ${due ? 'scheduled' : 'queued'} message wasn't sent: ${reason} It's still in the queue.`;
    q.insertChatEvent({ sessionId: chatSessionId, role: 'system', source: 'error', content: said });
  } finally {
    sending.delete(chatSessionId);
  }
}
provideQueueSender(drainMessageQueue);

/** Wait for a stopped turn to let go of the chat, for a harness that takes one message at a time. */
async function quiet(chatSessionId: string, timeoutMs = 15_000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (executor.isRunning(chatSessionId)) {
    if (Date.now() > deadline) return false;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return true;
}

/** Whether the chat's harness takes a message during a turn, where the chat runs. */
async function takesMessagesMidTurn(chat: NonNullable<ReturnType<typeof q.getChatSessionWithExecution>>): Promise<boolean> {
  const placement = q.chatPlacement(chat.id);
  const cwd = chat.execution?.worktreePath ?? (chat.workspaceId ? q.getWorkspace(chat.workspaceId)?.cwd : undefined);
  return (await harnessCapabilitiesOn(placement ?? { deviceId: '', isHome: true }, chat.harness, placement?.isHome === false ? undefined : cwd)).concurrentSend;
}

/**
 * Send a queued message now, whatever the queue's order. A chat working on a
 * harness that can't take a message mid-turn has its turn stopped first.
 */
export async function sendQueuedNow(chatSessionId: string, id: string, actor: WorkerCommandActor): Promise<ChatEventRecord> {
  const chat = queueChat(chatSessionId);
  if (chat.status === 'archived') throw new ActionError('conflict', 'This chat is archived. Open it again to send to it.');
  const message = q.getQueuedMessage(chatSessionId, id);
  if (!message) throw new ActionError('not_found', 'That message has left the queue.');
  if (sending.has(chatSessionId)) throw new ActionError('conflict', 'A queued message is being sent now. Try again in a moment.');
  sending.add(chatSessionId);
  try {
    if (executor.isRunning(chatSessionId) && !await takesMessagesMidTurn(chat)) {
      await executor.abort(chatSessionId, actor, { forMessage: true });
      if (!await quiet(chatSessionId)) throw new ActionError('conflict', "The current turn hasn't stopped yet. Try Send now again in a moment.");
    }
    return await sendQueued(chat, message);
  } finally {
    sending.delete(chatSessionId);
  }
}

/**
 * Send one queued message as the person's next message, under its own id.
 * It leaves the queue in the same tick it becomes a message, so no screen
 * sees it in both places. Throws the refusal when the chat won't take it.
 */
async function sendQueued(
  chat: NonNullable<ReturnType<typeof q.getChatSessionWithExecution>>,
  message: QueuedMessageRecord,
  options: { sentLater?: boolean } = {},
): Promise<ChatEventRecord> {
  const sent = q.getChatEventById(message.id);
  if (sent) {
    // Saved already (a restart between the save and leaving the queue): it isn't queued any more.
    if (q.removeQueuedMessage(chat.id, message.id)) publishQueue(chat.id);
    if (sent.sessionId !== chat.id) throw new ActionError('conflict', 'This message id belongs to another chat.');
    return sent;
  }
  // The queue waits for this message's turn before it sends another, sent or refused.
  holdQueue(chat.id);
  // Working from here on, so nothing else sends into the chat while the send is prepared.
  const preparation = executor.beginDispatchPreparation(chat.id);
  try {
    const refused = await admitNewMessage(chat.id, message.content);
    if (refused) throw new ActionError('conflict', refusalText(refused.body));
    const result = await sendHumanMessage(chat, {
      id: message.id,
      content: message.content,
      attachments: message.attachments,
      senderSessionId: null,
      actor: { source: 'human', sessionId: null, apiKeyId: message.apiKeyId ?? null },
      connectedContext: message.appContext ?? null,
      // Its time came: the transcript says it was sent later, and when it was meant to go.
      sentLater: options.sentLater && message.sendAt
        ? { sendAt: message.sendAt, ...(message.automatic && message.limitEventId ? { afterLimit: true } : {}) }
        : null,
      limitContinue: !!(message.automatic && message.limitEventId),
      fromQueue: true,
      writtenAt: normalizeTimestamp(message.createdAt),
      isExistingRetry: false,
      onSaved: () => {
        q.removeQueuedMessage(chat.id, message.id);
        publishQueue(chat.id);
      },
    });
    if (!result.ok) throw new ActionError('conflict', refusalText(result.body));
    return result.row;
  } finally {
    executor.endDispatchPreparation(chat.id, preparation);
  }
}

function refusalText(body: unknown): string {
  const value = body as { message?: unknown; error?: unknown } | null;
  const text = typeof value?.message === 'string' ? value.message : typeof value?.error === 'string' ? value.error : 'The chat refused it.';
  return /[.!?]$/.test(text) ? text : `${text}.`;
}
