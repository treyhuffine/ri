/**
 * Forking a chat (docs/forking-chats.md): a new tab that goes on from an
 * earlier message, while the original stays as it is. Making one only works
 * out where it starts. Its harness makes the copy when the first message is
 * sent, so one nobody uses costs nothing.
 */

import type { ChatSessionRecord, ChatSessionWithExecution } from '@/db/types';
import { ActionError } from '@/lib/actions/types';
import type { ChatEventDTO } from '@/lib/api/dto/chat-event';
import { chatPlacement, getChatSession, getDevice, getHome, listChatEvents, listNativeSessions } from '@/lib/db/queries';
import { isRunning } from '@/lib/executor/live-state';
import { harnessDefinition } from '@/lib/harness/registry';
import { isImportMirror } from '@/lib/import/mirror';
import { ExecutorError } from '@/lib/runner/errors';
import { chatEventProjector } from '@/lib/team/chat-event-view';
import * as events from './queries';
import type { ForkedConversation, ForkedFrom, ForkHistory } from './types';

/** Chats one can go back through. Each is a fork of the next, so this is a guard against bad data, not a limit anyone meets. */
const MAX_DEPTH = 50;

/** The chat an event is in. */
export const eventSession = (eventId: string) => events.placedEvent(eventId)?.sessionId ?? null;

const deviceName = (id: string | null) => (id && getDevice(id)?.name) || 'another computer';

/**
 * The conversation that had an event in it. A chat has had more than one when
 * its work moved between computers, so it's the one that was open then.
 */
function conversationAt(chat: ChatSessionWithExecution, at: string): Pick<ForkedConversation, 'sessionId' | 'deviceId'> | null {
  const sessions = listNativeSessions(chat.id);
  const open = sessions.filter((session) => session.startedAt <= at).at(-1) ?? sessions[0];
  if (open) return { sessionId: open.nativeSessionId, deviceId: open.deviceId };
  return chat.externalSessionId ? { sessionId: chat.externalSessionId, deviceId: getHome()?.hostDeviceId ?? null } : null;
}

/**
 * Where a fork of `source` starts. `edit` leaves out the person's message the
 * event is, to send it again with other words. Otherwise the event is one of
 * the agent's, and the fork keeps everything up to the next message.
 */
export function forkPoint(source: ChatSessionWithExecution, input: { eventId: string; edit: boolean }): ForkedFrom {
  const harness = harnessDefinition(source.harness);
  if (!harness.maximumCapabilities.fork) throw new ActionError('unsupported', `${harness.name} can't go on from an earlier message.`);
  if (isImportMirror(source)) throw new ActionError('unsupported', 'Continue this chat here first, then fork it.');
  const chosen = events.placedEvent(input.eventId);
  if (!chosen || chosen.sessionId !== source.id) throw new ActionError('not_found', 'That message is no longer here.');
  if (input.edit !== (chosen.source === 'user')) throw new ActionError('invalid_params', input.edit ? 'Only a message to the agent can be sent again.' : 'Fork from one of the agent\'s replies.');

  const before = input.edit ? chosen : events.nextMessage(chosen);
  const kept = events.lastHarnessEvent(source.id, before);
  const from = { sessionId: source.id, beforeEventId: before?.id ?? null, edited: input.edit };
  // Nothing of the agent's comes first: what the chat itself started with, if it's a fork, or an empty chat.
  if (!kept) {
    if (!input.edit) throw new ActionError('unsupported', 'This reply was made before Ri could fork chats.');
    return { ...from, history: source.forkedFrom?.history ?? null, native: source.forkedFrom?.native ?? null };
  }
  // A message sent while Codex works can join the turn under way, and Codex copies whole turns only.
  if (source.harness === 'codex' && before && kept.turnId && joinedTurn(kept, before)) {
    throw new ActionError('unsupported', input.edit
      ? 'This message was sent while Codex was still working on the one before it, so it can\'t be changed on its own. Change the earlier one instead.'
      : 'This reply was made while Codex was still working, so there is no point to fork from here. Pick an earlier or later reply.');
  }
  const conversation = conversationAt(source, kept.createdAt);
  if (!conversation) throw new ActionError('unsupported', 'This part of the chat has no saved conversation to go on from.');
  const here = chatPlacement(source.id)?.deviceId ?? null;
  if (conversation.deviceId && here && conversation.deviceId !== here) {
    throw new ActionError('conflict', `This part of the chat ran on ${deviceName(conversation.deviceId)}, which has the conversation. Pick a message from after the work moved, or move the work back there first.`);
  }
  // A message that got no answer isn't part of what's kept, so it isn't shown either.
  const through = events.eventBefore(source.id, events.nextMessage(kept) ?? before);
  return {
    ...from,
    history: { sessionId: source.id, throughEventId: through?.id ?? kept.id },
    native: { ...conversation, eventId: kept.eventId, messageId: kept.messageId, turnId: kept.turnId },
  };
}

/** Whether a message went into the turn that was already going, which hasn't said anything since when it was only just sent. */
function joinedTurn(kept: NonNullable<ReturnType<typeof events.lastHarnessEvent>>, message: events.PlacedEvent): boolean {
  const next = events.nextHarnessEvent(message);
  return next ? next.turnId === kept.turnId : isRunning(message.sessionId) && !events.turnEndedBetween(kept, message);
}

/**
 * What a chat's harness has yet to copy: for a fork that has never had a
 * conversation of its own, or a chat that hasn't had one since the person
 * changed a message in it. One whose work moved to another computer has none
 * open either, and starts there from what's handed over, like any chat.
 */
export function pendingFork(chatSessionId: string): ForkedConversation | null {
  const chat = getChatSession(chatSessionId);
  const from = chat?.rewoundTo ? chat.rewoundTo.native : chat?.forkedFrom?.native;
  return from && !conversationSince(chat!) ? from : null;
}

/** Whether a chat has a conversation of its own, or had one since the person last changed a message in it. */
function conversationSince(chat: ChatSessionRecord): boolean {
  const since = chat.rewoundTo?.at ?? '';
  return !!chat.externalSessionId || listNativeSessions(chat.id).some((session) => session.startedAt >= since);
}

/** The person changed the chat's first message, and the conversation that starts over from it hasn't begun. */
export function startsOver(chatSessionId: string): boolean {
  const chat = getChatSession(chatSessionId);
  return !!chat?.rewoundTo && !chat.rewoundTo.native && !conversationSince(chat);
}

/** Refuse to start rather than start without the conversation the person sees above their message. */
export function assertCanFork(fork: ForkedConversation, target: { deviceId: string; isHome: boolean }, supported: boolean): void {
  const deviceId = target.isHome ? getHome()?.hostDeviceId ?? null : target.deviceId;
  if (fork.deviceId && deviceId && fork.deviceId !== deviceId) {
    throw new ExecutorError('unsupported', `The conversation this chat goes on from is on ${deviceName(fork.deviceId)}. Move the work back there, or start a new chat.`);
  }
  if (!supported) throw new ExecutorError('unsupported', `${deviceName(deviceId)} runs an older Ri that can't fork chats. Update Ri there.`);
}

/** Said with the first message of a copied conversation, which ends at a point the folder may be past. */
export const FORK_NOTE = '<ri_note>The person went back to this point of the conversation in Ri and is going on from here. Anything done after this point, by you or anyone else, isn\'t in this conversation but may be in the files. Read files again before relying on what you remember of them.</ri_note>';

/** The chats a fork's earlier messages are in, nearest first. */
export function ancestry(forkedFrom: ForkedFrom | null): ForkHistory[] {
  const chain: ForkHistory[] = [];
  const seen = new Set<string>();
  for (let next = forkedFrom?.history ?? null; next && !seen.has(next.sessionId) && chain.length < MAX_DEPTH;) {
    chain.push(next);
    seen.add(next.sessionId);
    next = getChatSession(next.sessionId)?.forkedFrom?.history ?? null;
  }
  return chain;
}

export interface ForkHistoryPage {
  /** Oldest first, like a chat's own page. Each says which chat it's in. */
  events: ChatEventDTO[];
  /** Where the page before these starts, or null at the beginning. */
  before: string | null;
}

/**
 * The messages a fork starts with, newest page first, read from the chats
 * that have them. `allow` decides for each of those chats, since the person
 * may not be able to see one. What's before it stays hidden too.
 */
export function forkHistory(chatSessionId: string, page: { before?: string; limit: number }, allow: (sessionId: string) => void): ForkHistoryPage {
  allow(chatSessionId);
  const chain = ancestry(getChatSession(chatSessionId)?.forkedFrom ?? null);
  const from = page.before ? events.placedEvent(page.before)?.sessionId : null;
  let at = page.before ? chain.findIndex((part) => part.sessionId === from) : 0;
  if (at < 0) return { events: [], before: null };
  const parts: ChatEventDTO[][] = [];
  let left = page.limit;
  let before = page.before;
  let oldest: string | null = null;
  for (; at < chain.length && left > 0; at++) {
    const { sessionId, throughEventId } = chain[at]!;
    allow(sessionId);
    const rows = listChatEvents(sessionId, before ? { before, limit: left } : { through: throughEventId, limit: left });
    const project = chatEventProjector(getChatSession(sessionId));
    parts.unshift(rows.flatMap((row) => project(row) ?? []));
    left -= rows.length;
    oldest = rows[0]?.id ?? oldest;
    before = undefined;
  }
  return { events: parts.flat(), before: left === 0 ? oldest : null };
}
