import type { WorkResultWalkthrough } from '@/db/types';
import * as q from '@/lib/db/queries';
import { setWorkResultCapabilities } from '@/lib/work-results/capabilities';

/**
 * Give a chat a saved handoff and a review of it, bound to the reviewer's own
 * session. No harness runs. `askedBy` is the chat whose agent asked for it.
 * Left out, the person did, which is also how one Ri starts by itself looks.
 */
export function putUnderReview(chat: { id: string; workspaceId: string | null }, { askedBy, decision }: { askedBy?: string; decision?: WorkResultWalkthrough['decision'] } = {}) {
  setWorkResultCapabilities({ handoffsEnabled: true, aiReviewEnabled: true });
  const person = { userId: 'local', source: 'human' as const };
  const result = q.createWorkResult(person, { requestId: `handoff:${chat.id}`, title: 'It repeats weekly', body: 'It is built.', ...(decision ? { walkthrough: { decision } } : {}) }, { sourceChatSessionId: chat.id }).result;
  const { review } = q.createWorkResultAiReview(askedBy ? { userId: 'local', source: 'ai', sessionId: askedBy } : person, {
    requestId: `review:${chat.id}`, resultId: result.id, brief: 'Review it.',
    selection: { harness: 'claude', model: 'opus', variant: null, effort: 'high' },
    scope: { requested: { resultId: result.id, codeRevision: null, attachments: [], capturedAt: result.createdAt } },
    provenance: { method: 'fresh_session', independence: 'unknown' },
  });
  const reviewer = q.createChatSession({ harness: 'claude', type: 'execution', surfaceKind: 'result_review', surfaceRef: review.id, workspaceId: chat.workspaceId, label: 'AI review' });
  const run = q.createRun({ harness: 'claude', triggerKind: 'manual', triggerId: null, chatSessionId: reviewer.id, workspaceId: chat.workspaceId, executionId: null, status: 'running' });
  q.linkWorkResultAiReviewRuntime(review.id, { reviewerSessionId: reviewer.id, runId: run.id });
  return { result, review, reviewer };
}

/** The reviewer hands in its findings. */
export function reportFindings({ review, reviewer }: Pick<ReturnType<typeof putUnderReview>, 'review' | 'reviewer'>, body = 'Fix the date math.') {
  q.transitionWorkResultAiReview(review.id, ['queued'], 'running');
  return q.reportWorkResultAiReview({ userId: 'local', source: 'ai', sessionId: reviewer.id }, { requestId: `${review.id}:report`, reviewId: review.id, body });
}
