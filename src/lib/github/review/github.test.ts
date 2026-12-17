import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fetchPull, account, submitReview, type ReviewInput } from './github';

const exec = vi.hoisted(() => vi.fn());
vi.mock('node:child_process', () => {
  const execFile = Object.assign(vi.fn(), { [Symbol.for('nodejs.util.promisify.custom')]: exec });
  return { execFile };
});

const review: ReviewInput = {
  viewer: 'sam', repo: 'acme/site', number: 17, headSha: 'a'.repeat(40), baseSha: 'b'.repeat(40), action: 'APPROVE',
};
const response = (value: unknown) => ({ stdout: JSON.stringify(value) });
function stub({ draft = false, author = 'taylor', viewer = 'sam', state = 'open' } = {}) {
  exec.mockImplementation(async (cmd: string, args: string[]) => {
    expect(cmd).toBe('gh');
    if (args.includes('--include')) {
      if (args.includes('If-None-Match: "saved"')) throw Object.assign(new Error(), { stderr: 'gh: HTTP 304\n' });
      const pr = { state, draft, title: 'Add search', number: 17, user: { login: author }, node_id: 'node',
        base: { repo: { full_name: review.repo }, sha: review.baseSha }, head: { sha: review.headSha },
        body: 'Description', labels: [], requested_reviewers: [], requested_teams: [] };
      return { stdout: 'HTTP/2.0 200 OK\r\nEtag: "saved"\r\n\r\n' + JSON.stringify(pr) };
    }
    if (args.some(a => a.startsWith('query=query'))) {
      return response({ data: { viewer: { login: viewer }, repository: { viewerPermission: 'WRITE', squashMergeAllowed: true,
        pullRequest: { headRefOid: review.headSha, baseRefOid: review.baseSha, viewerCanUpdate: true,
          latestReviews: { nodes: [] }, commits: { nodes: [{ commit: { statusCheckRollup: { state: 'PENDING',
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
  it('marks the selected draft ready by node id', async () => {
    stub({ draft: true });
    await submitReview({ ...review, action: 'READY' });
    expect(exec.mock.calls.at(-1)?.[1]).toContain('id=node');
  });
  it.each([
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
