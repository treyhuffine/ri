import * as q from '@/lib/db/queries';
import { setWorkResultCapabilities } from '@/lib/work-results/capabilities';

/** Give a chat a saved handoff and a review of it, bound to the reviewer's own session. No harness runs. */
export function putUnderReview(chat: { id: string; workspaceId: string | null }) {
  setWorkResultCapabilities({ handoffsEnabled: true, aiReviewEnabled: true });
  const person = { userId: 'local', source: 'human' as const };
  const result = q.createWorkResult(person, { requestId: `handoff:${chat.id}`, body: 'It is built.' }, { sourceChatSessionId: chat.id }).result;
  const { review } = q.createWorkResultAiReview(person, {
    requestId: `review:${chat.id}`, resultId: result.id, brief: 'Review it.',
    selection: { harness: 'claude', model: 'opus', variant: null, effort: null },
    scope: { requested: { resultId: result.id, codeRevision: null, attachments: [], capturedAt: result.createdAt } },
    provenance: { method: 'fresh_session', independence: 'unknown' },
  });
  const reviewer = q.createChatSession({ harness: 'claude', type: 'execution', surfaceKind: 'result_review', surfaceRef: review.id, workspaceId: chat.workspaceId, label: 'AI review' });
  const run = q.createRun({ harness: 'claude', triggerKind: 'manual', triggerId: null, chatSessionId: reviewer.id, workspaceId: chat.workspaceId, executionId: null, status: 'running' });
  q.linkWorkResultAiReviewRuntime(review.id, { reviewerSessionId: reviewer.id, runId: run.id });
  return { result, review, reviewer };
}
