/** Durable delivery for result-origin work, using the existing event and run records. */
import { and, desc, eq, inArray, lt, lte, or, sql } from 'drizzle-orm';
import { getDb } from './index';
import { chatEvents, runs, workResultAiReviews, workResults } from './schema';
import { createRun, getChatEventById, getChatSession, getChatSessionWithExecution, getRun, insertChatEvent, bumpSessionOutcome, getHome, acceptTeamChatSend, markSessionUnread } from './queries';
import { createAgentDelivery, getAgentRequest, isOpenAgentRequest } from './coordination-queries';
import { ActionError } from '@/lib/actions/types';
import type { Attachment, WorkResultActor, WorkResultAiReviewRecord, RunRecord } from '@/db/types';
import { publishChatEvent, publishReviewChanged } from '@/lib/realtime/bus';
import { dehydrateAttachments, hydrateRow } from './hydrate';
import { stableCoordinationId } from '@/lib/coordination/ids';
import { reviewerName, reviewReturned } from '@/lib/work-results/review-words';

export interface WorkResultOperationMetadata {
  kind: 'handoff_preparation' | 'result_feedback' | 'result_ai_review';
  requestId: string;
  requestHash: string;
  actorUserId: string;
  actorSessionId: string | null;
  actorMemberId?: string | null;
  requestingApiKeyId?: string | null;
  messageId: string;
  resultId?: string | null;
  sourceEventId?: string | null;
  reviewId?: string | null;
  rerun?: boolean;
}

export function workResultOperationMetadata(value: unknown): WorkResultOperationMetadata | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const candidate = record.resultOperation;
  if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) return null;
  const op = candidate as WorkResultOperationMetadata;
  return ['handoff_preparation', 'result_feedback', 'result_ai_review'].includes(op.kind)
    && typeof op.requestId === 'string' && typeof op.requestHash === 'string'
    && typeof op.actorUserId === 'string' && typeof op.messageId === 'string'
    ? op : null;
}

export function withWorkResultRuntimeTransaction<T>(operation: () => T): T {
  return getDb().transaction(operation, { behavior: 'immediate' });
}

export function ensureWorkResultOperationMessage(actor: WorkResultActor, input: {
  id: string;
  runId: string;
  sessionId: string;
  content: string;
  attachments?: Attachment[];
  metadata: WorkResultOperationMetadata;
}): { event: NonNullable<ReturnType<typeof getChatEventById>>; run: RunRecord; idempotentReplay: boolean } {
  return withWorkResultRuntimeTransaction(() => {
    const session = getChatSessionWithExecution(input.sessionId);
    if (!session || session.userId !== actor.userId) throw new ActionError('not_found', 'The authoring session is unavailable.');
    const existing = getChatEventById(input.id);
    if (existing) {
      const metadata = workResultOperationMetadata(existing.raw);
      if (existing.sessionId !== input.sessionId || existing.content !== input.content
        || metadata?.requestHash !== input.metadata.requestHash) {
        throw new ActionError('conflict', 'This request key was already used for different result work.');
      }
      const run = getRun(input.runId);
      if (!run) throw new ActionError('conflict', 'The saved delivery runtime is no longer available. Start a deliberate new request.');
      return { event: existing, run, idempotentReplay: true };
    }
    const metadata = { ...input.metadata, ...(actor.memberId ? { actorMemberId: actor.memberId, requestingApiKeyId: actor.apiKeyId } : {}) };
    const event = insertChatEvent({
      id: input.id, sessionId: input.sessionId, role: 'user', source: 'user',
      authorMemberId: actor.memberId ?? null,
      senderSessionId: actor.source === 'ai' ? actor.sessionId : null,
      content: input.content, attachments: input.attachments ?? [],
      raw: { resultOperation: metadata }, createdAt: new Date().toISOString(),
    });
    if (!event) throw new ActionError('conflict', 'The result message could not be saved.');
    const run = createRun({
      id: input.runId, harness: session.harness, triggerKind: 'manual',
      triggerId: null, chatSessionId: session.id, workspaceId: session.workspaceId,
      executionId: session.executionId, status: 'queued', requestedByMemberId: actor.memberId ?? null,
      sourceEventId: event.id,
      triggerPayload: { resultOperation: metadata, content: input.content,
        attachments: dehydrateAttachments(input.attachments ?? []) ?? [] },
    });
    if (getHome()?.kind === 'team') {
      if (!actor.memberId || !actor.apiKeyId || !session.workspaceId) throw new ActionError('unsupported', 'Result work needs its member and team agent.');
      acceptTeamChatSend({ chatId: session.id, memberId: actor.memberId, requestingApiKeyId: actor.apiKeyId, clientSendId: input.id, messageId: event.id, text: input.content, attachments: input.attachments, existingResultMessage: true });
    }
    return { event, run, idempotentReplay: false };
  });
}

/** Conditional transitions prevent cancellation, callbacks and retries from resurrecting work. */
export function transitionWorkResultOperationRun(
  id: string, expected: RunRecord['status'][], status: RunRecord['status'],
  patch: { statusReason?: string | null; errorCode?: string | null; errorMessage?: string | null } = {},
): RunRecord | undefined {
  const now = new Date().toISOString();
  return getDb().update(runs).set({
    status, ...patch,
    ...(status === 'running' ? { startedAt: now } : {}),
    ...(['completed', 'failed', 'cancelled', 'skipped'].includes(status) ? { completedAt: now } : {}),
  }).where(and(eq(runs.id, id), inArray(runs.status, expected))).returning().get();
}

export function listWorkResultOperationRuns(statuses: RunRecord['status'][] = ['queued', 'running']): RunRecord[] {
  return getDb().select().from(runs).where(and(
    inArray(runs.status, statuses), sql`json_extract(${runs.triggerPayload}, '$.resultOperation.kind') IS NOT NULL`,
  )).all();
}

/** User-requested retry preserves the existing message and requires proof of no admission. */
export function requeueUnadmittedWorkResultFeedbackRun(id: string): RunRecord | undefined {
  return getDb().update(runs).set({ status: 'queued', statusReason: null,
    completedAt: null, errorCode: null, errorMessage: null }).where(and(
    eq(runs.id, id), eq(runs.status, 'failed'), sql`${runs.startedAt} IS NULL`,
    sql`json_extract(${runs.triggerPayload}, '$.resultOperation.kind') = 'result_feedback'`,
  )).returning().get();
}

export function workResultOperationForMessage(messageId: string): RunRecord | undefined {
  return getDb().select().from(runs).where(eq(runs.resultOperationMessageId, messageId)).limit(1).get();
}

export function workResultOperationForSession(sessionId: string, kind: WorkResultOperationMetadata['kind']): RunRecord | undefined {
  return getDb().select().from(runs).where(and(
    eq(runs.chatSessionId, sessionId), inArray(runs.status, ['queued', 'running']),
    sql`json_extract(${runs.triggerPayload}, '$.resultOperation.kind') = ${kind}`,
  )).get();
}

/** Original human request only, never the implementation transcript. */
export function getWorkResultAuthorBrief(sessionId: string, sourceEventId?: string | null, capturedAt?: string): string | null {
  return getWorkResultAuthorBriefEvent(sessionId, sourceEventId, capturedAt)?.content ?? null;
}

export function getWorkResultAuthorBriefEvent(sessionId: string, sourceEventId?: string | null, capturedAt?: string) {
  const source = sourceEventId ? getChatEventById(sourceEventId) : null;
  const cutoff = source?.sessionId === sessionId ? source.createdAt : capturedAt;
  const instant = (value: string) => Date.parse(value.includes('T') ? value : `${value.replace(' ', 'T')}Z`);
  const cutoffMs = cutoff ? instant(cutoff) : Infinity;
  if (Number.isNaN(cutoffMs)) return null;
  const candidates: Array<{ id: string; createdAt: string }> = [];

  // Timestamp formats are individually chronological. Read each through the
  // session/created_at index, then compare their instants in JS. Ordering by
  // julianday or filtering raw JSON in SQL ranks/parses a whole long session.
  for (const separator of [' ', 'T']) {
    const ceiling = Number.isFinite(cutoffMs)
      ? new Date(cutoffMs).toISOString().slice(0, 19).replace('T', separator) + (separator === 'T' ? 'Z' : '.999')
      : null;
    let cursor: { id: string; createdAt: string } | undefined;
    while (true) {
      const page = getDb().select({ id: chatEvents.id, createdAt: chatEvents.createdAt, raw: chatEvents.raw })
        .from(chatEvents).where(and(
          eq(chatEvents.sessionId, sessionId), eq(chatEvents.role, 'user'), eq(chatEvents.source, 'user'),
          sql`substr(${chatEvents.createdAt}, 11, 1) = ${separator}`,
          ceiling ? lte(chatEvents.createdAt, ceiling) : undefined,
          cursor ? or(lt(chatEvents.createdAt, cursor.createdAt),
            and(eq(chatEvents.createdAt, cursor.createdAt), lt(chatEvents.id, cursor.id))) : undefined,
        )).orderBy(desc(chatEvents.createdAt), desc(chatEvents.id)).limit(64).all();
      const original = page.filter((row) => instant(row.createdAt) <= cutoffMs && !workResultOperationMetadata(row.raw))
        .sort((a, b) => instant(b.createdAt) - instant(a.createdAt) || b.id.localeCompare(a.id))[0];
      if (original) {
        candidates.push(original);
        break;
      }
      if (page.length < 64) break;
      cursor = page[page.length - 1];
    }
  }
  const row = candidates.sort((a, b) => instant(b.createdAt) - instant(a.createdAt) || b.id.localeCompare(a.id))[0];
  return row ? getChatEventById(row.id) : null;
}

/** Delivery state stays on the run, and is projected onto the existing message for inspection. */
export function publishWorkResultOperationState(runId: string): void {
  const run = getRun(runId);
  const metadata = workResultOperationMetadata(run?.triggerPayload);
  if (!run || !metadata) return;
  const event = getChatEventById(metadata.messageId);
  if (!event) return;
  const raw = { resultOperation: { ...metadata, runId, status: run.status, statusReason: run.statusReason } };
  getDb().update(chatEvents).set({ raw }).where(eq(chatEvents.id, event.id)).run();
  if (run.status === 'failed') bumpSessionOutcome(event.sessionId);
  publishChatEvent({ ...event, raw });
}

/**
 * Chats whose finished work another agent is reviewing now, each with the
 * reviewer's own chat. The reviewer never shows as a chat, so its state shows
 * on the chat that did the work: working while it reads, waiting on you when
 * it asks something (operations/sessions/rail.ts). `asksDecision` when the
 * handoff itself puts a choice to the person.
 */
export function listChatsUnderReview(userId = 'local'): Array<{ reviewId: string; chatId: string; reviewerSessionId: string | null; asksDecision: boolean }> {
  return getDb().select({ reviewId: workResultAiReviews.id, chatId: workResults.sourceChatSessionId, reviewerSessionId: workResultAiReviews.reviewerSessionId, walkthrough: workResults.walkthrough })
    .from(workResultAiReviews).innerJoin(workResults, eq(workResults.id, workResultAiReviews.resultId))
    .where(and(eq(workResultAiReviews.userId, userId), inArray(workResultAiReviews.status, ['queued', 'running'])))
    .all().flatMap(({ chatId, walkthrough, ...review }) => (chatId ? [{ ...review, chatId, asksDecision: !!walkthrough?.decision }] : []));
}

/** The chat whose work a reviewer reads, which is where its questions show. Null for any other chat. */
export function chatUnderReviewBy(reviewerSessionId: string): string | null {
  return getDb().select({ chatId: workResults.sourceChatSessionId })
    .from(workResultAiReviews).innerJoin(workResults, eq(workResults.id, workResultAiReviews.resultId))
    .where(eq(workResultAiReviews.reviewerSessionId, reviewerSessionId)).limit(1).get()?.chatId ?? null;
}

/**
 * A review of a chat's work started or ended, so screens showing the chat read
 * it again. A chat that asked for the review gets the outcome as a message, and
 * what its agent makes of it is the news. Otherwise the findings, or that there
 * are none, are news in the chat that did the work, like any reply. A cancelled
 * review isn't, and neither is one of a handoff the chat has since replaced.
 */
export function noteReviewOnChat(review: WorkResultAiReviewRecord): void {
  const handoff = getDb().select({ chatId: workResults.sourceChatSessionId, title: workResults.title }).from(workResults)
    .where(eq(workResults.id, review.resultId)).get();
  if (!handoff) return;
  const replaced = !!getDb().select({ id: workResults.id }).from(workResults).where(eq(workResults.supersedesId, review.resultId)).get();
  const told = returnReview(review, { title: handoff.title, replaced });
  if (!handoff.chatId) return;
  if ((review.status === 'completed' || review.status === 'failed') && !replaced) {
    bumpSessionOutcome(handoff.chatId);
    // A chat whose answer went back to the one that started it stays quiet
    // about its own replies, and nobody else hears about this. A schedule's
    // chat stays quiet either way, so its runs never pile up.
    if (!told && !getChatSession(handoff.chatId)?.createdByRunId) markSessionUnread(handoff.chatId);
  }
  publishReviewChanged(handoff.chatId);
}

/**
 * Bring a review that ended back to the chats that asked for it, as a message
 * their agent acts on. It's saved with the outcome and sent like any message
 * between chats (coordination/service.ts), so a busy chat, a Hold or a restart
 * only delays it. A review the person or a setting started has no chat to go
 * back to, and team Homes don't send these. False when no chat gets it.
 *
 * Cancelling is the person's word that they don't want it, so that starts
 * nobody, and neither does one that never ran because its handoff was replaced.
 * An assignment waiting for it still has to hear, or it would wait forever.
 */
function returnReview(review: WorkResultAiReviewRecord, handoff: { title: string | null; replaced: boolean }): boolean {
  // One that never got a reviewer already failed in the turn that asked.
  if (review.status === 'queued' || review.status === 'running' || !review.runId || getHome()?.kind === 'team') return false;
  const quiet = review.status === 'cancelled' || (review.status === 'failed' && handoff.replaced);
  const saved = review.reportResultId ? getDb().select().from(workResults).where(eq(workResults.id, review.reportResultId)).get() : undefined;
  const report = saved ? hydrateRow(saved) : null;
  const error = getRun(review.runId)?.errorMessage ?? null;
  let told = false;
  // Whoever asked for the same review while it ran is waiting for it as well.
  const all = getDb().select().from(workResultAiReviews).where(eq(workResultAiReviews.resultId, review.resultId)).all();
  const asked = all.filter((row) => row.id === review.id || row.provenance.reusedReviewId === review.id);
  for (const { actorSessionId: chatId, provenance } of asked) {
    const chat = chatId ? getChatSession(chatId) : null;
    if (!chat || chat.status !== 'active') continue;
    const assignment = provenance.assignmentId ? getAgentRequest(provenance.assignmentId) : null;
    const requestId = assignment && isOpenAgentRequest(assignment) ? assignment.id : null;
    if (quiet && !requestId) continue;
    const failedBefore = all.some((row) => row.id !== review.id && row.status === 'failed' && row.actorSessionId === chat.id);
    const id = stableCoordinationId('review', review.id, chat.id);
    createAgentDelivery({
      id, requestId, kind: 'message', senderKind: 'system', targetAddress: `session:${chat.id}`, targetSessionId: chat.id,
      eventId: stableCoordinationId('event', id), status: 'queued', nextAttemptAt: new Date().toISOString(),
      payload: {
        version: 1, ...reviewReturned(review, handoff, { report: report?.body ?? null, error, failedBefore }), attachments: report?.attachments ?? [],
        ...(requestId ? { relatedRequestId: requestId } : {}),
        review: { reviewId: review.id, by: reviewerName(review), outcome: review.status },
      },
    });
    told = true;
  }
  return told;
}

/** Provider-origin init/result telemetry only. Never use the requested session tuple as an observation. */
export function getWorkResultObservedReviewerModel(sessionId: string): string | null {
  const row = getDb().select({ raw: chatEvents.raw }).from(chatEvents).where(and(
    eq(chatEvents.sessionId, sessionId), inArray(chatEvents.source, ['system', 'result']),
    sql`json_type(${chatEvents.raw}, '$.model') = 'text'`,
  )).orderBy(sql`${chatEvents.createdAt} DESC`, sql`${chatEvents.id} DESC`).limit(1).get();
  const raw = row?.raw as Record<string, unknown> | undefined;
  return typeof raw?.model === 'string' && raw.model.trim() ? raw.model : null;
}
