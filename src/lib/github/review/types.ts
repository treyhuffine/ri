import type { PrRef } from '@/lib/executions/pr-link';
import type { PrReviewDecision } from '../pr-status-types';

export type Section = 'authored' | 'requested';

export interface PullSummary extends PrRef {
  title: string;
  author: string;
  /** The author's GitHub picture, only ever on GitHub's own avatar host. Missing on copies saved before it was read. */
  avatar?: string | null;
  updatedAt: string;
  state: 'OPEN' | 'CLOSED' | 'MERGED';
  draft: boolean;
  head: string;
  base: string;
  headSha: string;
  baseSha: string;
  additions: number;
  deletions: number;
  decision: PrReviewDecision | null;
  checks: string | null;
}

/** The chat (every tab of it) or the agent a list of pull requests is for. */
export type PullOwner = { sessionId: string } | { workspaceId: string };

/**
 * A pull request a chat or agent created or handed off, with what Ri last read
 * about it. Nothing is known of one Ri has never read, and `UNKNOWN` is one
 * that was open then and has left the person's lists since.
 */
export type OwnPull = PrRef & Partial<Pick<PullSummary, 'title' | 'author' | 'avatar' | 'updatedAt' | 'draft'>> & {
  state: PullSummary['state'] | 'UNKNOWN';
};

/** What decides whether a pull request can merge right now, read with its head commit. */
export interface PullGate {
  /** The newest run of each check. `id` changes when a check runs again. */
  checks: { id: string; name: string; state: 'passed' | 'pending' | 'failed'; required: boolean; url: string | null }[];
  /** Workflows and jobs waiting for a person to approve them. */
  holds: string[];
  /** A workflow is still going, so more checks can appear. */
  running: boolean;
  /** There are more checks than were read, and GitHub doesn't say they all passed. */
  unlisted: boolean;
  /** GitHub's `mergeStateStatus`: CLEAN, UNSTABLE, BLOCKED, BEHIND, DIRTY, UNKNOWN and so on. */
  mergeState: string;
  autoMerge: boolean;
}

export interface PullDetails {
  nodeId: string;
  body: string;
  createdAt: string;
  labels: string[];
  /** A requested team is `team`, by its slug. */
  reviewers: { name: string; state: string; team?: boolean }[];
  runs: { name: string; state: 'passed' | 'pending' | 'failed'; url: string | null }[];
  /** Missing on copies saved before it was read, and when GitHub's checks belong to another commit than the head. */
  gate?: PullGate;
  mergeable: string;
  mergeMethods: ('squash' | 'merge' | 'rebase')[];
  canUpdate: boolean;
  changedFiles: number;
}

export type Pull = PullSummary & PullDetails;

export interface PullFile {
  path: string;
  oldPath?: string;
  status: string;
  additions: number;
  deletions: number;
  binary?: boolean;
  patch?: string;
}

export type ReviewAction = 'COMMENT' | 'APPROVE' | 'REQUEST_CHANGES' | 'DISCUSS' | 'LINE' | 'REPLY' | 'READY' | 'DRAFT' | 'MERGE';

/** Who can be asked to review, and the labels a repository has. */
export interface PullOptions {
  reviewers: string[];
  labels: { name: string; color: string | null }[];
}

export interface PullEdit {
  kind: 'reviewer' | 'team' | 'label';
  op: 'add' | 'remove';
  name: string;
}

export interface LineAnchor {
  path: string;
  line: number;
  side: 'LEFT' | 'RIGHT';
}

export interface DiscussionPost {
  id: number;
  author: string;
  body: string;
  url: string;
  createdAt: string;
}

export interface DiscussionThread extends DiscussionPost {
  kind: 'comment' | 'review' | 'line';
  state?: string;
  anchor?: LineAnchor;
  outdated?: boolean;
  replies: DiscussionPost[];
}
