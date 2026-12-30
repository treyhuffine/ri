import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fetchPull, discussion, account, editPull, githubAvatar, GithubError, pullGate, pullOptions, pullStates, search, submitReview, type ReviewInput } from './github';

const exec = vi.hoisted(() => vi.fn());
vi.mock('node:child_process', () => {
  const execFile = Object.assign(vi.fn(), { [Symbol.for('nodejs.util.promisify.custom')]: exec });
  return { execFile };
});

const review: ReviewInput = {
  viewer: 'sam', repo: 'acme/site', number: 17, base: 'main', headSha: 'a'.repeat(40), baseSha: 'b'.repeat(40), action: 'APPROVE',
};
const response = (value: unknown) => ({ stdout: JSON.stringify(value) });
function stub({ draft = false, author = 'taylor', viewer = 'sam', state = 'open', canUpdate = true, checks = 'SUCCESS', decision = null as string | null } = {}) {
  exec.mockImplementation(async (cmd: string, args: string[]) => {
    expect(cmd).toBe('gh');
    if (args.includes('--include')) {
      if (args.includes('If-None-Match: "saved"')) throw Object.assign(new Error(), { stderr: 'gh: HTTP 304\n' });
      const pr = { state, draft, title: 'Add search', number: 17, user: { login: author }, node_id: 'node',
        base: { ref: 'main', repo: { full_name: review.repo }, sha: review.baseSha }, head: { sha: review.headSha },
        body: 'Description', labels: [], requested_reviewers: [], requested_teams: [] };
      return { stdout: 'HTTP/2.0 200 OK\r\nEtag: "saved"\r\n\r\n' + JSON.stringify(pr) };
    }
    if (args.some(a => a.startsWith('query=query'))) {
      return response({ data: { viewer: { login: viewer }, repository: { viewerPermission: 'WRITE', squashMergeAllowed: true,
        pullRequest: { headRefOid: review.headSha, baseRefOid: review.baseSha, viewerCanUpdate: canUpdate, reviewDecision: decision,
          latestReviews: { nodes: [] }, commits: { nodes: [{ commit: { statusCheckRollup: { state: checks,
            contexts: { nodes: [{ context: 'Deploy', state: 'EXPECTED' }, { name: 'Unit', status: 'COMPLETED', conclusion: 'SUCCESS' }] },
          } } }] } },
      } } });
    }
    return response({ merged: true });
  });
}

beforeEach(() => { exec.mockReset(); stub(); });

it('refreshes check runs even when gh exits nonzero for a 304', async () => {
  const data = await fetchPull('sam', review);
  expect(data.etag).toBe('"saved"');
  const again = await fetchPull('sam', review, { ...data, details: { ...data.details, runs: [] },
    id: 'pr', viewer: 'sam', repo: review.repo, number: 17, section: 'requested', createdAt: '', updatedAt: '', fetchedAt: '' });
  expect(again.details).toMatchObject({ body: 'Description', runs: [{ state: 'pending' }, { state: 'passed' }] });
});

it('takes a repository that moved as gone from its old link, since waiting won’t bring it back', async () => {
  await expect(fetchPull('sam', { repo: 'acme/old-site', number: 17 })).rejects.toMatchObject({ kind: 'missing', message: expect.stringContaining('moved') });
});

it('asks for the list in pages GitHub can answer in time, and says so plainly when it still can’t', async () => {
  exec.mockResolvedValueOnce(response({ data: { viewer: { login: 'sam' }, search: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] } } }));
  await search('sam', 'authored');
  // GitHub gives up after about ten seconds, which 100 pull requests can take.
  expect(exec.mock.calls[0][1].find((arg: string) => arg.startsWith('query='))).toContain('type:ISSUE, first:50,');
  exec.mockRejectedValueOnce(Object.assign(new Error('gh failed'), { stdout: '<html>', stderr: 'gh: HTTP 502\n' }));
  await expect(search('sam', 'authored')).rejects.toMatchObject({ kind: 'other', message: 'GitHub didn’t answer in time. Refresh and try again.' });
});

it('keeps the results GitHub shows when an organization that requires SSO hides others', async () => {
  const node = { number: 3, title: 'Visible', updatedAt: '2026-01-01T00:00:00Z', state: 'OPEN', isDraft: false, author: { login: 'sam' },
    headRefName: 'fix', baseRefName: 'main', headRefOid: 'a'.repeat(40), baseRefOid: 'b'.repeat(40), additions: 1, deletions: 0,
    reviewDecision: null, repository: { nameWithOwner: 'acme/site' } };
  const answer = { data: { viewer: { login: 'sam' }, search: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [node, null] } },
    errors: [{ type: 'FORBIDDEN', path: ['search', 'nodes', 1], message: 'Resource protected by organization SAML enforcement.' }] };
  // gh exits nonzero on any GraphQL error, with the whole answer on stdout.
  exec.mockRejectedValueOnce(Object.assign(new Error('gh failed'), { stdout: JSON.stringify(answer), stderr: 'gh: Resource protected by organization SAML enforcement.' }));
  expect(await search('sam', 'authored')).toMatchObject([{ repo: 'acme/site', number: 3, title: 'Visible' }]);
  const broken = { data: { viewer: { login: 'sam' }, search: null }, errors: [{ type: 'INTERNAL', path: ['search'], message: 'Something went wrong' }] };
  exec.mockRejectedValueOnce(Object.assign(new Error('gh failed'), { stdout: JSON.stringify(broken), stderr: 'gh: Something went wrong' }));
  await expect(search('sam', 'authored')).rejects.toThrow('Something went wrong');
  exec.mockRejectedValueOnce(Object.assign(new Error('gh failed'), { stdout: '{"message":"Bad credentials"}', stderr: 'gh: Bad credentials (HTTP 401)' }));
  await expect(search('sam', 'authored')).rejects.toThrow('gh auth login');
});

it('distinguishes missing CLI and sign-in errors without exposing commands', async () => {
  exec.mockRejectedValueOnce(Object.assign(new Error('secret'), { code: 'ENOENT' }));
  await expect(account()).rejects.toThrow('Install GitHub CLI');
  exec.mockResolvedValueOnce({ stdout: '' });
  await expect(account()).rejects.toThrow('gh auth login');
});

describe('writes through gh', () => {
  it.each(['COMMENT', 'REQUEST_CHANGES', 'APPROVE'] as const)('sends %s with a pinned commit', async action => {
    await submitReview({ ...review, action, body: 'Try two lines\nwith a space.' });
    expect(exec.mock.calls.at(-1)?.[1]).toEqual(['api', '-X', 'POST', 'repos/acme/site/pulls/17/reviews',
      '-f', 'commit_id=' + review.headSha, '-f', 'event=' + action, '-f', 'body=Try two lines\nwith a space.']);
  });
  it('merges only the reviewed head and does not delete the branch', async () => {
    await submitReview({ ...review, action: 'MERGE', method: 'squash' });
    expect(exec.mock.calls.at(-1)?.[1]).toEqual(['api', '-X', 'PUT', 'repos/acme/site/pulls/17/merge',
      '-f', 'sha=' + review.headSha, '-f', 'merge_method=squash']);
  });
  it.each([
    [{ checks: 'FAILURE' }, [], 'Some checks failed'],
    [{ checks: 'ERROR' }, ['running'], 'Some checks failed'],
    [{ checks: 'PENDING' }, [], 'Checks are still running'],
    [{ decision: 'CHANGES_REQUESTED' }, ['failed'], 'A reviewer asked for changes'],
    [{ checks: 'FAILURE', decision: 'CHANGES_REQUESTED' }, undefined, 'Some checks failed. A reviewer asked for changes'],
  ] as const)('refuses to merge when GitHub says %j and the person was shown %j', async (now, seen, reason) => {
    stub(now);
    await expect(submitReview({ ...review, action: 'MERGE', method: 'squash', seen: seen && [...seen] })).rejects.toThrow(reason);
    expect(exec.mock.calls.some(([, args]) => args.includes('PUT'))).toBe(false);
  });
  it.each([
    [{ checks: 'FAILURE', decision: 'CHANGES_REQUESTED' }, ['failed', 'changes']], [{ checks: 'PENDING' }, ['running']],
    // Better than what they agreed to: a failed check is running again, or everything passed since.
    [{ checks: 'PENDING' }, ['failed']], [{ checks: 'SUCCESS' }, ['failed', 'changes']],
  ] as const)('merges when GitHub says %j and the person was shown %j', async (now, seen) => {
    stub(now);
    await submitReview({ ...review, action: 'MERGE', method: 'squash', seen: [...seen] });
    expect(exec.mock.calls.at(-1)?.[1]).toContain('PUT');
  });
  it('marks the selected draft ready by node id', async () => {
    stub({ draft: true });
    await submitReview({ ...review, action: 'READY' });
    expect(exec.mock.calls.at(-1)?.[1]).toContain('id=node');
  });
  it('converts an open pull request back to a draft, and refuses one that is already a draft', async () => {
    await submitReview({ ...review, action: 'DRAFT' });
    const args = exec.mock.calls.at(-1)?.[1] as string[];
    expect(args.find(a => a.startsWith('query='))).toContain('convertPullRequestToDraft');
    expect(args).toContain('id=node');
    stub({ draft: true });
    await expect(submitReview({ ...review, action: 'DRAFT' })).rejects.toThrow('draft');
    stub({ canUpdate: false });
    await expect(submitReview({ ...review, action: 'DRAFT' })).rejects.toThrow('draft');
  });
  it.each([
    [{ base: 'release', action: 'MERGE', method: 'squash' }, {}], [{}, { draft: true }],
    [{ headSha: 'd'.repeat(40) }, {}], [{ baseSha: 'e'.repeat(40) }, {}],
    [{}, { author: 'sam' }], [{}, { state: 'closed' }], [{}, { viewer: 'other' }],
    [{ action: 'MERGE', method: 'merge' }, {}], [{ action: 'MERGE', method: 'squash' }, { draft: true }],
    [{ action: 'REQUEST_CHANGES', body: ' ' }, {}],
  ] as const)('refuses a stale or invalid submission %j %j', async (change, options) => {
    stub(options);
    await expect(submitReview({ ...review, ...change })).rejects.toThrow();
    expect(exec).toHaveBeenCalledTimes(2);
  });
});

it('joins paginated conversation and review posts with line comments and replies', async () => {
  const row = { id: 3, user: { login: 'riley' }, body: 'Check Friday', created_at: '2026-01-01', html_url: 'https://github.com/acme/site/pull/17' };
  exec.mockResolvedValueOnce(response([[{ ...row, id: 1 }]]))
    .mockResolvedValueOnce(response([[{ ...row, id: 2, submitted_at: '2026-01-02', state: 'COMMENTED' }, { ...row, id: 6 }]]))
    .mockResolvedValueOnce(response([[{ ...row, path: 'a.ts', side: 'LEFT', original_line: 18 }], [
      { ...row, id: 4, body: 'Yes', in_reply_to_id: 3 },
    ]]));
  const result = await discussion(review);
  expect(result).toMatchObject([
    { kind: 'comment', id: 1 },
    { kind: 'line', id: 3, anchor: { line: 18, side: 'LEFT', path: 'a.ts' }, outdated: true, replies: [{ id: 4, body: 'Yes' }] },
    { kind: 'review', id: 2, state: 'COMMENTED' },
  ]);
  expect(exec.mock.calls[0][1]).toContain('repos/acme/site/issues/17/comments?per_page=100');
});

it.each([
  ['DISCUSS', 'issues/17/comments'],
  ['LINE', 'pulls/17/comments'],
  ['REPLY', 'pulls/17/comments/21/replies'],
] as const)('sends %s to its GitHub endpoint only after checking the revision', async (action, route) => {
  const input = { ...review, action, body: ' Ship? ', anchor: { path: 'two files.ts', line: 7, side: 'LEFT' as const }, replyTo: 21 };
  await submitReview(input);
  const args = exec.mock.calls.at(-1)?.[1];
  expect(args).toEqual(['api', '-X', 'POST', 'repos/acme/site/' + route,
    ...(action === 'LINE' ? ['-f', 'commit_id=' + review.headSha, '-f', 'path=two files.ts', '-F', 'line=7', '-f', 'side=LEFT'] : []),
    '-f', 'body=Ship?']);
  await expect(submitReview({ ...input, headSha: 'd'.repeat(40) })).rejects.toThrow('changed');
  await expect(submitReview({ ...input, body: ' ' })).rejects.toThrow('comment');
  expect(exec.mock.calls.filter(([, args]) => args.includes('POST'))).toHaveLength(1);
});

describe('reviewers and labels', () => {
  const target = { viewer: 'sam', repo: 'acme/site', number: 17 };
  const last = () => exec.mock.calls.at(-1)?.[1];
  it('requests and removes people and teams on the pull request', async () => {
    await editPull({ ...target, kind: 'reviewer', op: 'add', name: 'riley' });
    expect(last()).toEqual(['api', '-X', 'POST', 'repos/acme/site/pulls/17/requested_reviewers', '-f', 'reviewers[]=riley']);
    await editPull({ ...target, kind: 'reviewer', op: 'remove', name: 'riley' });
    expect(last()).toEqual(['api', '-X', 'DELETE', 'repos/acme/site/pulls/17/requested_reviewers', '-f', 'reviewers[]=riley']);
    await editPull({ ...target, kind: 'team', op: 'remove', name: 'web-team' });
    expect(last()).toEqual(['api', '-X', 'DELETE', 'repos/acme/site/pulls/17/requested_reviewers', '-f', 'team_reviewers[]=web-team']);
  });
  it('adds labels and removes one by its encoded name', async () => {
    await editPull({ ...target, kind: 'label', op: 'add', name: 'needs review' });
    expect(last()).toEqual(['api', '-X', 'POST', 'repos/acme/site/issues/17/labels', '-f', 'labels[]=needs review']);
    await editPull({ ...target, kind: 'label', op: 'remove', name: 'needs review/ui' });
    expect(last()).toEqual(['api', '-X', 'DELETE', 'repos/acme/site/issues/17/labels/needs%20review%2Fui']);
  });
  it.each([
    [{ kind: 'reviewer', name: 'taylor' }, {}, 'own'],
    [{ kind: 'label', name: 'bug' }, { canUpdate: false }, 'change'],
    [{ kind: 'label', name: 'bug' }, { state: 'closed' }, 'open'],
  ] as const)('refuses %j when %j', async (change, options, message) => {
    stub(options);
    await expect(editPull({ ...target, op: 'add', ...change })).rejects.toThrow(message);
    expect(exec.mock.calls.filter(([, args]) => args.includes('POST'))).toHaveLength(0);
  });
});

it('keeps only pictures from GitHub\'s own avatar host', () => {
  expect(githubAvatar('https://avatars.githubusercontent.com/u/1?s=64&v=4')).toBe('https://avatars.githubusercontent.com/u/1?s=64&v=4');
  for (const url of ['http://avatars.githubusercontent.com/u/1', 'https://example.com/a.png', 'https://avatars.githubusercontent.com.evil.test/u/1', 'not a url', null]) {
    expect(githubAvatar(url)).toBeNull();
  }
});

it('reads every page of labels, not just the first few hundred', async () => {
  const pages = Array.from({ length: 7 }, (_, page) => Array.from({ length: 100 }, (_, i) => ({ name: `area-${page * 100 + i}`, color: 'd73a4a' })));
  exec.mockImplementation(async (_cmd: string, args: string[]) => args.some(a => a.startsWith('query='))
    ? response({ data: { viewer: { login: 'sam' }, repository: { assignableUsers: { nodes: [{ login: 'riley' }] },
      pullRequest: { suggestedReviewers: [{ reviewer: { login: 'jordan' } }] } } } })
    : response(pages));
  const options = await pullOptions('sam', { repo: 'acme/site', number: 17 });
  expect(options.labels).toHaveLength(700);
  expect(options.labels.at(-1)).toEqual({ name: 'area-699', color: '#d73a4a' });
  expect(options.reviewers).toEqual(['jordan', 'riley']);
});

describe('what decides whether it can merge', () => {
  type Commit = NonNullable<Parameters<typeof pullGate>[0]>;
  type Node = NonNullable<Commit['statusCheckRollup']>['contexts']['nodes'][number];
  type Suite = NonNullable<Commit['checkSuites']>['nodes'][number];
  const run = (name: string, extra: Partial<Node> = {}): Node => ({ id: name, name, status: 'COMPLETED', conclusion: 'SUCCESS', startedAt: '2026-01-05T09:00:00Z',
    checkSuite: { workflowRun: { event: 'pull_request', workflow: { name: 'CI' } } }, ...extra });
  const suite = (extra: Partial<Suite> = {}): Suite => ({ status: 'COMPLETED', conclusion: 'SUCCESS', workflowRun: { workflow: { name: 'CI' } }, checkRuns: { totalCount: 1 }, ...extra });
  const gate = (nodes: Node[], suites: Suite[] = [], { state = 'SUCCESS', total = nodes.length } = {}) =>
    pullGate({ oid: 'x', statusCheckRollup: { state, contexts: { totalCount: total, nodes } }, checkSuites: { totalCount: suites.length, nodes: suites } }, { mergeStateStatus: 'CLEAN', autoMergeRequest: null });

  it('counts only the newest run of a check, whatever order GitHub lists them in', () => {
    const old = run('test', { id: 'old', conclusion: 'FAILURE' });
    const rerun = run('test', { id: 'new', startedAt: '2026-01-05T10:00:00Z' });
    for (const nodes of [[old, rerun], [rerun, old]]) expect(gate(nodes).checks).toMatchObject([{ id: 'new', state: 'passed' }]);
    // GitHub may not date a run until it starts.
    const queued = run('test', { id: 'queued', status: 'QUEUED', conclusion: undefined, startedAt: null });
    for (const nodes of [[old, queued], [queued, old]]) expect(gate(nodes).checks).toMatchObject([{ id: 'queued', state: 'pending' }]);
    // The same name in another workflow is another check.
    const other = run('test', { id: 'nightly', checkSuite: { workflowRun: { event: 'pull_request', workflow: { name: 'Nightly' } } } });
    expect(gate([rerun, other]).checks).toHaveLength(2);
  });
  it('sees a workflow GitHub holds for approval, which has no checks of its own', () => {
    expect(gate([run('preview')], [suite(), suite({ conclusion: 'ACTION_REQUIRED', checkRuns: { totalCount: 0 } })])).toMatchObject({ holds: ['CI'], checks: [{ state: 'passed' }] });
    expect(gate([run('deploy', { status: 'WAITING', conclusion: undefined })]).holds).toEqual(['deploy']);
    // An app's own suite that asks for something isn't a held workflow.
    expect(gate([], [suite({ conclusion: 'ACTION_REQUIRED', workflowRun: null, checkRuns: { totalCount: 0 } })]).holds).toEqual([]);
  });
  it('knows more checks can come while a workflow runs, and when it has not read them all', () => {
    expect(gate([run('build')], [suite({ status: 'IN_PROGRESS', conclusion: null })]).running).toBe(true);
    expect(gate([run('build')], [suite({ status: 'QUEUED', conclusion: null, workflowRun: null })]).running).toBe(false);
    expect(gate([run('build')], [], { total: 130, state: 'PENDING' }).unlisted).toBe(true);
    expect(gate([run('build')], [], { total: 130 }).unlisted).toBe(false);
  });
  it('has nothing to say about a pull request without checks, never that they passed', () => {
    expect(pullGate(undefined, { mergeStateStatus: 'CLEAN', autoMergeRequest: null })).toMatchObject({ checks: [], holds: [], running: false });
  });
  it('keeps checks away from a head they do not belong to', async () => {
    const answer = exec.getMockImplementation()!;
    exec.mockImplementation(async (cmd: string, args: string[]) => {
      const result = await answer(cmd, args);
      return args.some((a: string) => a.startsWith('query=query')) ? { stdout: result.stdout.replace('"commit":{', '"commit":{"oid":"before-the-push",') } : result;
    });
    expect((await fetchPull('sam', review)).details.gate).toBeUndefined();
  });
  it.each([['HTTP 401: Bad credentials', 'signed_out'], ['HTTP 404: Not Found', 'missing'], ['API rate limit exceeded', 'rate_limit'], ['connection reset by peer', 'other']])('tells %s apart', async (stderr, kind) => {
    exec.mockRejectedValue(Object.assign(new Error(), { stderr }));
    await expect(account()).rejects.toMatchObject({ kind });
    await expect(account()).rejects.toBeInstanceOf(GithubError);
  });
});

it('reads several pull requests at once, and leaves out one GitHub hides', async () => {
  const pull = (state: string, checks: string | null) => ({ pullRequest: { url: 'https://github.com/x', state, commits: { nodes: [{ commit: { statusCheckRollup: checks && { state: checks } } }] } } });
  // gh answers a partly hidden read with what it has, and a non-zero exit.
  exec.mockRejectedValueOnce(Object.assign(new Error(), { code: 1, stderr: 'gh: Could not resolve to a Repository',
    ...response({ data: { p0: pull('MERGED', 'SUCCESS'), p1: null, p2: pull('OPEN', null) }, errors: [{ message: 'Could not resolve to a Repository' }] }) }));
  expect(await pullStates([{ repo: 'acme/site', number: 1 }, { repo: 'acme/hidden', number: 2 }, { repo: 'acme/app', number: 3 }])).toEqual([
    { repo: 'acme/site', number: 1, url: 'https://github.com/x', state: 'MERGED', checks: 'SUCCESS' },
    { repo: 'acme/app', number: 3, url: 'https://github.com/x', state: 'OPEN', checks: null },
  ]);
  exec.mockClear();
  expect(await pullStates([])).toEqual([]);
  expect(exec).not.toHaveBeenCalled();
});
