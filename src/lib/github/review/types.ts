import type { PrRef } from '@/lib/executions/pr-link';
import type { PrReviewDecision } from '../pr-status-types';

export type Section = 'authored' | 'requested';

export interface PullSummary extends PrRef {
  title: string;
  author: string;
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

export interface PullDetails {
  nodeId: string;
  body: string;
  createdAt: string;
  labels: string[];
  reviewers: { name: string; state: string }[];
  runs: { name: string; state: 'passed' | 'pending' | 'failed'; url: string | null }[];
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

export type ReviewAction = 'COMMENT' | 'APPROVE' | 'REQUEST_CHANGES' | 'READY' | 'MERGE';
