/**
 * What Ri says about a review: who did it, why it has no findings, and the
 * message that brings it back to the chat that asked (docs/handoffs.md).
 * Client-safe: the handoff card and the chat use the same words.
 */
import type { WorkResultAiReviewRecord } from '@/db/types';
import { findProvider } from '@/lib/harness/options';

/** Why a review failed, where a person can tell what to do about it. */
const FAILED_REVIEW: Record<string, string> = {
  missing_report: 'The review ended without a report',
  interrupted: 'The review stopped when Ri restarted',
  budget_exceeded: "The review didn't start because the budget is used up",
  target_changed: "The review didn't run because the code changed after this handoff",
};

export function failedReviewLabel(reason: string | null): string {
  return FAILED_REVIEW[reason ?? ''] ?? 'The review failed';
}

/**
 * Who reviewed it: the harness, model and effort Ri started the reviewer
 * with, so a person can judge the review. A harness that says which model
 * really ran wins over that. None says which effort it applied. Null when the
 * harness isn't known, as for reviews an agent only reports.
 */
export function reviewerName(review: Pick<WorkResultAiReviewRecord, 'selection' | 'provenance'>): string | null {
  const harness = findProvider(review.provenance.observedHarness ?? review.selection?.harness)?.name;
  if (!harness) return null;
  const effort = review.provenance.observedEffort ?? review.selection?.effort;
  return [harness, review.provenance.observedModel ?? review.selection?.model, effort && `${effort} effort`].filter(Boolean).join(' · ');
}

/** How a review that came back to a chat ended, on the row that brought it. */
export interface ReturnedReview {
  reviewId: string;
  /** Who reviewed it (`reviewerName`). */
  by: string | null;
  outcome: 'completed' | 'failed' | 'cancelled';
}

/**
 * What the person reads where the review lands, and what the agent is sent
 * with it. A review that failed is worth one more try (a restart is the usual
 * cause). `failedBefore` ends it there, so a reviewer that can't work doesn't
 * keep being paid for.
 */
export function reviewReturned(review: WorkResultAiReviewRecord, handoff: { title: string | null; replaced: boolean }, { report, error, failedBefore }: { report: string | null; error: string | null; failedBefore: boolean }): { content: string; prompt: string } {
  const about = `[Ri sent this, not the person. It's about the independent review you asked for of your handoff${handoff.title ? ` "${handoff.title}"` : ''}, result ${review.resultId}.]`;
  if (report === null) {
    const content = review.status === 'cancelled' ? 'The review was cancelled' : failedReviewLabel(review.statusReason);
    return { content, prompt: [about, `${content}. There are no findings.${error ? ` The error was: ${error}` : ''}`, review.status === 'cancelled'
      ? 'Carry on without it, and say that nobody reviewed the work.'
      : failedBefore ? "It failed the last time too. Don't ask for it again unless the person says to. Tell them it didn't happen and why."
      : 'If the person still needs the review and nothing stands in its way now, ask for it once more with request_result_review, rerun true and a new request_id. Otherwise tell them it didn\'t happen and why.'].join('\n\n') };
  }
  const by = reviewerName(review);
  return { content: report, prompt: [
    about,
    `It's done${by ? `, by ${by}` : ''}.${handoff.replaced ? ' You have handed the work off again since, so read the findings against the work as it is now.' : ''} What it found:`,
    report,
    'Check each finding against the work before you rely on it. The reviewer can be wrong, and a real problem can still not be worth fixing. Do what the person asked for when they asked for the review. If that was only a review, leave the work as it is. Either way, tell them in plain words what it found that matters, which findings you agree with, and what you did or would do about each.',
  ].join('\n\n') };
}
