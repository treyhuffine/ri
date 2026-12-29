import { and, asc, desc, eq, gt, gte, inArray, isNotNull, isNull, lt, lte, or, type SQL } from 'drizzle-orm';
import { getDb } from '@/lib/db';
import { chatEvents } from '@/lib/db/schema';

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
