import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { sanitizeChildEnv } from '@/lib/utils/sanitize-child-env';
import { untraced } from '@/lib/utils/untraced';
import { githubPullUrl } from '../remote';
import { classifyRollupItem, mapReviewDecision } from '../pr-mergeable';
import type { PullRequestRecord } from '@/db/types';
import { outstanding, outstandingText, unseen, type Outstanding } from './outstanding';
import type { PullSummary, PullDetails, PullGate, Section, ReviewAction, LineAnchor, DiscussionThread, PullEdit, PullOptions } from './types';

const execute = promisify(execFile);
export type Address = { repo: string; number: number };

/**
 * A failed read, and what kind: `signed_out` and `missing` last until someone
 * does something, `rate_limit` and `other` pass on their own. A watch treats
 * them differently (src/lib/github/watch).
 */
export class GithubError extends Error {
  constructor(readonly kind: 'signed_out' | 'missing' | 'rate_limit' | 'other', message: string) {
    super(message);
    this.name = 'GithubError';
  }
}

/** What a failed gh call means for the person, from its error output. */
function ghFailure(stderr: string | undefined, code?: string) {
  if (code === 'ENOENT') return new GithubError('signed_out', 'Install GitHub CLI on your Home computer, then run gh auth login.');
  if (/auth login|not logged|bad credentials|authentication failed|HTTP 401/i.test(stderr ?? '')) {
    return new GithubError('signed_out', 'Run gh auth login on your Home computer to connect GitHub.');
  }
  if (/HTTP 404|Could not resolve to a/i.test(stderr ?? '')) return new GithubError('missing', 'GitHub could not find this pull request. Check the link and account access.');
  if (/rate limit/i.test(stderr ?? '')) return new GithubError('rate_limit', 'GitHub’s rate limit was reached. Try again later.');
  // Also right for a write, which may have arrived: they see that first.
  if (/HTTP 5\d\d/.test(stderr ?? '')) return new GithubError('other', 'GitHub didn’t answer in time. Refresh and try again.');
  // execFile's error.message includes the command and possibly review text.
  return new GithubError('other', stderr?.trim().split('\n')[0]?.slice(0, 300) || 'Could not reach GitHub. Try again.');
}

/**
 * Run gh. With `partial`, a GraphQL answer that carries data comes back even
 * though gh exits nonzero on any error in it, so the caller can keep the
 * rest (see `graphql`).
 */
export async function gh(args: string[], { partial = false } = {}) {
  try {
    const { stdout } = await execute(untraced('gh'), args, {
      env: sanitizeChildEnv({ GH_HOST: 'github.com', GH_PROMPT_DISABLED: '1', GH_PAGER: 'cat' }),
      timeout: 30000, maxBuffer: 16 * 1024 * 1024,
    });
    return stdout;
  } catch (error) {
    const { code, stderr, stdout } = error as { code?: string; stderr?: string; stdout?: string };
    // gh reports HTTP 304 with a non-zero exit even for a successful revalidation.
    if (args.includes('--include') && stderr?.trim() === 'gh: HTTP 304') return 'HTTP/2.0 304 Not Modified\r\n\r\n';
    if (partial && stdout) {
      try {
        if (JSON.parse(stdout)?.data) return stdout;
      } catch {
        // Not a GraphQL answer: an HTTP failure, classified below.
      }
    }
    throw ghFailure(stderr, code);
  }
}

export async function account() {
  const login = (await gh(['auth', 'status', '--active', '--hostname', 'github.com', '--json', 'hosts',
    '--jq', '.hosts["github.com"][] | select(.active) | .login'])).trim();
  if (!login || login === 'null') throw new GithubError('signed_out', 'Run gh auth login on your Home computer to connect GitHub.');
  return login.toLowerCase();
}

type GraphqlError = { message?: string; path?: (string | number)[] };

/**
 * An organization that requires SSO hides its pull requests from a token
 * that isn't authorized for it, and so can an IP allow list. GitHub still
 * answers the rest of a search, with a null node and an error for each hidden
 * one, which `search` skips. Any other error fails the read.
 */
export function hiddenSearchResult(error: GraphqlError) {
  return error.path?.[0] === 'search' && error.path[1] === 'nodes' && typeof error.path[2] === 'number';
}

async function graphql<T>(viewer: string, query: string, args: string[]) {
  const { data, errors } = JSON.parse(await gh(['api', 'graphql', '-f', 'query=' + query, ...args], { partial: true })) as
    { data?: { viewer?: { login?: string } }; errors?: GraphqlError[] };
  const failed = errors?.find(error => !hiddenSearchResult(error));
  if (failed) throw ghFailure('gh: ' + (failed.message ?? 'GitHub could not answer.'));
  if (data?.viewer?.login?.toLowerCase() !== viewer) throw new Error('GitHub account or access changed. Reopen Code review.');
  return data as T;
}

// GitHub gives up on a request after about ten seconds. A person with many
// open pull requests reaches that at 100 a page, and 50 takes about half as long.
const searchQuery = `query($q:String!, $cursor:String) {
  viewer { login }
  search(query:$q, type:ISSUE, first:50, after:$cursor) {
    pageInfo { endCursor hasNextPage }
    nodes { ... on PullRequest {
      repository { nameWithOwner } number title author { login avatarUrl(size: 64) } updatedAt state isDraft
      headRefName baseRefName headRefOid baseRefOid additions deletions reviewDecision
    } }
  }
}`;

type Check = { name?: string; context?: string; detailsUrl?: string; targetUrl?: string; state?: string; status?: string; conclusion?: string };
type GateCheck = Check & {
  id: string; isRequired?: boolean; startedAt?: string | null; createdAt?: string;
  checkSuite?: { workflowRun: { event: string; workflow: { name: string } } | null } | null;
};
type Suite = { status: string; conclusion: string | null; workflowRun: { workflow: { name: string } } | null; checkRuns: { totalCount: number } };
type Commits = { nodes: { commit: {
  oid: string;
  statusCheckRollup: { state: string; contexts: { totalCount: number; nodes: GateCheck[] } } | null;
  checkSuites: { totalCount: number; nodes: Suite[] } | null;
} }[] };
type SearchRow = {
  repository: { nameWithOwner: string }; number: number; title: string; author: { login: string; avatarUrl?: string } | null;
  updatedAt: string; state: PullSummary['state']; isDraft: boolean; headRefName: string; baseRefName: string;
  headRefOid: string; baseRefOid: string; additions: number; deletions: number; reviewDecision?: string;
};
type Search = { search: { nodes: SearchRow[]; pageInfo: { hasNextPage: boolean; endCursor: string } } };

export async function search(viewer: string, section: Section) {
  const rows: PullSummary[] = [];
  let cursor = '';
  const q = 'is:pr is:open sort:updated-desc ' + (section === 'authored' ? 'author:@me' : 'review-requested:@me');
  do {
    const { search: page } = await graphql<Search>(viewer, searchQuery, ['-f', 'q=' + q, ...(cursor ? ['-f', 'cursor=' + cursor] : [])]);
    for (const pr of page.nodes) {
      if (!pr?.repository) continue;
      const repo = pr.repository.nameWithOwner;
      rows.push({
        repo, number: pr.number, url: githubPullUrl(repo, pr.number), title: pr.title, author: pr.author?.login ?? 'ghost',
        avatar: githubAvatar(pr.author?.avatarUrl), updatedAt: pr.updatedAt, state: pr.state, draft: pr.isDraft, head: pr.headRefName, base: pr.baseRefName,
        headSha: pr.headRefOid, baseSha: pr.baseRefOid, additions: pr.additions, deletions: pr.deletions,
        decision: mapReviewDecision(pr.reviewDecision), checks: null,
      });
    }
    cursor = page.pageInfo.hasNextPage ? page.pageInfo.endCursor : '';
  } while (cursor && rows.length < 1000);
  return rows;
}

export const endpoint = (ref: Address) => `repos/${ref.repo}/pulls/${ref.number}`;

/**
 * A picture URL only from GitHub's own avatar host, which already sees every
 * request Ri makes through gh. Anything else would let a third party watch
 * when the person opens their reviews.
 */
export function githubAvatar(url: string | null | undefined) {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' && parsed.hostname === 'avatars.githubusercontent.com' ? parsed.href : null;
  } catch { return null; }
}

async function readPull(ref: Address, previous?: PullRequestRecord) {
  const headers = previous?.etag && previous.details ? ['-H', 'If-None-Match: ' + previous.etag] : [];
  const response = await gh(['api', endpoint(ref), '--include', ...headers]);
  const split = response.search(/\r?\n\r?\n/);
  const meta = response.slice(0, split);
  if (/^HTTP\/\S+ 304/.test(response) && previous?.details) {
    return { summary: previous.summary, details: previous.details, etag: previous.etag };
  }
  const pr = JSON.parse(response.slice(split).trim());
  const repo = pr.base.repo.full_name;
  if (repo.toLowerCase() !== ref.repo.toLowerCase() || pr.number !== ref.number) {
    throw new GithubError('missing', 'This repository moved. Open the new pull request link.');
  }
  const summary: PullSummary = {
    repo, number: pr.number, url: githubPullUrl(repo, pr.number), title: pr.title, author: pr.user?.login ?? 'ghost',
    avatar: githubAvatar(pr.user?.avatar_url), updatedAt: pr.updated_at, state: pr.merged ? 'MERGED' : pr.state.toUpperCase(), draft: !!pr.draft,
    head: pr.head.ref, base: pr.base.ref, headSha: pr.head.sha, baseSha: pr.base.sha,
    additions: pr.additions, deletions: pr.deletions, decision: null, checks: null,
  };
  const details: PullDetails = {
    nodeId: pr.node_id, body: pr.body ?? '', createdAt: pr.created_at, changedFiles: pr.changed_files,
    labels: pr.labels.map((l: { name: string }) => l.name),
    reviewers: [...pr.requested_reviewers.map((r: { login: string }) => ({ name: r.login, state: 'REQUESTED' })),
      ...pr.requested_teams.map((t: { slug: string }) => ({ name: t.slug, state: 'REQUESTED', team: true }))],
    runs: [], mergeable: 'UNKNOWN', mergeMethods: [], canUpdate: false,
  };
  return { summary, details, etag: meta.match(/^etag:\s*(.+)$/im)?.[1].trim() ?? null };
}

// A PR's entity tag need not change when a workflow finishes. Always read
// the live review decision, merge permissions and check rollup separately.
const statusQuery = `query($o:String!, $r:String!, $n:Int!) {
  viewer { login }
  repository(owner:$o,name:$r) {
    viewerPermission squashMergeAllowed mergeCommitAllowed rebaseMergeAllowed
    pullRequest(number:$n) {
      headRefOid baseRefOid viewerCanUpdate mergeable mergeStateStatus reviewDecision
      autoMergeRequest { enabledAt }
      latestReviews(first:100) { nodes { author { login } state } }
      commits(last:1) { nodes { commit { oid statusCheckRollup {
        state contexts(first:100) { totalCount nodes {
          ...on CheckRun {
            id name status conclusion detailsUrl startedAt isRequired(pullRequestNumber:$n)
            checkSuite { workflowRun { event workflow { name } } }
          }
          ...on StatusContext { id context state targetUrl createdAt isRequired(pullRequestNumber:$n) }
        } }
      } checkSuites(first:100) { totalCount nodes { status conclusion workflowRun { workflow { name } } checkRuns(first:1) { totalCount } } } } } }
    }
  }
}`;
type Repository = {
  viewerPermission: string; squashMergeAllowed: boolean; mergeCommitAllowed: boolean; rebaseMergeAllowed: boolean;
  pullRequest: { headRefOid: string; baseRefOid: string; viewerCanUpdate: boolean; mergeable: string; mergeStateStatus: string; reviewDecision?: string;
    autoMergeRequest: { enabledAt: string } | null; latestReviews: { nodes: { author: { login: string } | null; state: string }[] }; commits: Commits };
};

const checkUrl = (check: Check) => {
  const url = check.detailsUrl ?? check.targetUrl;
  return url && /^https?:\/\//i.test(url) ? url : null;
};

/**
 * What decides whether the pull request can merge, for a watch
 * (docs/pull-request-watch.md). The check list alone isn't enough: it repeats
 * a check for every rerun, leaves out a workflow GitHub is holding for a
 * maintainer's approval, and can be all green while a running workflow hasn't
 * created its next job yet.
 */
export function pullGate(commit: Commits['nodes'][number]['commit'] | undefined, pr: Pick<Repository['pullRequest'], 'mergeStateStatus' | 'autoMergeRequest'>): PullGate {
  const contexts = commit?.statusCheckRollup?.contexts;
  // The newest run of each check, told apart by workflow as gh does.
  const latest = new Map<string, GateCheck>();
  // A run without a date hasn't started, so nothing is newer.
  const at = (check: GateCheck) => check.startedAt ?? check.createdAt ?? (check.status === 'COMPLETED' ? '' : '~');
  for (const check of contexts?.nodes ?? []) {
    const run = check.checkSuite?.workflowRun;
    const key = JSON.stringify([run?.workflow.name, run?.event, check.name ?? check.context]);
    const kept = latest.get(key);
    if (!kept || at(check) >= at(kept)) latest.set(key, check);
  }
  const checks = [...latest.values()];
  const suites = commit?.checkSuites?.nodes ?? [];
  const waiting = checks.filter(check => check.status === 'WAITING').map(check => check.name ?? 'Check');
  const held = suites.filter(s => s.workflowRun && s.conclusion === 'ACTION_REQUIRED' && !s.checkRuns.totalCount).map(s => s.workflowRun!.workflow.name);
  return {
    checks: checks.map(check => ({
      id: check.id, name: check.name ?? check.context ?? 'Check', state: classifyRollupItem(check), required: !!check.isRequired, url: checkUrl(check),
    })),
    holds: [...new Set([...waiting, ...held])],
    running: suites.some(s => s.workflowRun && s.status !== 'COMPLETED'),
    // Beyond the first page, only GitHub's own rollup can say everything passed.
    unlisted: ((contexts?.totalCount ?? 0) > (contexts?.nodes.length ?? 0) || (commit?.checkSuites?.totalCount ?? 0) > suites.length)
      && commit?.statusCheckRollup?.state !== 'SUCCESS',
    mergeState: pr.mergeStateStatus,
    autoMerge: !!pr.autoMergeRequest,
  };
}

export async function fetchPull(viewer: string, ref: Address, previous?: PullRequestRecord) {
  const [owner, name] = ref.repo.split('/');
  const [{ summary, details, etag }, { repository }] = await Promise.all([
    readPull(ref, previous), graphql<{ repository: Repository }>(viewer, statusQuery,
      ['-f', 'o=' + owner, '-f', 'r=' + name, '-F', 'n=' + ref.number]),
  ]);
  const pr = repository?.pullRequest;
  if (!pr || pr.headRefOid !== summary.headSha || pr.baseRefOid !== summary.baseSha) {
    throw new GithubError('other', 'The pull request changed while loading. Refresh to see the latest version.');
  }
  const commit = pr.commits.nodes[0]?.commit;
  const rollup = commit?.statusCheckRollup;
  summary.checks = rollup?.state ?? null;
  summary.decision = mapReviewDecision(pr.reviewDecision);
  details.runs = (rollup?.contexts.nodes ?? []).map(run => ({ name: run.name ?? run.context ?? 'Check', state: classifyRollupItem(run), url: checkUrl(run) }));
  // The checks are the last commit's. Right after a push that can still be the one before the head.
  details.gate = !commit || commit.oid === pr.headRefOid ? pullGate(commit, pr) : undefined;
  details.canUpdate = pr.viewerCanUpdate;
  details.mergeable = pr.mergeable;
  details.mergeMethods = [];
  if (['ADMIN', 'MAINTAIN', 'WRITE'].includes(repository.viewerPermission)) {
    if (repository.squashMergeAllowed) details.mergeMethods.push('squash');
    if (repository.mergeCommitAllowed) details.mergeMethods.push('merge');
    if (repository.rebaseMergeAllowed) details.mergeMethods.push('rebase');
  }
  const requested = details.reviewers.filter(r => r.state === 'REQUESTED');
  details.reviewers = [...requested, ...pr.latestReviews.nodes.flatMap(r =>
    r.author && r.state !== 'REQUESTED' && !requested.some(p => p.name === r.author?.login) ? [{ name: r.author.login, state: r.state }] : [])];
  return { summary, details, etag };
}

export type PullState = Address & {
  url: string;
  state: PullSummary['state'];
  /** Its last commit's checks as GitHub sums them up. Null when it has none. */
  checks: string | null;
};

/** Where several pull requests stand, in one request. One that GitHub won't show this account is left out. */
export async function pullStates(refs: Address[]): Promise<PullState[]> {
  if (!refs.length) return [];
  const query = `query(${refs.map((_, i) => `$o${i}:String!, $r${i}:String!, $n${i}:Int!`).join(', ')}) {
    ${refs.map((_, i) => `p${i}: repository(owner:$o${i}, name:$r${i}) { pullRequest(number:$n${i}) { url state commits(last:1) { nodes { commit { statusCheckRollup { state } } } } } }`).join('\n    ')}
  }`;
  const args = refs.flatMap(({ repo, number }, i) => {
    const [owner, name] = repo.split('/');
    return ['-f', `o${i}=${owner}`, '-f', `r${i}=${name}`, '-F', `n${i}=${number}`];
  });
  type Found = { pullRequest: { url: string; state: PullSummary['state']; commits: { nodes: { commit: { statusCheckRollup: { state: string } | null } }[] } } | null };
  const { data } = JSON.parse(await gh(['api', 'graphql', '-f', 'query=' + query, ...args], { partial: true })) as { data: Record<string, Found | null> };
  return refs.flatMap((ref, i) => {
    const pull = data[`p${i}`]?.pullRequest;
    return pull ? [{ ...ref, url: pull.url, state: pull.state, checks: pull.commits.nodes[0]?.commit.statusCheckRollup?.state ?? null }] : [];
  });
}

export interface ReviewInput extends Address {
  viewer: string;
  headSha: string;
  baseSha: string;
  base: string;
  action: ReviewAction;
  body?: string;
  method?: PullDetails['mergeMethods'][number];
  /** For a merge: what the person was warned about when they confirmed it. */
  seen?: Outstanding[];
  anchor?: LineAnchor;
  replyTo?: number;
}

export async function submitReview(input: ReviewInput) {
  const { viewer, action, method, body, headSha, baseSha } = input;
  const { summary, details } = await fetchPull(viewer, input);
  if (summary.base !== input.base || summary.headSha !== headSha || summary.baseSha !== baseSha) {
    throw new Error('This pull request changed. Refresh and review it again.');
  }
  if (action === 'DISCUSS' || action === 'LINE' || action === 'REPLY') {
    if (!body?.trim()) throw new Error('Write a comment first.');
    const args = ['api', '-X', 'POST'];
    const comments = endpoint(input) + '/comments';
    if (action === 'LINE') {
      const anchor = input.anchor;
      if (!anchor) throw new Error('Choose a line to comment on.');
      args.push(comments, '-f', 'commit_id=' + headSha, '-f', 'path=' + anchor.path,
        '-F', 'line=' + anchor.line, '-f', 'side=' + anchor.side);
    } else if (action === 'REPLY') {
      if (!input.replyTo) throw new Error('Choose a thread to reply to.');
      args.push(comments + '/' + input.replyTo + '/replies');
    } else args.push(issues(input));
    await gh([...args, '-f', 'body=' + body.trim()]);
    return;
  }
  if (summary.state !== 'OPEN') throw new Error('This pull request is no longer open.');
  if (action === 'READY') {
    if (!summary.draft || !details.canUpdate) throw new Error('This draft cannot be marked ready.');
    await gh(['api', 'graphql', '-f', 'query=mutation($id:ID!){ markPullRequestReadyForReview(input:{pullRequestId:$id}){pullRequest{id}} }', '-f', 'id=' + details.nodeId]);
  } else if (action === 'DRAFT') {
    if (summary.draft || !details.canUpdate) throw new Error('This pull request cannot be converted to a draft.');
    await gh(['api', 'graphql', '-f', 'query=mutation($id:ID!){ convertPullRequestToDraft(input:{pullRequestId:$id}){pullRequest{id}} }', '-f', 'id=' + details.nodeId]);
  } else if (action === 'MERGE') {
    if (summary.draft || !method || !details.mergeMethods.includes(method) || details.mergeable === 'CONFLICTING') {
      throw new Error('This pull request cannot be merged with that method.');
    }
    // The commit can't change unseen, but its checks and reviews can. This read
    // is newer than any the person confirmed on, and a merge is hard to undo.
    const news = unseen(outstanding(summary), input.seen ?? []);
    if (news.length) throw new Error(outstandingText(news) + ' That’s new since you opened this. Merge again if you still want to.');
    const result = JSON.parse(await gh(['api', '-X', 'PUT', endpoint(input) + '/merge', '-f', 'sha=' + headSha, '-f', 'merge_method=' + method]));
    if (!result.merged) throw new Error(result.message || 'GitHub could not merge this pull request.');
  } else {
    if (action === 'APPROVE' && summary.draft) throw new Error('This pull request is now a draft.');
    if (action !== 'COMMENT' && summary.author.toLowerCase() === viewer) throw new Error('You can only comment on your own pull request.');
    if (action !== 'APPROVE' && !body?.trim()) throw new Error('Write a review first.');
    await gh(['api', '-X', 'POST', endpoint(input) + '/reviews', '-f', 'commit_id=' + headSha, '-f', 'event=' + action,
      ...(body?.trim() ? ['-f', 'body=' + body.trim()] : [])]);
  }
}

type CommentRow = {
  id: number; user: { login: string } | null; body?: string; html_url: string;
  created_at: string; submitted_at?: string; state?: string;
  in_reply_to_id?: number; path?: string; line?: number; original_line?: number; side?: LineAnchor['side'];
};

const issues = (ref: Address) => `repos/${ref.repo}/issues/${ref.number}/comments`;

/** GitHub stores conversation comments, reviews and line threads separately.
 * Keep replies with their root even across page boundaries. */
export async function discussion(ref: Address) {
  const read = async (route: string): Promise<CommentRow[]> => {
    const pages: CommentRow[][] = JSON.parse(await gh(['api', route + '?per_page=100', '--paginate', '--slurp']));
    return pages.flat();
  };
  const [comments, reviews, lines] = await Promise.all([
    read(issues(ref)), read(endpoint(ref) + '/reviews'), read(endpoint(ref) + '/comments'),
  ]);
  const post = (row: CommentRow) => ({
    id: row.id, author: row.user?.login ?? 'ghost', body: row.body ?? '',
    url: row.html_url, createdAt: row.submitted_at ?? row.created_at,
  });
  const threads: DiscussionThread[] = [
    ...comments.map(row => ({ ...post(row), kind: 'comment' as const, replies: [] })),
    ...reviews.filter(row => row.body && row.submitted_at).map(row => ({
      ...post(row), kind: 'review' as const, state: row.state, replies: [],
    })),
  ];
  const roots = new Map<number, DiscussionThread>();
  for (const row of lines) {
    if (row.in_reply_to_id) continue;
    const line = row.line ?? row.original_line;
    const anchor = row.path && line && row.side ? { path: row.path, side: row.side, line } : undefined;
    const thread: DiscussionThread = { ...post(row), kind: 'line', anchor, outdated: !row.line, replies: [] };
    roots.set(row.id, thread);
    threads.push(thread);
  }
  for (const row of lines) {
    if (!row.in_reply_to_id) continue;
    const root = roots.get(row.in_reply_to_id);
    if (root) root.replies.push(post(row));
    else threads.push({ ...post(row), kind: 'comment', replies: [] });
  }
  return threads.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

const optionsQuery = `query($o:String!, $r:String!, $n:Int!) {
  viewer { login }
  repository(owner:$o,name:$r) {
    assignableUsers(first:100) { nodes { login } }
    pullRequest(number:$n) { suggestedReviewers { reviewer { login } } }
  }
}`;
type Options = { repository: {
  assignableUsers: { nodes: { login: string }[] };
  pullRequest: { suggestedReviewers: { reviewer: { login: string } | null }[] } | null;
} | null };

/** GitHub's suggested reviewers first, then everyone who can be assigned, and the repository's labels. */
export async function pullOptions(viewer: string, ref: Address): Promise<PullOptions> {
  const [owner, name] = ref.repo.split('/');
  const [{ repository }, pages] = await Promise.all([
    graphql<Options>(viewer, optionsQuery, ['-f', 'o=' + owner, '-f', 'r=' + name, '-F', 'n=' + ref.number]),
    gh(['api', `repos/${ref.repo}/labels?per_page=100`, '--paginate', '--slurp']),
  ]);
  const suggested = repository?.pullRequest?.suggestedReviewers.flatMap(s => s.reviewer ? [s.reviewer.login] : []) ?? [];
  const assignable = repository?.assignableUsers.nodes.map(u => u.login) ?? [];
  // Every label, however many pages: the picker shows the first matches and searches them all.
  const labels = (JSON.parse(pages) as { name: string; color?: string }[][]).flat()
    .map(label => ({ name: label.name, color: label.color && /^[0-9a-f]{6}$/i.test(label.color) ? '#' + label.color : null }));
  return { reviewers: [...new Set([...suggested, ...assignable])], labels };
}

/**
 * Request or remove a reviewer or team, or add or remove a label. Checked
 * against the live pull request first: it must be open and the person must be
 * able to change it. GitHub refuses a reviewer who can't be asked.
 */
export async function editPull(input: Address & PullEdit & { viewer: string }) {
  const { summary, details } = await fetchPull(input.viewer, input);
  if (summary.state !== 'OPEN') throw new Error('This pull request is no longer open.');
  if (!details.canUpdate) throw new Error('You can’t change this pull request.');
  if (input.kind === 'label') {
    const route = `repos/${input.repo}/issues/${input.number}/labels`;
    if (input.op === 'add') await gh(['api', '-X', 'POST', route, '-f', 'labels[]=' + input.name]);
    else await gh(['api', '-X', 'DELETE', route + '/' + encodeURIComponent(input.name)]);
    return;
  }
  if (input.kind === 'reviewer' && input.name.toLowerCase() === summary.author.toLowerCase()) {
    throw new Error('The author can’t review their own pull request.');
  }
  await gh(['api', '-X', input.op === 'add' ? 'POST' : 'DELETE', endpoint(input) + '/requested_reviewers',
    '-f', (input.kind === 'team' ? 'team_reviewers[]=' : 'reviewers[]=') + input.name]);
}
