/**
 * A chat's status line (docs/chat-status-lines.md): where the chat stands at
 * the end of its last turn, written by the agent itself through
 * `set_chat_status`. One short line, and whether it waits on the person,
 * how much of their time their part takes and what answering unblocks.
 *
 * Pure and dependency-free, so the schema, the server and every row that
 * draws a chat share it.
 */

/** How much of the person's time their part takes. */
export const TURN_STATUS_EFFORTS = ['quick', 'minutes', 'block'] as const;
export type TurnStatusEffort = (typeof TURN_STATUS_EFFORTS)[number];

export interface ChatTurnStatus {
  /** One line: where things stand, or what the person needs to do, verb first. */
  line: string;
  /** The agent is waiting on the person. The row's line reads stronger, and read or unread doesn't change. */
  needsYou: boolean;
  /** Their part's size, when it waits on them. */
  effort: TurnStatusEffort | null;
  /** What answering unblocks, briefly. */
  unblocks: string | null;
  /** When the agent set it. */
  at: string;
  /** A pull request watch wrote this one, not the agent (src/lib/github/watch/service.ts). */
  watchId?: string;
  /**
   * When an ask was settled without a reply: the person marked it already done
   * on Board. It turns `needsYou` off, so every list reads it as no longer
   * waiting on them.
   */
  settledAt?: string;
}

/** More than a merge to do. */
const ALSO_ASKS = /\b(then|after|once|and (?!(?:I |I['’]ll )?merge\b|[\w.-]+#\d)\w+|deploy|release|restart|update|install|publish|test|try|pick|choose|decide|answer)\b/i;

/**
 * Whether a line or a button asks for a merge and nothing else ("Merge #41",
 * "Review and merge the login fix"). It only decides what a card shows: which
 * pull request a line without a number means, and that a button to merge one
 * that's in has nothing left to do. It's a guess at someone's words, so it
 * never takes an ask off anyone's list.
 */
export function asksOnlyToMerge(line: string): boolean {
  return /\bmerge\b/i.test(line) && !ALSO_ASKS.test(line);
}

/** A pull request a line names: "#12", "site#12", "acme/site#12", "PR #12", or "site PR #12", with the two words before "PR". */
const NAMED = /(?:(?:(?:([\w./-]+),? )?([\w./-]+) )?\b(?:PRs?|pull requests?) ?|([\w./-]*))#(\d+)\b/gi;
/** Words before "PR #12" that aren't its repository. */
const NOT_A_REPO = /^(?:merge|review|approve|check|open|close|and|or|the|this|that|my|our|your|both|to|of|for|in|on|with|from|draft|new|then|after|once)$/i;
/** What comes before a repository's name there: "Merge site PR #12", but not "the login PR #12". */
const BEFORE_A_REPO = /^(?:merge|review|approve|check|close|and|or|in|on|from|\d+)$/i;

/**
 * The pull requests an ask is about, of the ones its chat made or handed off:
 * those its line names ("Merge #41 and site#12"), or its only one when all it
 * asks for is a merge. `known` is false when it names one that isn't among
 * them ("site#12" and "site PR #12" are never app#12), or that could be either
 * of two, so what's left can't be judged.
 */
export function askedPulls<T extends { repo: string; number: number }>(line: string, made: readonly T[]): { pulls: T[]; known: boolean } {
  const named = [...line.matchAll(NAMED)].map(([, lead, before = '', attached, number]) => {
    const isRepo = before.includes('/') || (!!before && !NOT_A_REPO.test(before) && (!lead || BEFORE_A_REPO.test(lead)));
    return { repo: (attached || (isRepo ? before : '')).toLowerCase(), number: Number(number) };
  });
  if (!named.length) return asksOnlyToMerge(line) && made.length === 1 ? { pulls: [...made], known: true } : { pulls: [], known: false };
  const nameOf = (pull: T) => pull.repo.split('/')[1]?.toLowerCase();
  const found = named.map(({ repo, number }) => {
    // "acme/site#12" is that owner's, "site#12" any owner's.
    const [first, ...rest] = made.filter((pull) => pull.number === number && (!repo || (repo.includes('/') ? pull.repo.toLowerCase() : nameOf(pull)) === repo));
    // A repository that moved to another owner is recorded under both, newest first.
    return first && rest.every((pull) => nameOf(pull) === nameOf(first)) ? first : null;
  });
  return { pulls: [...new Set(found.filter((pull) => pull !== null))], known: found.every((pull) => pull !== null) };
}

/**
 * The size, in the words a row shows. Each says it's the person's time: on its
 * own, "Few min" beside a row's "5m" read as how long ago.
 */
export const TURN_STATUS_EFFORT_LABEL: Record<TurnStatusEffort, string> = {
  quick: 'Quick for you',
  minutes: 'Few min for you',
  block: 'Needs your time',
};
