import type { PrRef } from '@/lib/executions/pr-link';
import type { OwnPull, PullSummary } from '@/lib/github/review/types';

const key = (pull: PrRef) => pull.url.toLowerCase();

/**
 * The rows for a chat's or agent's own pull requests: the live copy of each
 * where the person's lists have one, open ones first, then the latest. The
 * chat's branch can have a pull request nobody linked to the chat, so that one
 * is added.
 */
export function ownRows(own: OwnPull[], lists: PullSummary[], branch: PrRef | null): OwnPull[] {
  const live = new Map(lists.map(pull => [key(pull), pull]));
  const rows = new Map<string, OwnPull>();
  for (const pull of [...own, ...(branch ? [{ ...branch, state: 'UNKNOWN' as const }] : [])]) {
    if (!rows.has(key(pull))) rows.set(key(pull), live.get(key(pull)) ?? pull);
  }
  const rank = (pull: OwnPull) => pull.state === 'OPEN' ? 0 : 1;
  return [...rows.values()].sort((a, b) => rank(a) - rank(b)
    || (b.updatedAt ?? '').localeCompare(a.updatedAt ?? '') || b.number - a.number);
}

/** The lists without what's already shown above them, so each pull request is there once. */
export function without<T extends PrRef>(rows: T[], shown: PrRef[]): T[] {
  const taken = new Set(shown.map(key));
  return rows.filter(row => !taken.has(key(row)));
}
