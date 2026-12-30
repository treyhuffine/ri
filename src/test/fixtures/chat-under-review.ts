import type { WorkResultWalkthrough } from '@/db/types';
import * as q from '@/lib/db/queries';
import { setWorkResultCapabilities } from '@/lib/work-results/capabilities';

const person = { userId: 'local', source: 'human' as const };

/** Ask for a review of a saved handoff. `askedBy` is the chat whose agent asks. Left out, the person does. */
export function askForReview(result: { id: string; createdAt: string }, { askedBy, requestId }: { askedBy?: string; requestId: string }) {
  return q.createWorkResultAiReview(askedBy ? { userId: 'local', source: 'ai', sessionId: askedBy } : person, {
    requestId, resultId: result.id, brief: 'Review it.',
    selection: { harness: 'claude', model: 'opus', variant: null, effort: 'high' },
    scope: { requested: { resultId: result.id, codeRevision: null, attachments: [], capturedAt: result.createdAt } },
    provenance: { method: 'fresh_session', independence: 'unknown' },
  });
}

/**
 * Give a chat a saved handoff and a review of it, bound to the reviewer's own
 * session. No harness runs. `askedBy` is the chat whose agent asked for it.
 * Left out, the person did, which is also how one Ri starts by itself looks.
 * `attempt` asks again for the same handoff, once the review before has ended.
 */
export function putUnderReview(chat: { id: string; workspaceId: string | null }, { askedBy, decision, attempt = 1 }: { askedBy?: string; decision?: WorkResultWalkthrough['decision']; attempt?: number } = {}) {
  setWorkResultCapabilities({ handoffsEnabled: true, aiReviewEnabled: true });
  const result = q.createWorkResult(person, { requestId: `handoff:${chat.id}`, title: 'It repeats weekly', body: 'It is built.', ...(decision ? { walkthrough: { decision } } : {}) }, { sourceChatSessionId: chat.id }).result;
  const { review } = askForReview(result, { askedBy, requestId: `review:${chat.id}:${attempt}` });
  const reviewer = q.createChatSession({ harness: 'claude', type: 'execution', surfaceKind: 'result_review', surfaceRef: review.id, workspaceId: chat.workspaceId, label: 'AI review' });
  const run = q.createRun({ harness: 'claude', triggerKind: 'manual', triggerId: null, chatSessionId: reviewer.id, workspaceId: chat.workspaceId, executionId: null, status: 'running' });
  q.linkWorkResultAiReviewRuntime(review.id, { reviewerSessionId: reviewer.id, runId: run.id });
  return { result, review, reviewer, run };
}

/** The reviewer hands in its findings. */
export function reportFindings({ review, reviewer }: Pick<ReturnType<typeof putUnderReview>, 'review' | 'reviewer'>, body = 'Fix the date math.') {
  q.transitionWorkResultAiReview(review.id, ['queued'], 'running');
  return q.reportWorkResultAiReview({ userId: 'local', source: 'ai', sessionId: reviewer.id }, { requestId: `${review.id}:report`, reviewId: review.id, body });
}
