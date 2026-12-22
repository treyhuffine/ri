import { and, desc, eq, isNull, lte } from 'drizzle-orm';
import type { AgentRequestRecord, CreatePullRequestWatchInput, PullRequestWatchRecord } from '@/db/types';
import { getDb } from '@/lib/db';
import { chatEvents, isRecallMessage, pullRequestWatches as watches } from '@/lib/db/schema';
import { agentRequestForRun, getAgentRequest, getChatEventById, getRunForSourceEvent, listAgentRequests } from '@/lib/db/queries';
import { scheduleOrigin } from '@/lib/sessions/schedule-message';
import type { PrRef } from '@/lib/executions/pr-link';
import { timestampEpoch } from '@/lib/utils/timestamps';
import { SETTLE_MS, stopped } from './decide';

type Key = Pick<PrRef, 'repo' | 'number'>;

export function getPullWatch(id: string): PullRequestWatchRecord | undefined {
  return getDb().select().from(watches).where(eq(watches.id, id)).get();
}

/** Every watch still going, a handful of rows behind a partial index. */
export function activePullWatches(): PullRequestWatchRecord[] {
  return getDb().select().from(watches).where(isNull(watches.outcome)).all();
}

/** A chat's watches still going, or with `ended` its latest ones too. */
export function chatPullWatches(sessionId: string, { ended = false } = {}): PullRequestWatchRecord[] {
  return getDb().select().from(watches)
    .where(and(eq(watches.sessionId, sessionId), ended ? undefined : isNull(watches.outcome)))
    .orderBy(desc(watches.createdAt), desc(watches.id)).limit(20).all();
}

export function latestPullWatch(sessionId: string, ref: Key): PullRequestWatchRecord | undefined {
  return getDb().select().from(watches)
    .where(and(eq(watches.sessionId, sessionId), eq(watches.repo, ref.repo.toLowerCase()), eq(watches.number, ref.number)))
    .orderBy(desc(watches.createdAt), desc(watches.id)).limit(1).get();
}

export function createPullWatch(input: CreatePullRequestWatchInput): PullRequestWatchRecord {
  return getDb().insert(watches).values({ ...input, repo: input.repo.toLowerCase() }).returning().get();
}

export function updatePullWatch(id: string, patch: Partial<Pick<PullRequestWatchRecord, 'state' | 'nextReadAt' | 'checkedAt' | 'outcome'>>): void {
  getDb().update(watches).set(patch).where(eq(watches.id, id)).run();
}

/** A person pressed Stop. Called in the transaction that ends the run. The read that tells them where it stands comes soon after. */
export function pullWatchesStoppedBy(sessionId: string): void {
  for (const watch of chatPullWatches(sessionId)) {
    const next = stopped(watch.state);
    if (next !== watch.state) updatePullWatch(watch.id, { state: next, nextReadAt: new Date(Date.now() + SETTLE_MS).toISOString() });
  }
}

export interface PersonMessage { id: string; sessionId: string; text: string; at: string }

/**
 * What the person typed, or null when the words aren't theirs. Ri also stores
 * schedules, app buttons and its own notes as a person's message, and an agent
 * can write a schedule. So anything marked as something else doesn't count,
 * known or not.
 */
function ownWords(event: Pick<typeof chatEvents.$inferSelect, 'id' | 'sessionId' | 'content' | 'raw' | 'createdAt' | 'role' | 'source' | 'senderSessionId'>): PersonMessage | null {
  if (event.role !== 'user' || event.source !== 'user' || event.senderSessionId) return null;
  const raw = (event.raw ?? {}) as Record<string, unknown>;
  let text = event.content;
  if (raw.agentCoordination) {
    // A person sharing something from another chat. Only what they added is theirs.
    const shared = raw.agentCoordination as { senderKind?: string; directions?: string };
    text = shared.senderKind === 'human' ? shared.directions ?? null : null;
  } else if (Object.keys(raw).some(key => key !== 'connectedAppContext' && key !== 'sentLater')) return null;
  if (!text?.trim() || scheduleOrigin(text) || getRunForSourceEvent(event.id)?.triggerId) return null;
  return { id: event.id, sessionId: event.sessionId, text: text.trim(), at: event.createdAt };
}

export function personMessage(eventId: string): PersonMessage | null {
  const event = getChatEventById(eventId);
  return event ? ownWords(event) : null;
}

/** When a request was made, comparable with a message's time. Requests are stamped to the second, so this is the end of it. */
const madeBy = (request: { createdAt: string }) => new Date(timestampEpoch(request.createdAt) + 999).toISOString();

/** The person's newest message in a chat, up to a moment. Read through the small index of their messages. */
function latestPersonMessage(sessionId: string, before: string | null): PersonMessage | null {
  const rows = getDb().select({
    id: chatEvents.id, sessionId: chatEvents.sessionId, content: chatEvents.content, raw: chatEvents.raw, createdAt: chatEvents.createdAt,
    role: chatEvents.role, source: chatEvents.source, senderSessionId: chatEvents.senderSessionId,
  }).from(chatEvents)
    .where(and(eq(chatEvents.sessionId, sessionId), isRecallMessage(chatEvents), isNull(chatEvents.authorMemberId), before ? lte(chatEvents.createdAt, before) : undefined))
    .orderBy(desc(chatEvents.createdAt), desc(chatEvents.id)).limit(30).all();
  for (const row of rows) {
    const message = ownWords(row);
    if (message) return message;
  }
  return null;
}

/**
 * The person's message behind the work a chat is doing: their newest one here,
 * or for work another chat handed over, the one that chat was acting on when
 * it did. `eventId` picks an earlier one, from those same chats only.
 */
export function askingMessage(sessionId: string, runId: string | null, eventId?: string): PersonMessage | null {
  const chosen = eventId ? personMessage(eventId) : null;
  if (eventId && !chosen) return null;
  let chat = sessionId;
  let before: string | null = null;
  const working = runId ? agentRequestForRun(runId) : null;
  let request: AgentRequestRecord | null = working ?? listAgentRequests(sessionId, 'incoming', 1)[0] ?? null;
  for (let depth = 0; depth < 8; depth++) {
    if (chosen) {
      if (chosen.sessionId === chat && (!before || chosen.at <= before)) return chosen;
    } else {
      const message = latestPersonMessage(chat, before);
      // On assigned work, something the person said here before it isn't about it.
      if (message && !(depth === 0 && working && message.at <= madeBy(working))) return message;
    }
    if (!request?.sourceSessionId) return null;
    chat = request.sourceSessionId;
    before = madeBy(request);
    request = request.parentRequestId ? getAgentRequest(request.parentRequestId) : null;
  }
  return null;
}
