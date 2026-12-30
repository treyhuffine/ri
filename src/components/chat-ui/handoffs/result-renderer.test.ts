import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { WorkResultDetail } from '@/db/types';
import type { HandoffPlacement } from '@/components/chat-ui/activity/transcript-grouping';

const state = vi.hoisted(() => ({ team: false, detail: null as WorkResultDetail | null, pr: null as Record<string, unknown> | null }));
const mutation = { isPending: false, error: null, data: undefined, mutate: vi.fn(), mutateAsync: vi.fn() };

vi.mock('@/components/team/use-team', () => ({ useTeamMembers: () => ({ byId: new Map() }) }));
vi.mock('@/components/home/home-context', async original => ({ ...await original<object>(), useOptionalHomeContext: () => (state.team ? { home: { kind: 'team' } } : null) }));
vi.mock('@/hooks/use-results', () => ({
  useResult: () => ({ data: state.detail, isLoading: false, error: null }),
  useRetryResultFeedback: () => mutation,
  useCancelResultReview: () => mutation,
}));
vi.mock('@/hooks/use-execution', () => ({ useSendMessage: () => mutation }));
vi.mock('@/hooks/use-execution-actions', () => ({ useSessionPr: (id: string | null) => ({ data: id && state.pr ? { pr: state.pr } : undefined }) }));
vi.mock('@/hooks/use-session-stream', () => ({ useSessionStream: () => undefined }));
vi.mock('@/lib/api/fs', () => ({ clientIsHost: () => false }));
vi.mock('@/components/chat-ui/artifacts/message-file-chip', () => ({ MessageFileChip: ({ attachment }: { attachment: { originalName: string } }) => createElement('span', null, attachment.originalName) }));
vi.mock('@/components/chat-ui/artifacts/message-file-strip', () => ({ MessageFileStrip: ({ files }: { files: { originalName: string }[] }) => createElement('div', null, files.map((file) => `Thumbnail ${file.originalName}`).join(' ')) }));
vi.mock('./result-body', () => ({ ResultBody: ({ result }: { result: { body: string } }) => createElement('p', null, result.body) }));
vi.mock('./result-artifacts', () => ({ ResultArtifacts: () => null, ResultPreview: ({ label }: { label: string }) => createElement('span', null, `Preview ${label}`) }));
vi.mock('./result-github-checks', () => ({ ResultGithubChecks: () => createElement('p', null, 'Commit-bound live GitHub checks') }));
vi.mock('./result-ai-review', () => ({ ResultAiReview: () => createElement('p', null, 'Recorded AI review'), ReviewerAttention: () => null }));

import { ResultRenderer } from './result-renderer';

// A final message that says at least as much as the card's summary.
const IN_CHAT: HandoffPlacement = { replaced: false, actionable: true, summarized: true, answerLength: 1000 };

function render(props: { exact?: boolean; placement?: HandoffPlacement } = {}) {
  return renderToStaticMarkup(createElement(ResultRenderer, { resultId: 'saved', sessionId: 'chat', ...props }));
}

beforeEach(() => {
  vi.clearAllMocks();
  state.team = false;
  state.pr = null;
  state.detail = {
    result: {
      id: 'saved', title: 'Tasks repeat weekly', body: 'Set Repeat to Weekly and the next date shows.', createdAt: '2026-11-30T12:00:00.000Z', actorSource: 'ai', actorUserId: 'local', sourceChatSessionId: 'chat', supersedesId: null, codeRevision: null,
      attention: null, attachments: [{ fileName: 'shot.png', originalName: 'Repeat menu.png', mimeType: 'image/png', size: 42, uploadedAt: 'today' }, { fileName: 'log.txt', originalName: 'Test log.txt', mimeType: 'text/plain', size: 42, uploadedAt: 'today' }],
      links: [{ kind: 'url', label: 'PR #81', url: 'https://github.com/example/ri/pull/81' }],
      walkthrough: {
        tryIt: [{ kind: 'url', label: 'Open locally', url: 'http://localhost:3000/tasks' }, { kind: 'url', label: 'Open on any device', url: 'https://repeat.beamd.run' }],
        calls: [{ call: 'Repeats count from the due date, not the day you finish', why: 'Finishing late keeps the schedule.' }],
        steps: [{ step: 'Set Repeat to Weekly', expect: 'Next: Mon Dec 7 appears' }],
        checked: ['Clicked through at phone width'], notChecked: ['The Windows app'],
        nextStep: { label: 'Merge PR #81', message: 'Looks good. Merge PR #81.' },
        details: 'Branch repeat-weekly at 9ee2b3e',
      },
    },
    taskIds: [], reviews: [], aiReviews: [], supersedes: null, successor: null, successorId: null, reviewTargetId: null,
  } as unknown as WorkResultDetail;
});

describe('a handoff in the chat', () => {
  it('groups links and agent checks above the pictures, choices, personal checks and next step', () => {
    const html = render({ placement: IN_CHAT });
    // The final message above is the summary, so the card has no headline and no body of its own.
    expect(html).not.toContain('Tasks repeat weekly');
    expect(html).not.toContain('Set Repeat to Weekly and the next date shows.');
    // Away from the computer running it, the link that opens anywhere is the one to show.
    expect(html).not.toContain('href="http://localhost:3000/tasks"');
    expect(html).toContain('href="https://repeat.beamd.run/"');
    expect(html).toContain('Open on any device');
    expect(html).toContain('PR #81');
    expect(html).toContain('Thumbnail Repeat menu.png');
    expect(html).not.toContain('Thumbnail Test log.txt');
    expect(html).toContain('Test log.txt');
    expect(html).toContain('What the agent chose');
    expect(html).toContain('Repeats count from the due date, not the day you finish');
    expect(html).toContain('Change this');
    expect(html).toContain('For you to check');
    expect(html).toContain('Next: Mon Dec 7 appears');
    expect(html).toContain('Didn&#x27;t work');
    expect(html).toContain('Agent checks (1)');
    expect(html).toContain('1 check');
    // What the agent did and couldn't stays behind the checks button, never as empty circles in the card.
    expect(html).not.toContain('Clicked through at phone width');
    expect(html).not.toContain('The Windows app');
    expect(html).not.toContain('Not checked');
    expect(html).toContain('Merge PR #81');
    for (const gone of ['>Accept<', 'Request changes', 'Dismiss', 'Update handoff', 'Handoff actions', 'Saved by', 'How to check']) expect(html).not.toContain(gone);
    expect(html.indexOf('PR #81')).toBeLessThan(html.indexOf('Agent checks (1)'));
    expect(html.indexOf('Agent checks (1)')).toBeLessThan(html.indexOf('Thumbnail Repeat menu.png'));
    expect(html.indexOf('Thumbnail Repeat menu.png')).toBeLessThan(html.indexOf('What the agent chose'));
    expect(html.indexOf('What the agent chose')).toBeLessThan(html.indexOf('For you to check'));
    expect(html.indexOf('For you to check')).toBeLessThan(html.indexOf('Merge PR #81'));
    expect(mutation.mutate).not.toHaveBeenCalled();
  });

  it('shows the headline and body when no final message says it', () => {
    const html = render({ placement: { ...IN_CHAT, summarized: false } });
    expect(html).toContain('Tasks repeat weekly');
    expect(html.indexOf('Set Repeat to Weekly and the next date shows.')).toBeLessThan(html.indexOf('For you to check'));
  });

  it('keeps the summary on the card when the final message only points at the handoff', () => {
    const html = render({ placement: { ...IN_CHAT, answerLength: 'Details are in the handoff.'.length } });
    expect(html).toContain('Tasks repeat weekly');
    expect(html.indexOf('Set Repeat to Weekly and the next date shows.')).toBeLessThan(html.indexOf('Agent checks (1)'));
  });

  it('offers a local link away from the computer running it, and in a team says where it opens', () => {
    state.detail!.result.walkthrough!.tryIt = [{ kind: 'url', label: 'Open locally', url: 'http://localhost:3000/tasks' }];
    expect(render({ placement: IN_CHAT })).toContain('href="http://localhost:3000/tasks"');
    state.team = true;
    const html = render({ placement: IN_CHAT });
    expect(html).toContain('Opens on the computer running it');
    expect(html).not.toContain('href="http://localhost:3000/tasks"');
  });

  it('drops the replies and the next step once the person has moved on', () => {
    const html = render({ placement: { ...IN_CHAT, actionable: false } });
    expect(html).toContain('For you to check');
    expect(html).toContain('What the agent chose');
    expect(html).not.toContain('Merge PR #81');
    expect(html).not.toContain('Didn&#x27;t work');
    expect(html).not.toContain('Change this');
  });

  it('asks a decision with its options as buttons, the recommended one marked, in place of the next step', () => {
    state.detail!.result.walkthrough!.decision = {
      question: 'Merge now, or run it live first?',
      options: [
        { label: 'Merge now', detail: 'Tests cover every fix.', message: 'Merge now.', recommended: true },
        { label: 'Run it live first', detail: 'About 15 minutes.', message: 'Run it live first.' },
      ],
    };
    const html = render({ placement: IN_CHAT });
    expect(html).toContain('Your decision</h3>');
    expect(html).toContain('Merge now, or run it live first?');
    expect(html).toContain('Tests cover every fix.');
    expect(html).toContain('Recommended');
    expect(html).toContain('Run it live first');
    expect(html).toContain('Choose an option to send your reply, or type below.');
    expect(html).not.toContain('Merge PR #81');
    const moved = render({ placement: { ...IN_CHAT, actionable: false } });
    expect(moved).toContain('Merge now, or run it live first?');
    expect(moved).not.toContain('Choose an option to send your reply, or type below.');
    expect(moved).toMatch(/<button[^>]*disabled[^>]*data-handoff="option"|<button[^>]*data-handoff="option"[^>]*disabled/);
  });

  it('says what another agent found and who it was, without offering a review or leaving the chat', () => {
    state.detail!.aiReviews = [{ id: 'review', status: 'completed', createdAt: '2026-11-30T12:01:00.000Z', reviewerSessionId: 'reviewer', report: { id: 'report', body: 'Verdict: one bug in the date math.', attachments: [], links: [] }, scope: { observed: {} }, selection: { harness: 'claude', model: 'opus', effort: 'high' }, provenance: { independence: 'observed' } }] as unknown as WorkResultDetail['aiReviews'];
    const html = render({ placement: IN_CHAT });
    expect(html).toContain('Another agent reviewed it: Verdict: one bug in the date math.');
    expect(html).toContain('Claude Code · opus · high effort');
    expect(html).toContain('Read findings');
    expect(html).toContain('Ask to address it');
    expect(html).not.toContain('/results/report');
    state.detail!.aiReviews = [];
    for (const card of [render({ placement: IN_CHAT }), render({ exact: true })]) expect(card).not.toMatch(/another agent/i);
  });

  const reviewed = (over: object = {}) => ({ id: 'review', status: 'completed', createdAt: '2026-11-30T12:01:00.000Z', actorSessionId: null, reviewerSessionId: 'reviewer', report: { id: 'report', body: 'Verdict: one bug in the date math.', attachments: [], links: [] }, scope: { observed: {} }, selection: { harness: 'claude', model: 'opus', effort: 'high' }, provenance: { independence: 'observed' }, ...over });
  const withReviews = (...reviews: object[]) => { state.detail!.aiReviews = reviews as unknown as WorkResultDetail['aiReviews']; };

  it('offers to send the findings on while they haven\'t reached the agent, whatever the person wrote since', () => {
    withReviews(reviewed());
    const moved = render({ placement: { ...IN_CHAT, actionable: false } });
    expect(moved).toContain('Ask to address it');
    // What the handoff itself asked is behind them.
    expect(moved).not.toContain('Merge PR #81');
    // Another chat asked, and it was told. The one that did the work wasn't.
    withReviews(reviewed({ actorSessionId: 'coordinator' }));
    expect(render({ placement: IN_CHAT })).toContain('Ask to address it');
    // This chat's own agent asked, and has them.
    withReviews(reviewed({ actorSessionId: 'chat' }));
    const told = render({ placement: IN_CHAT });
    expect(told).toContain('Read findings');
    expect(told).not.toContain('Ask to address it');
  });

  it('shows the review it reused, not that it reused one', () => {
    const reused = (id: string) => reviewed({ id: 'asked-again', status: 'cancelled', statusReason: 'reused_existing_review', createdAt: '2026-11-30T12:09:00.000Z', report: null, provenance: { independence: 'unknown', reusedReviewId: id } });
    withReviews(reviewed(), reviewed({ id: 'later', createdAt: '2026-11-30T12:05:00.000Z', report: { id: 'report-2', body: 'Verdict: nothing to fix.', attachments: [], links: [] } }), reused('review'));
    const findings = render({ placement: IN_CHAT });
    expect(findings).toContain('one bug in the date math');
    expect(findings).not.toContain('An earlier review was reused');
    withReviews(reviewed({ status: 'running', report: null }), reused('review'));
    const running = render({ placement: IN_CHAT });
    expect(running).toContain('Another agent is reviewing it');
    expect(running).toContain('Cancel');
  });

  it('shows the chat\'s PR with its live checks, adding it when the agent didn\'t link it, only for the commit it saved', () => {
    Object.assign(state.detail!.result, { codeRevision: { commitSha: 'ABC123', workingTreeState: 'clean', capturedAt: 'today' } });
    state.pr = { url: 'https://github.com/example/ri/pull/81', headSha: 'abc123', checks: { state: 'passing', passed: 4, failed: 0, pending: 0 } };
    expect(render({ placement: IN_CHAT })).toContain('checks passed');
    state.detail!.result.links = [];
    const added = render({ placement: IN_CHAT });
    expect(added).toContain('href="https://github.com/example/ri/pull/81"');
    expect(added).toContain('checks passed');
    // A newer push to the PR isn't what this handoff saved, so its checks don't speak for it.
    state.pr = { ...state.pr, headSha: 'def456' };
    const moved = render({ placement: IN_CHAT });
    expect(moved).not.toContain('href="https://github.com/example/ri/pull/81"');
    expect(moved).not.toContain('checks passed');
  });

  it('folds to one line when a newer handoff replaces it, by the event or by the saved successor', () => {
    for (const html of [render({ placement: { ...IN_CHAT, replaced: true } }), (state.detail!.successorId = 'newer', render({ placement: IN_CHAT }))]) {
      expect(html).toContain('Earlier handoff');
      expect(html).toContain('/results/saved');
      expect(html).not.toContain('For you to check');
      expect(html).not.toContain('Merge PR #81');
    }
  });

  it('keeps a review still reading a replaced handoff in sight, and drops it once it ends', () => {
    const review = (status: string) => [{ id: 'review', status, createdAt: '2026-11-30T12:01:00.000Z', reviewerSessionId: 'reviewer', report: null, scope: {}, provenance: { independence: 'observed' } }] as unknown as WorkResultDetail['aiReviews'];
    const placement = { ...IN_CHAT, replaced: true };
    state.detail!.aiReviews = review('running');
    expect(render({ placement })).toContain('Another agent is reviewing it');
    state.detail!.aiReviews = review('failed');
    const ended = render({ placement });
    expect(ended).toContain('Earlier handoff');
    expect(ended).not.toContain('The review failed');
  });

  it('renders an older handoff without the new parts as its links, files and details', () => {
    Object.assign(state.detail!.result, { walkthrough: null });
    const html = render({ placement: IN_CHAT });
    expect(html).toContain('PR #81');
    expect(html).not.toContain('For you to check');
    expect(html).not.toContain('What the agent chose');
    expect(html).toContain('>Details<');
  });
});

describe('a handoff on its own page', () => {
  it('shows the body, the full record and the newer handoff, with no chat-only actions', () => {
    state.detail!.successorId = 'successor';
    const html = render({ exact: true });
    expect(html).toContain('Tasks repeat weekly');
    expect(html.indexOf('Set Repeat to Weekly and the next date shows.')).toBeLessThan(html.indexOf('For you to check'));
    expect(html).toContain('Newer result available');
    expect(html).toContain('/results/successor');
    expect(html).toContain('Commit-bound live GitHub checks');
    expect(html).not.toContain('Earlier handoff');
    expect(html).not.toContain('Merge PR #81');
    expect(html).not.toContain('Didn&#x27;t work');
    expect(html).not.toContain('Change this');
  });

  it('keeps decisions saved before handoffs moved into the chat readable, with feedback delivery retry', () => {
    state.detail!.reviews = [{ id: 'feedback', disposition: 'changes_requested', actorSource: 'human', actorUserId: 'local', note: 'Saved request', attachments: [{ fileName: 'f.png', originalName: 'Feedback screenshot', mimeType: 'image/png', size: 1, uploadedAt: 'today' }] }] as unknown as WorkResultDetail['reviews'];
    Object.assign(state.detail!, { feedbackDelivery: { feedback: { status: 'failed', statusReason: 'delivery_failed', canRetry: true } } });
    const html = render({ exact: true });
    expect(html).toContain('Changes requested by you');
    expect(html).toContain('Feedback screenshot');
    expect(html).toContain('Retry delivery');
  });

  it('nests an AI review report under its target', () => {
    state.detail!.reviewTargetId = 'target';
    const html = render({ exact: true });
    expect(html).toContain('View the reviewed handoff');
    expect(html).toContain('/results/target');
    expect(html).not.toContain('Recorded AI review');
  });
});
