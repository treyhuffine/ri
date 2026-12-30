import { describe, expect, it } from 'vitest';
import type { WorkResultRecord, WorkResultAiReviewRecord, WorkResultDecisionRecord } from '@/db/types';
import { callFeedbackText, dispositionLabel, handoffOpenLinks, prNumberFromUrl, previewPageUrl, refreshResultOperationEvent, resultEventId, resultLinkUrl, resultReviewLabel, reviewReportExcerpt, sameUrl } from './presentation';

const result = { codeRevision: null } as WorkResultRecord;
const review = {
  status: 'completed', statusReason: null,
  provenance: { method: 'fresh_session', independence: 'observed' },
  scope: { requested: {}, observed: {} },
} as WorkResultAiReviewRecord;

describe('handoff evidence presentation', () => {
  it('keeps reported independence distinct from observed review', () => {
    expect(resultReviewLabel({ ...review, provenance: { method: 'reported_review', independence: 'reported' } }, result, false)).toBe('The agent reports another agent reviewed it');
    expect(resultReviewLabel(review, result, false)).toBe('Another agent reviewed it');
  });
  it('keeps the compact report excerpt readable without mixing later scope into the verdict', () => {
    expect(reviewReportExcerpt('# Review\n\n**Verdict:** No actionable defects found.\n\n## Scope\n\nInspected the saved file.')).toBe('Verdict: No actionable defects found.');
    expect(reviewReportExcerpt('# Review\n\nTarget: `exact-id`.\n\n**Result: one actionable finding.**\n\n## Scope\n\nInspected the saved file.')).toBe('Result: one actionable finding.');
  });
  it('never upgrades missing reports, uncertain working copies or historical scopes', () => {
    expect(resultReviewLabel({ ...review, status: 'failed', statusReason: 'missing_report' }, result, false)).toBe('The review ended without a report');
    expect(resultReviewLabel({ ...review, status: 'failed', statusReason: 'interrupted' }, result, false)).toBe('The review stopped when Ri restarted');
    expect(resultReviewLabel({ ...review, status: 'failed', statusReason: 'runtime_failed' }, result, false)).toBe('The review failed');
    expect(resultReviewLabel({ ...review, status: 'cancelled', statusReason: 'chat_archived' }, result, false)).toBe('The review stopped when this chat was archived');
    expect(resultReviewLabel(review, { ...result, codeRevision: { commitSha: 'abc', workingTreeState: 'dirty', capturedAt: 'now' } }, false)).toContain('exact code it saw is uncertain');
    expect(resultReviewLabel(review, result, true)).toContain('an earlier version');
    expect(resultReviewLabel({ ...review, scope: { requested: review.scope.requested } }, result, false)).toContain('what it looked at is unknown');
  });
  it('identifies an AI acceptance as agent acceptance', () => {
    expect(dispositionLabel({ disposition: 'accepted', actorSource: 'ai', actorUserId: 'local' } as WorkResultDecisionRecord)).toBe('Accepted by agent');
  });
  it('rejects executable, filesystem and malformed result link destinations', () => {
    for (const unsafe of ['javascript:alert(1)', 'data:text/html,hello', 'file:///tmp/report', '/api/action', 'bad']) expect(resultLinkUrl(unsafe)).toBeNull();
    expect(resultLinkUrl('https://example.com/report')).toBe('https://example.com/report');
  });
  it('renders only explicitly saved work as a durable handoff', () => {
    expect(resultEventId({ source: 'agent', content: 'done', raw: { resultId: 'r1' } })).toBeNull();
    expect(resultEventId({ source: 'result', content: 'done', raw: { resultId: 'r1' } })).toBeNull();
    expect(resultEventId({ source: 'work_result', content: null, raw: { resultId: 'r1' } })).toBe('r1');
  });
  it('updates a queued preparation to its durable terminal delivery without duplicating its message', () => {
    const first = { id: 'message', raw: { resultOperation: { kind: 'handoff_preparation', status: 'queued' } } };
    const cancelled = { id: 'message', raw: { resultOperation: { kind: 'handoff_preparation', status: 'cancelled', statusReason: 'feature_disabled' } } };
    expect(refreshResultOperationEvent([first], cancelled)).toEqual([cancelled]);
    expect(refreshResultOperationEvent([cancelled], cancelled)[0]).toBe(cancelled);
    const ordinary: Array<{ id: string; raw: unknown }> = [{ id: 'ordinary', raw: null }];
    expect(refreshResultOperationEvent(ordinary, { id: 'ordinary', raw: { payload: 'changed' } })).toBe(ordinary);
  });
});

describe('handoff card helpers', () => {
  it('knows a link that opens only where the app runs', async () => {
    const { isLocalAddress } = await import('./presentation');
    for (const url of ['http://localhost:3000/tasks', 'http://127.0.0.1:4224', 'http://[::1]:8080', 'http://ri.localhost', 'http://0.0.0.0:5173']) expect(isLocalAddress(url)).toBe(true);
    for (const url of ['https://repeat-sam.beamd.run', 'https://staging.example.com', 'not a url']) expect(isLocalAddress(url)).toBe(false);
  });
  it('shows pictures and PDFs as thumbnails and other files as chips', async () => {
    const { splitHandoffFiles } = await import('./presentation');
    const file = (fileName: string, mimeType: string) => ({ fileName, originalName: fileName, mimeType, size: 1, uploadedAt: 'today' });
    const { pictures, others } = splitHandoffFiles([file('a.png', 'image/png'), file('b.pdf', 'application/pdf'), file('c.txt', 'text/plain')]);
    expect(pictures.map((f) => f.fileName)).toEqual(['a.png', 'b.pdf']);
    expect(others.map((f) => f.fileName)).toEqual(['c.txt']);
  });
  it('starts a reply that names the step', async () => {
    const { stepFeedbackText } = await import('./presentation');
    expect(stepFeedbackText(1, 'Mark it done')).toBe('Step 2 didn\'t work ("Mark it done"). What I saw: ');
  });
  it('shows a local address only on the computer running it, and says so when that was the only way in', () => {
    const local = { kind: 'url' as const, label: 'Open locally', url: 'http://localhost:3000/tasks' };
    const remote = { kind: 'url' as const, label: 'Open remotely', url: 'https://tasks.beamd.run' };
    expect(handoffOpenLinks([local, remote], true)).toEqual({ open: [local, remote], localOnly: false });
    expect(handoffOpenLinks([local, remote], false)).toEqual({ open: [remote], localOnly: true });
    expect(handoffOpenLinks([local], false)).toEqual({ open: [], localOnly: true });
    expect(handoffOpenLinks([remote], false)).toEqual({ open: [remote], localOnly: false });
  });
  it('names the reviewer by the model seen running, then by what Ri started it with, and not at all when unknown', async () => {
    const { reviewerName } = await import('@/lib/work-results/review-words');
    const name = (selection: object, provenance: object) => reviewerName({ selection, provenance } as unknown as Parameters<typeof reviewerName>[0]);
    expect(name({ harness: 'codex', model: 'gpt-6', effort: 'xhigh' }, {})).toBe('Codex · gpt-6 · xhigh effort');
    expect(name({ harness: 'claude', model: 'opus', effort: 'high' }, { observedHarness: 'claude', observedModel: 'claude-opus-5-6' })).toBe('Claude Code · claude-opus-5-6 · high effort');
    expect(name({ harness: 'claude', model: null, effort: null }, {})).toBe('Claude Code');
    expect(name({ harness: null, model: null, effort: null }, {})).toBeNull();
  });
  it('matches the chat\'s PR to a link whatever its trailing slash, and reads its number', () => {
    expect(sameUrl('https://github.com/a/b/pull/81/', 'https://github.com/a/b/pull/81')).toBe(true);
    expect(sameUrl('https://github.com/a/b/pull/81', 'https://github.com/a/b/pull/8')).toBe(false);
    expect(prNumberFromUrl('https://github.com/a/b/pull/141')).toBe('141');
    expect(prNumberFromUrl('https://github.com/a/b')).toBeNull();
    expect(callFeedbackText('Kept the migration')).toBe('About "Kept the migration": ');
  });
});

it('applies a saved page to the resolved preview only on its own origin', () => {
  const base = 'https://demo.example.test';
  expect(previewPageUrl(base, '/tasks?view=day#today')).toBe(base + '/tasks?view=day#today');
  expect(previewPageUrl(base + '/manual')).toBe(base + '/manual');
  expect(previewPageUrl(null, '/tasks')).toBeNull();
  for (const path of ['//other.test', '/\\other.test', 'https://other.test', 'javascript:alert(1)']) {
    expect(previewPageUrl(base, path)).toBeNull();
  }
});
