import type { PullSummary } from './types';

/** Why a person might not want to merge yet. GitHub only stops them when the repository's rules say so. */
export const OUTSTANDING = ['failed', 'running', 'changes'] as const;
export type Outstanding = (typeof OUTSTANDING)[number];

const words: Record<Outstanding, string> = {
  failed: 'Some checks failed.', running: 'Checks are still running.', changes: 'A reviewer asked for changes.',
};

export function outstanding({ checks, decision }: Pick<PullSummary, 'checks' | 'decision'>): Outstanding[] {
  const found: Outstanding[] = [];
  // GitHub's roll-up of every check. Null when there are none.
  if (checks === 'PENDING' || checks === 'EXPECTED') found.push('running');
  else if (checks && checks !== 'SUCCESS') found.push('failed');
  if (decision === 'changes_requested') found.push('changes');
  return found;
}

export const outstandingText = (found: Outstanding[]) => found.map(reason => words[reason]).join(' ');

/** What the person hasn't been shown. Someone fine with a failed check is fine with it running again. */
export function unseen(now: Outstanding[], seen: Outstanding[]) {
  return now.filter(reason => !seen.includes(reason) && !(reason === 'running' && seen.includes('failed')));
}
