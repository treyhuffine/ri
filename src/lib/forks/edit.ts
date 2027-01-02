/**
 * Changing a message (docs/forking-chats.md, "Changing a message"): the chat
 * goes back to just before one of the person's messages and carries on from
 * the new one. It's the same chat throughout, with the same tab, title and
 * link. What the change replaces is kept in a closed chat beside it, the
 * earlier version, with the harness conversation it was having.
 */

import type { ChatEventRecord, ChatSessionRecord, ChatSessionWithExecution, WorkerCommandActor } from '@/db/types';
import { ActionError } from '@/lib/actions/types';
import { getDb } from '@/lib/db';
import {
  chatPlacement, createChatSession, getChatEventById, getChatSessionWithExecution, getDevice,
  getLatestPlanEvent, queueWorkerCommand, recordChatSendRefusal, updateChatSession,
} from '@/lib/db/queries';
import * as executor from '@/lib/executor/adapter';
import { publishChatEvent, publishMessagesReplaced, publishSessionLifecycle } from '@/lib/realtime/bus';
import { unconfirmedCloseRefusal } from '@/lib/runner/live-state';
import { standInTitle } from '@/lib/sessions/chat-title';
import { closeChatAdmission } from '@/lib/sessions/lifecycle-admission';
import { awaitWorkerCommand, CommandFailedError } from '@/lib/workers/await-command';
import { deviceSupportsCapability, isDeviceConnected, wakeDevice } from '@/lib/workers/hub';
import type { QuiescePayload } from '@/lib/worker/handlers';
import * as events from './queries';
import { ancestry, forkPoint } from './service';
import type { EditedMessage, ForkedFrom } from './types';

/** How long the agent gets to stop here, and on another computer, where its last events have to arrive too. */
const STOP_MS = 15_000;
const STOP_ELSEWHERE_MS = 60_000;

export interface MessageEdit {
  chat: ChatSessionWithExecution;
  /** The first of the chat's own events that goes: the message, or all of them when it's one the chat started with. */
  from: events.PlacedEvent | null;
  /** Where the conversation goes on from. */
  point: ForkedFrom;
  /** The message is one of those a fork starts with, so the fork starts from an earlier point now. */
  inherited: boolean;
}

/**
 * What changing a message does to its chat, or why it can't be changed.
 * Nothing is stopped or moved yet. `memberId` is who's asking, in a team.
 */
export function planEdit(chat: ChatSessionWithExecution, eventId: string, memberId: string | null = null): MessageEdit {
  const message = getChatEventById(eventId);
  const inherited = !!message && message.sessionId !== chat.id;
  const source = !message ? null : !inherited ? chat
    : ancestry(chat.forkedFrom).some((part) => part.sessionId === message.sessionId) ? getChatSessionWithExecution(message.sessionId) : null;
  if (!message || !source) throw new ActionError('not_found', 'That message is no longer here.');
  if (message.senderSessionId || (message.raw as { agentCoordination?: unknown } | null)?.agentCoordination) {
    throw new ActionError('invalid_params', 'Only a message you wrote can be changed.');
  }
  if (memberId && message.authorMemberId !== memberId) throw new ActionError('invalid_params', 'Only the person who wrote a message can change it.');
  const point = forkPoint(source, { eventId, edit: true });
  const from = inherited ? events.firstEvent(chat.id) : message;
  if (memberId && from && events.writtenByOthersSince(from, memberId)) {
    throw new ActionError('conflict', 'Someone else has written in this chat since. Fork the chat from an earlier reply instead.');
  }
  if (memberId && from && events.answeringEarlier(from)) {
    throw new ActionError('conflict', 'The agent is still answering an earlier message. Change this one once it gets to it.');
  }
  return { chat, from, point, inherited };
}

async function stopHere(chatId: string, actor: WorkerCommandActor): Promise<void> {
  await executor.abort(chatId, actor, { forMessage: true });
  for (const deadline = Date.now() + STOP_MS; executor.isRunning(chatId);) {
    if (Date.now() > deadline) throw new ActionError('conflict', "The agent hasn't stopped yet. Send your change again in a moment.");
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  // The next message starts a copy of the conversation, which takes a new process.
  const report = await executor.close(chatId, actor);
  if (!report.closed) throw new ActionError('conflict', unconfirmedCloseRefusal(chatId, report.error));
}

/** A connected computer whose Ri knows a chat's next message may go on in another conversation. */
const EDITS_CAPABILITY = 'message-edits.v1';

/** On a connected computer, which acknowledges once everything the chat did there has reached the home. */
async function stopElsewhere(chatId: string, placement: NonNullable<ReturnType<typeof chatPlacement>>, actor: WorkerCommandActor): Promise<void> {
  const name = getDevice(placement.deviceId)?.name ?? 'The computer this chat runs on';
  if (!isDeviceConnected(placement.deviceId)) throw new ActionError('conflict', `${name} isn't connected, so the agent can't go back there. Send your change again once it is.`);
  if (!deviceSupportsCapability(placement.deviceId, EDITS_CAPABILITY)) throw new ActionError('conflict', `Update Ri on ${name} before changing a message in a chat there.`);
  await executor.abort(chatId, actor, { forMessage: true });
  const payload: QuiescePayload = { chatSessionIds: [chatId], rewinds: true };
  const command = queueWorkerCommand({ deviceId: placement.deviceId, kind: 'quiesce', payload, actor, chatSessionId: chatId, executionId: placement.executionId, generation: placement.generation });
  wakeDevice(placement.deviceId);
  try {
    await awaitWorkerCommand(command.id, STOP_ELSEWHERE_MS, 'Stopping the agent');
  } catch (error) {
    if (error instanceof CommandFailedError) throw new ActionError('conflict', `The agent couldn't be stopped on ${name}, so your message wasn't changed. ${error.message}`);
    throw error;
  }
}

/** Saves the new message in the same step that takes the old ones out of the chat. What `save` adds to `broadcasts` is announced once it's done. */
export type SaveEdit = (save: (edited: EditedMessage, broadcasts: ChatEventRecord[]) => ChatEventRecord) => ChatEventRecord;

/**
 * Stop the chat's agent and send the changed message with `send`. Nothing
 * else can start the agent in between. `stop` is how a team's chat stops.
 */
export async function changeMessage<T>(edit: MessageEdit, actor: WorkerCommandActor, send: (save: SaveEdit) => Promise<T>, stop?: () => Promise<void>): Promise<T> {
  const { id } = edit.chat;
  let held: (() => void) | null = closeChatAdmission(id, 'A message in this chat is being changed. Try again in a moment.');
  const release = () => { held?.(); held = null; };
  try {
    const placement = chatPlacement(id);
    if (stop) await stop();
    else if (placement && !placement.isHome) await stopElsewhere(id, placement, actor);
    else await stopHere(id, actor);
    return await send((save) => {
      const row = replaceMessage(edit, save);
      // In the same tick: the new message is the chat's next turn.
      release();
      return row;
    });
  } finally { release(); }
}

/**
 * The message, with all that came after it, goes to the earlier version, and
 * the new one takes its place. Both happen or neither does.
 */
function replaceMessage(edit: MessageEdit, save: Parameters<SaveEdit>[0]): ChatEventRecord {
  const { chat: { id }, point } = edit;
  const broadcasts: ChatEventRecord[] = [];
  const { row, version } = getDb().transaction(() => {
    // As it is now. Stopping it added its last events and may have changed the rest.
    const chat = getChatSessionWithExecution(id);
    if (!chat || chat.status === 'archived') throw new ActionError('conflict', 'This chat is closed. Open it again to change a message.');
    const now = new Date().toISOString();
    const unanswered = edit.from && !edit.inherited ? events.unansweredMessages(id, events.lastHarnessEvent(id, edit.from), edit.from) : [];
    updateChatSession(id, {
      ...NO_CONVERSATION,
      rewoundTo: { at: now, native: point.native },
      ...(edit.inherited ? { forkedFrom: point } : {}),
      // These were about the work that's leaving the conversation.
      goal: null, effortBeforeGoal: null, effort: chat.effortBeforeGoal ?? chat.effort, limitState: null,
    });
    const version = edit.from && keepVersion(chat, edit.from, now);
    // The checklist before this message is as finished as it was.
    updateChatSession(id, { planClosedId: getLatestPlanEvent(id)?.id ?? null });
    return { version, row: save({ ...(version ? { version: version.id } : {}), ...(unanswered.length > 0 ? { unanswered } : {}) }, broadcasts) };
  }, { behavior: 'immediate' });
  publishMessagesReplaced(id, row.id, edit.from?.id ?? null);
  if (version) publishSessionLifecycle(version.id, version.executionId);
  for (const event of broadcasts) publishChatEvent(event);
  return row;
}

function versionTitle(messageId: string): string | null {
  const message = getChatEventById(messageId);
  return message && standInTitle(message, message.attachments ?? []);
}

/** A chat whose next message starts a conversation, or a copy of one. */
const NO_CONVERSATION = {
  externalProviderType: null, externalSessionId: null, externalTranscriptPath: null,
  externalSyncOffset: null, externalSyncLastEventId: null, externalHistoryCheckpoint: null,
};

/** The closed chat that has what a chat said from `from` on, in the conversation it was having. */
function keepVersion(chat: ChatSessionWithExecution, from: events.PlacedEvent, now: string): ChatSessionRecord {
  const kept = events.eventBefore(chat.id, from);
  const version = createChatSession({
    type: chat.type, surfaceKind: chat.surfaceKind, surfaceRef: chat.surfaceRef, userId: chat.userId, createdByMemberId: chat.createdByMemberId,
    workspaceId: chat.workspaceId, executionId: chat.executionId, deviceId: chat.deviceId, agentCoordinationPolicy: chat.agentCoordinationPolicy,
    harness: chat.harness, model: chat.model, modelVariant: chat.modelVariant, effort: chat.effortBeforeGoal ?? chat.effort,
    serviceTier: chat.serviceTier, ultracode: chat.ultracode, permissionMode: chat.permissionMode, prePlanMode: chat.prePlanMode, appTools: chat.appTools,
    externalProviderType: chat.externalProviderType, externalSessionId: chat.externalSessionId, externalTranscriptPath: chat.externalTranscriptPath,
    externalSyncOffset: chat.externalSyncOffset, externalSyncLastEventId: chat.externalSyncLastEventId, externalHistoryCheckpoint: chat.externalHistoryCheckpoint,
    rewoundTo: chat.rewoundTo,
    forkedFrom: {
      sessionId: chat.id, beforeEventId: null, edited: false, native: chat.forkedFrom?.native ?? null, replaced: true,
      history: kept ? { sessionId: chat.id, throughEventId: kept.id } : chat.forkedFrom?.history ?? null,
    },
    // Named by the message as it was, which is what tells one version from another.
    label: versionTitle(from.id),
    status: 'archived', archivedAt: now, startedAt: from.createdAt, lastActivityAt: chat.lastActivityAt, lastOutcomeEventAt: chat.lastOutcomeEventAt, lastViewedAt: now,
  });
  events.handOverConversations(chat, version.id, now);
  events.moveEvents(from, version.id);
  if (chat.surfaceKind === 'imported_agent') events.moveImport(chat.id, version.id);
  // Forks that start with one of the messages that moved read it where it is now.
  for (const fork of chat.executionId ? events.forksIn(chat.executionId) : []) {
    const history = fork.forkedFrom?.history;
    if (fork.id === version.id || history?.sessionId !== chat.id || events.placedEvent(history.throughEventId)?.sessionId !== version.id) continue;
    updateChatSession(fork.id, { forkedFrom: { ...fork.forkedFrom!, history: { ...history, sessionId: version.id } } });
  }
  // Opening a chat sends a last message nobody answered. This one was changed instead.
  const last = events.lastTurnEvent(version.id);
  if (last?.source === 'user' || last?.source === 'permission_response') recordChatSendRefusal(version.id, last.id, 'This message was changed before the agent answered it.');
  return version;
}
