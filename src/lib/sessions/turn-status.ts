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
   * on Board, or the pull request it asked them to merge was merged. It turns
   * `needsYou` off, so every list reads it as no longer waiting on them.
   */
  settledAt?: string;
}

/** More than a merge to do, so a merged pull request doesn't settle it. */
const ALSO_ASKS = /\b(then|after|once|and (?!(?:I |I['’]ll )?merge\b|[\w.-]+#\d)\w+|deploy|release|restart|update|install|publish|test|try|pick|choose|decide|answer)\b/i;

/**
 * Whether the line asks for a merge and nothing else ("Merge #41", "Review and
 * merge the login fix", "OK to merge PR #41?"). Once that pull request is
 * merged, nothing is left to do. A line that asks for more ("Merge #41, then
 * restart") stays until the person says so: a missed ask costs more than one
 * that lingers.
 */
export function asksOnlyToMerge(line: string): boolean {
  return /\bmerge\b/i.test(line) && !ALSO_ASKS.test(line);
}

/** Whether a merged pull request is the one this status was waiting on. */
export function settledByMerge(status: ChatTurnStatus | null | undefined, prNumber: number): boolean {
  if (!status?.needsYou || !asksOnlyToMerge(status.line)) return false;
  const named = [...status.line.matchAll(/#(\d+)\b/g)].map((match) => Number(match[1]));
  return named.length === 0 || (named.length === 1 && named[0] === prNumber);
}

/**
 * The pull requests an ask is about, of the ones its chat made or handed off:
 * those its line names ("Merge #41 and site#12"), or its only one when all it
 * asks for is a merge. `known` is false when it names one that isn't among
 * them, or that could be either of two, so what's left can't be judged.
 */
export function askedPulls<T extends { repo: string; number: number }>(line: string, made: readonly T[]): { pulls: T[]; known: boolean } {
  const named = [...line.matchAll(/([\w.-]*)#(\d+)\b/g)];
  if (!named.length) return asksOnlyToMerge(line) && made.length === 1 ? { pulls: [...made], known: true } : { pulls: [], known: false };
  const nameOf = (pull: T) => pull.repo.split('/')[1]?.toLowerCase();
  const found = named.map(([, repo, number]) => {
    const same = made.filter((pull) => pull.number === Number(number));
    const inRepo = same.filter((pull) => nameOf(pull) === repo.toLowerCase());
    const [first, ...rest] = inRepo.length ? inRepo : same;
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
