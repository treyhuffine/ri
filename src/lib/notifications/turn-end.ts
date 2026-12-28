/**
 * Whether the end of a chat's turn pings the person, and as what
 * (docs/chat-sessions.md, "Pings at the end of a turn").
 *
 * The promise is: if Ri hasn't pinged you, nothing needs you. So a ping is
 * held back only when another one is still coming, or when the agent said
 * itself that nothing is needed on work someone else asked for. Silence from
 * the agent never holds one back: a turn that set no status pings as before.
 *
 * Pure, so the rule is tested case by case on its own.
 */

/** Whose work a turn is doing. */
export type TurnStarter =
  /** A person's message, a reply to a request this chat made, or the agent carrying on with either. */
  | 'you'
  /** Another chat's question, message or delegation to this chat. Its answer goes back to that chat. */
  | 'another_chat'
  /** A schedule's message into this chat. */
  | 'schedule'
  /** Word from a pull request watch. The watch tells the person how it turned out. */
  | 'pull_watch';

export interface TurnEndFacts {
  failed: boolean;
  starter: TurnStarter;
  /** The status the agent set during this turn, or null when it set none. */
  status: { needsYou: boolean } | null;
  /** The chat's goal stopped during this turn, short of being met (docs/goals.md). */
  goalBlocked?: boolean;
  /** The person paused the chat's goal during this turn, which stops the turn too. */
  goalPaused?: boolean;
  /**
   * More turns follow by themselves, and the last one reports: a subagent the
   * agent started is still running and wakes it when it finishes, or the
   * agent is still working toward a goal.
   */
  workRunning: boolean;
}

export type TurnEndPing =
  /** The agent ended its turn waiting on the person. */
  | 'needs_you'
  /** Finished, with nothing needed. */
  | 'done'
  | 'failed';

export function turnEndPing(facts: TurnEndFacts): TurnEndPing | null {
  if (facts.failed) return 'failed';
  // They're there, and it's what they asked for.
  if (facts.goalPaused) return null;
  // A question waits even while other work goes on: you can answer it now.
  if (facts.status?.needsYou || facts.goalBlocked) return 'needs_you';
  // The turn that reports on the running work pings instead.
  if (facts.workRunning) return null;
  // Nothing needed on another chat's request, a schedule's run or a pull
  // request watch: the answer went where it was asked for.
  if (facts.status && facts.starter !== 'you') return null;
  return 'done';
}
