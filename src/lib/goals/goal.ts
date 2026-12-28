/**
 * A chat's goal (docs/goals.md): something the agent keeps working toward
 * until it's met, set with `/goal`. Claude Code and Codex each do the work
 * and the judging themselves. Ri keeps what they last said about it, so every
 * screen shows the same goal and it outlives the process.
 *
 * Pure and light, shared by the schema, the server and every screen.
 */
import { HARNESS_REGISTRY, isKnownHarnessId } from '@/lib/harness/registry';
import { timestampEpoch } from '@/lib/utils/timestamps';

export type GoalStatus = 'active' | 'paused' | 'met' | 'blocked';

export interface ChatGoal {
  /** The goal as the harness has it, with files and references written out. */
  objective: string;
  /** As the person typed it, to show and to edit. Null when the agent set the goal itself. */
  typed: string | null;
  /** `cleared`: the person cleared it and its harness hasn't confirmed. No screen shows it. */
  status: GoalStatus | 'cleared';
  /** What the harness last said about it: why it isn't met yet, how it was, or what stopped it. */
  reason: string | null;
  /** Why a blocked goal stopped, in agentex's words (`blockedGoalLine`). */
  blockedReason: string | null;
  startedAt: string;
  /** When the status last changed. */
  statusAt: string;
  /** How long it has been worked on, up to `statusAt`. */
  activeMs: number;
}

/** What a runner says about the chat's goal. `cleared` takes it away. */
export interface GoalReport {
  objective: string;
  status: GoalStatus | 'cleared';
  reason: string | null;
  blockedReason: string | null;
}

/** The longest goal Claude Code and Codex take. */
export const GOAL_MAX_CHARS = 4_000;
export const GOAL_TOO_LONG = 'A goal can be up to 4,000 characters, with its files and references. Put the details in a file, and name the file in the goal.';

/** The `system` row under a goal command Ri did itself. Its `raw.text` says what happened. */
export const GOAL_NOTE_EVENT = 'goal_note';

/**
 * Whether a goal's line says its command is done. The line that Persistent is
 * on goes in just before the message leaves, so it says nothing about whether
 * the message arrived.
 */
export function goalNoteSettles(raw: unknown): boolean {
  return (raw as { onItsWay?: unknown } | null)?.onItsWay !== true;
}

/** What starts the work on a goal again. Codex reads it, and Claude Code is given the goal afresh. */
export const GOAL_RESUME_MESSAGE = 'Continue working toward the goal.';

/** Whether `/goal` works in this harness's chats. */
export function hasGoals(harness: string | null | undefined): boolean {
  return isKnownHarnessId(harness) && HARNESS_REGISTRY[harness].goals !== null;
}

// ─── The command ──────────────────────────────────────────────

export type GoalCommand =
  | { kind: 'set'; objective: string }
  | { kind: 'clear' | 'pause' | 'resume' | 'show' };

/** Picked from the `/` menu, a command is a marker. Typed, it's plain text. */
const GOAL_COMMAND = /^\s*(?:\/goal|\[\[skill:goal\]\])(?=\s|$)/i;

/** Claude Code's own words for clearing a goal. */
const CLEAR_WORDS = new Set(['clear', 'stop', 'off', 'reset', 'none', 'cancel']);

/** A message that is a goal command, or null for any other message. */
export function parseGoalCommand(content: string): GoalCommand | null {
  const command = GOAL_COMMAND.exec(content);
  if (!command) return null;
  const rest = content.slice(command[0].length).trim();
  const word = rest.toLowerCase();
  if (!rest) return { kind: 'show' };
  if (CLEAR_WORDS.has(word)) return { kind: 'clear' };
  if (word === 'pause' || word === 'resume') return { kind: word };
  return { kind: 'set', objective: rest };
}

/**
 * The message that sets this goal again, for Edit. A file can't come back into
 * the message box from its marker, so a goal that names one comes back with
 * the file's path, as the agent has it.
 */
export function editGoalMessage(goal: Pick<ChatGoal, 'objective' | 'typed'>): string {
  return `/goal ${goal.typed && !goal.typed.includes('[[file:') ? goal.typed : goal.objective}`;
}

export const RESUME_GOAL_MESSAGE = '/goal resume';

// ─── What the harness reports ─────────────────────────────────

const sameObjective = (a: string, b: string) => a.trim() === b.trim();

/**
 * The chat's goal after a report. Returns `current` itself when nothing
 * changed.
 *
 * Only a goal being worked on can appear or replace another. News about a goal
 * the chat no longer has is old, such as one the person cleared while its
 * turn was finishing. `set`: the person set this goal just now, so it starts
 * over even when the chat had the same one before.
 */
export function goalAfterReport(
  current: ChatGoal | null,
  report: GoalReport,
  { typed = null, set = false, now = new Date().toISOString() }: { typed?: string | null; set?: boolean; now?: string } = {},
): ChatGoal | null {
  const same = current !== null && (!report.objective || sameObjective(current.objective, report.objective));
  const over = current === null || current.status === 'met' || current.status === 'cleared';
  if (report.status === 'cleared') return same && current.status !== 'met' ? null : current;
  if (report.status === 'active' && (!same || (over && set))) {
    return {
      objective: report.objective, typed, status: 'active',
      reason: report.reason, blockedReason: null, startedAt: now, statusAt: now, activeMs: 0,
    };
  }
  if (!same || current.status === 'cleared' || (current.status === 'met' && report.status !== 'met')) return current;
  const next: ChatGoal = {
    ...current,
    typed: typed ?? current.typed,
    status: report.status,
    reason: report.reason,
    blockedReason: report.status === 'blocked' ? report.blockedReason : null,
    ...(report.status !== current.status ? { statusAt: now, activeMs: goalActiveMs(current, now) } : {}),
  };
  const changed = (Object.keys(next) as (keyof ChatGoal)[]).some((key) => next[key] !== current[key]);
  return changed ? next : current;
}

/** How long the goal has been worked on by `now`. */
export function goalActiveMs(goal: ChatGoal, now: string | number = Date.now()): number {
  if (goal.status !== 'active') return goal.activeMs;
  const at = typeof now === 'string' ? Date.parse(now) : now;
  return goal.activeMs + Math.max(0, at - Date.parse(goal.statusAt));
}

/**
 * A goal taken up again after its agent went away, such as in a restart.
 * Nobody worked on it between the last thing the chat did and now.
 */
export function goalPickedUp(goal: ChatGoal, lastWorkedAt: string | null, now = new Date().toISOString()): ChatGoal {
  return { ...goal, activeMs: goalActiveMs(goal, lastWorkedAt ?? goal.statusAt), statusAt: now };
}

/** The agent is still after it: it carries on by itself when a turn ends. */
export function goalActive(goal: ChatGoal | null | undefined): boolean {
  return goal?.status === 'active';
}

/** The agent stopped before the goal was met, and it's for the person to say what's next. */
export function goalStopped(goal: ChatGoal | null | undefined): goal is ChatGoal {
  return goal?.status === 'paused' || goal?.status === 'blocked';
}

/**
 * The chat may work for hours without going quiet: Persistent keeps one turn
 * open (docs/persistent-mode.md), and a goal has one turn follow another. So
 * what would wait for it to finish goes in while it works.
 */
export function worksForHours(chat: { effort?: string | null; goal?: ChatGoal | null } | null | undefined): boolean {
  return chat?.effort === 'persistent' || goalActive(chat?.goal);
}

/** Another device's clock may give the time. */
const CLOCK_SLACK_MS = 2_000;

/**
 * Whether the goal got to where it stands since `at`, such as during a turn.
 * `onHomeClock`: the home gave that time too, as it does a run's start, so a
 * turn that starts right after the goal stopped doesn't count as the one it
 * stopped in.
 */
export function goalChangedSince(goal: ChatGoal | null | undefined, at: string | null, { onHomeClock = false } = {}): goal is ChatGoal {
  return !!goal && !!at && timestampEpoch(goal.statusAt) >= timestampEpoch(at) - (onHomeClock ? 0 : CLOCK_SLACK_MS);
}

// ─── Words ────────────────────────────────────────────────────

const BLOCKED: Record<string, string> = {
  usage_limit: 'Stopped by a usage limit',
  budget: 'Stopped at its token budget',
  needs_input: 'Needs you to go on',
  impossible: "Can't be met as written",
  refused: "Didn't start",
  max_iterations: 'Stopped after too many tries',
};

/** Why a blocked goal stopped, in a few words. */
export function blockedGoalLine(goal: Pick<ChatGoal, 'blockedReason'>): string {
  return BLOCKED[goal.blockedReason ?? ''] ?? 'Stopped before it was met';
}
