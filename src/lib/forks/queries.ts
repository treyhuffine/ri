import { and, asc, desc, eq, gt, gte, inArray, isNotNull, isNull, lt, lte, ne, or, sql, type SQL } from 'drizzle-orm';
import type { SQLiteColumn } from 'drizzle-orm/sqlite-core';
import { uuidv7 } from 'uuidv7';
import type { ChatSessionRecord } from '@/db/types';
import { getDb } from '@/lib/db';
import { getHome, listNativeSessions, recordNativeSession } from '@/lib/db/queries';
import { chatEvents, chatRefs, chatSessions, externalSessionImports, mcpToolResults, messageScratchpads, nativeSessions, teamChatTurns, turnChanges, workResults } from '@/lib/db/schema';

/** An event's place in its chat, and the ids its harness gave it. The columns before `raw`, so a row never reads its overflow pages for them. */
const placed = { id: chatEvents.id, sessionId: chatEvents.sessionId, createdAt: chatEvents.createdAt, source: chatEvents.source };
const native = { eventId: chatEvents.externalEventId, messageId: chatEvents.externalMessageId, turnId: chatEvents.externalTurnId };

export interface PlacedEvent {
  id: string;
  sessionId: string;
  createdAt: string;
  source: string;
}

/** What a harness says or does itself, which its saved conversation has too. */
const HARNESS_SOURCES = ['agent', 'thinking', 'tool_call', 'tool_result'];

// The time alone comes first in each, so the index starts there instead of at the end of a long chat.
const earlier = (at: PlacedEvent) => and(lte(chatEvents.createdAt, at.createdAt), or(lt(chatEvents.createdAt, at.createdAt), lt(chatEvents.id, at.id)));
const later = (at: PlacedEvent) => and(gte(chatEvents.createdAt, at.createdAt), or(gt(chatEvents.createdAt, at.createdAt), gt(chatEvents.id, at.id)));

export function placedEvent(id: string): PlacedEvent | null {
  return getDb().select(placed).from(chatEvents).where(eq(chatEvents.id, id)).get() ?? null;
}

/** The nearest event before (or, going forward, after) another in its chat. Walks the chat's own index from there and stops at the first. */
function nearest(sessionId: string, from: PlacedEvent | null, direction: 'before' | 'after', where?: SQL) {
  const order = direction === 'before' ? [desc(chatEvents.createdAt), desc(chatEvents.id)] : [asc(chatEvents.createdAt), asc(chatEvents.id)];
  return getDb().select({ ...placed, ...native }).from(chatEvents)
    .where(and(eq(chatEvents.sessionId, sessionId), from ? (direction === 'before' ? earlier(from) : later(from)) : undefined, where))
    .orderBy(...order).limit(1).get() ?? null;
}

/** The first message to the agent after an event. */
export const nextMessage = (from: PlacedEvent) => nearest(from.sessionId, from, 'after', eq(chatEvents.source, 'user'));

/** The event before another, or the chat's last. */
export const eventBefore = (sessionId: string, before: PlacedEvent | null) => nearest(sessionId, before, 'before');

/** The last thing the harness itself added before an event, a subagent's own steps aside. */
export const lastHarnessEvent = (sessionId: string, before: PlacedEvent | null) => nearest(sessionId, before, 'before', and(
  inArray(chatEvents.source, HARNESS_SOURCES), isNull(chatEvents.externalParentToolCallId),
  or(isNotNull(chatEvents.externalEventId), isNotNull(chatEvents.externalTurnId), isNotNull(chatEvents.externalMessageId)),
));

/** The harness's next event after another, for the turn it's in. */
export const nextHarnessEvent = (from: PlacedEvent) => nearest(from.sessionId, from, 'after', and(
  inArray(chatEvents.source, HARNESS_SOURCES), isNull(chatEvents.externalParentToolCallId), isNotNull(chatEvents.externalTurnId),
));

/** Whether a turn ended between two events. */
export const turnEndedBetween = (after: PlacedEvent, before: PlacedEvent) => nearest(before.sessionId, before, 'before', and(eq(chatEvents.source, 'result'), later(after))) !== null;

/** An event and everything after it in its chat. */
const onwards = (from: PlacedEvent) => and(eq(chatEvents.sessionId, from.sessionId), gte(chatEvents.createdAt, from.createdAt),
  or(gt(chatEvents.createdAt, from.createdAt), gte(chatEvents.id, from.id)));

/** A chat's first event, when all of it goes to an earlier version. */
export const firstEvent = (sessionId: string) => nearest(sessionId, null, 'after');

/** Whether anyone but one member has written in a team chat since an event. */
export const writtenByOthersSince = (from: PlacedEvent, memberId: string) => nearest(from.sessionId, from, 'after',
  and(eq(chatEvents.source, 'user'), isNotNull(chatEvents.authorMemberId), ne(chatEvents.authorMemberId, memberId))) !== null;

/** Whether a team's agent still has a message from before this one to answer, which changing this one would stop. */
export function answeringEarlier(from: PlacedEvent): boolean {
  const turns = getDb().select({ messageId: teamChatTurns.messageEventId, seq: teamChatTurns.seq }).from(teamChatTurns)
    .where(and(eq(teamChatTurns.chatSessionId, from.sessionId), inArray(teamChatTurns.status, ['queued', 'running']))).all();
  const changed = turns.find((turn) => turn.messageId === from.id);
  return !!changed && turns.some((turn) => turn.seq < changed.seq);
}

/**
 * The person's messages between two points that the agent never answered.
 * One that was refused was never part of the conversation, and says so.
 */
export function unansweredMessages(sessionId: string, after: PlacedEvent | null, before: PlacedEvent): string[] {
  const rows = getDb().select({ id: chatEvents.id, source: chatEvents.source, raw: chatEvents.raw }).from(chatEvents)
    .where(and(eq(chatEvents.sessionId, sessionId), after ? later(after) : undefined, earlier(before), inArray(chatEvents.source, ['user', 'error'])))
    .orderBy(asc(chatEvents.createdAt), asc(chatEvents.id)).all();
  const refused = new Set(rows.flatMap(({ source, raw }) => {
    const { subtype, messageId } = (raw ?? {}) as { subtype?: unknown; messageId?: unknown };
    return source === 'error' && subtype === 'send_refused' ? [messageId] : [];
  }));
  return rows.flatMap(({ id, source }) => (source === 'user' && !refused.has(id) ? [id] : []));
}

/** What a chat's recovery looks at to see whether its last message was answered (executor/health.ts). */
export const lastTurnEvent = (sessionId: string) => nearest(sessionId, null, 'before', inArray(chatEvents.source, [...HARNESS_SOURCES, 'user', 'permission_response', 'permission_request', 'result', 'error']));

/**
 * Move an event and everything after it to another chat, with what belongs to
 * those events. What the chat did to the files stays with it: the turns'
 * changes and restores are about its folders, whatever the conversation says.
 */
export function moveEvents(from: PlacedEvent, toId: string): void {
  const db = getDb();
  const fromId = from.sessionId;
  db.update(chatEvents).set({ sessionId: toId }).where(onwards(from)).run();
  // Each of these is a few rows of the chat, found by its own index, and asks the event by its id.
  const moved = (eventId: SQLiteColumn) => sql`exists (select 1 from ${chatEvents} where ${chatEvents.id} = ${eventId} and ${chatEvents.sessionId} = ${toId})`;
  db.update(chatRefs).set({ sessionId: toId }).where(and(eq(chatRefs.sessionId, fromId), moved(chatRefs.eventId))).run();
  db.update(messageScratchpads).set({ chatSessionId: toId }).where(and(eq(messageScratchpads.chatSessionId, fromId), moved(messageScratchpads.messageId))).run();
  db.update(mcpToolResults).set({ chatSessionId: toId }).where(and(eq(mcpToolResults.chatSessionId, fromId), moved(mcpToolResults.id))).run();
  db.update(teamChatTurns).set({ chatSessionId: toId }).where(and(eq(teamChatTurns.chatSessionId, fromId), moved(teamChatTurns.messageEventId))).run();
  const results = db.select({ raw: chatEvents.raw }).from(chatEvents).where(and(eq(chatEvents.sessionId, toId), eq(chatEvents.source, 'work_result'))).all()
    .flatMap(({ raw }) => (raw as { resultId?: string } | null)?.resultId ?? []);
  if (results.length > 0) db.update(workResults).set({ sourceChatSessionId: toId }).where(and(eq(workResults.sourceChatSessionId, fromId), inArray(workResults.id, results))).run();
  // A turn still being pictured would end at the last message that's left. It ended with what moved.
  db.update(turnChanges).set({ anchorEventId: from.id }).where(and(eq(turnChanges.sessionId, fromId), isNull(turnChanges.anchorEventId))).run();
}

/** A taken-over import's file is the conversation that moved, so its record goes along (import/external-agents.ts). */
export function moveImport(fromId: string, toId: string): void {
  getDb().update(externalSessionImports).set({ chatSessionId: toId }).where(eq(externalSessionImports.chatSessionId, fromId)).run();
}

/** Give a chat the harness conversations another has had, the open one too, and end that one there. */
export function handOverConversations(chat: ChatSessionRecord, toId: string, now: string): void {
  const db = getDb();
  let sessions = listNativeSessions(chat.id);
  // A chat from before conversations were recorded: what it has now is all it ever had.
  if (sessions.length === 0 && chat.externalSessionId) {
    sessions = [recordNativeSession({ chatSessionId: chat.id, harness: chat.harness, nativeSessionId: chat.externalSessionId, deviceId: getHome()?.hostDeviceId ?? null, placementId: null, startedAt: chat.startedAt })];
  }
  db.update(nativeSessions).set({ endedAt: now, endReason: 'replaced', updatedAt: now }).where(and(eq(nativeSessions.chatSessionId, chat.id), isNull(nativeSessions.endedAt))).run();
  if (sessions.length > 0) db.insert(nativeSessions).values(sessions.map((session) => ({ ...session, id: uuidv7(), chatSessionId: toId }))).run();
}

/** The chats of an execution that start with another's messages. */
export const forksIn = (executionId: string) => getDb().select({ id: chatSessions.id, forkedFrom: chatSessions.forkedFrom }).from(chatSessions)
  .where(and(eq(chatSessions.executionId, executionId), isNotNull(chatSessions.forkedFrom))).all();
