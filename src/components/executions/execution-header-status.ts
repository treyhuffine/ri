export type ExecutionHeaderStatusKind =
  | 'archived'
  | 'setup-failed'
  | 'setting-up'
  | 'pending'
  /** A message is saved at the home, waiting for its device (P3.2). */
  | 'waiting'
  /** Its device lost contact in the middle of a turn: unknown, not stopped. */
  | 'disconnected'
  /** Its device said it's asleep. */
  | 'asleep'
  | 'working'
  | 'background'
  | 'respond'
  | 'idle'
  | 'ready';

interface DeriveExecutionHeaderStatusInput {
  isArchived: boolean;
  isSetupFailed: boolean;
  isSettingUp: boolean;
  isPending: boolean;
  isRunning: boolean;
  hasBackgroundTasks: boolean;
  lastOutcomeEventAt: string | null;
  lastViewedAt: string | null;
  /**
   * For an execution on another device: whether its worker is connected,
   * whether it said it's asleep, and whether a message is waiting for it.
   */
  elsewhere?: { connected: boolean; asleep: boolean; waiting: boolean } | null;
}

export function deriveExecutionHeaderStatus({
  isArchived,
  isSetupFailed,
  isSettingUp,
  isPending,
  isRunning,
  hasBackgroundTasks,
  lastOutcomeEventAt,
  lastViewedAt,
  elsewhere = null,
}: DeriveExecutionHeaderStatusInput): ExecutionHeaderStatusKind {
  // Away from its device, a turn under way is only known to have been
  // under way when contact was lost, and a message only waits.
  const away = !!elsewhere && !elsewhere.connected;
  const needsResponse =
    !isRunning &&
    !hasBackgroundTasks &&
    !isArchived &&
    !!lastOutcomeEventAt &&
    lastOutcomeEventAt > (lastViewedAt ?? '1970-01-01');

  return isArchived
    ? 'archived'
    : isSetupFailed
      ? 'setup-failed'
      : isSettingUp
        ? 'setting-up'
        : isPending
          ? 'pending'
          : isRunning && away
            ? elsewhere!.asleep ? 'asleep' : 'disconnected'
            : isRunning
              ? 'working'
              : elsewhere?.waiting
                ? away && elsewhere.asleep ? 'asleep' : 'waiting'
                : hasBackgroundTasks
              ? 'background'
              : needsResponse
                ? 'respond'
                : lastOutcomeEventAt
                  ? 'idle'
                  : 'ready';
}

/** `sky` is background work: the turn is over but something it started still runs. */
export type ChatStatusTone = 'green' | 'amber' | 'rose' | 'blue' | 'sky' | 'muted';

export interface ChatStatusDescription {
  /** The status in words, e.g. "Working" or "Finished 5m ago". */
  label: string;
  /** Optional trailing detail, e.g. "your message is saved". */
  detail?: string;
  tone: ChatStatusTone;
  /** Live activity: the dot pulses. */
  pulse: boolean;
  /** Tooltip explaining what the status covers. None where the label says it all. */
  title?: string;
  /**
   * Nothing is happening and nothing is wrong: the turn is over, or there
   * hasn't been one. The chat's bar leaves it out, since the last message
   * already says when it finished.
   */
  quiet?: true;
  /**
   * About this tab alone, not the whole chat: waiting on you, working, a
   * background task, subagents. Where the chat's tabs show, its tab says it
   * (tab-activity.tsx) and the bar above, beside the chat's own title, leaves
   * it out. A phone has no tab strip, so it keeps it under the title.
   */
  tabOnly?: true;
}

/**
 * Words for the selected chat's status. The execution's bar shows it while
 * something is happening or wrong, and leaves out a `quiet` one, and a
 * `tabOnly` one where the tabs show. Precise on
 * purpose: a finished turn is not finished work, so the label says
 * "Finished 5m ago" rather than a vague "Ready". Work that outlives the turn
 * is named for what's still going.
 *
 * `formatAgo` is injected so tests don't depend on the clock. It returns
 * compact forms like "now", "5m", "2h", "Mar 12".
 */
export function describeChatStatus(
  kind: ExecutionHeaderStatusKind,
  lastOutcomeEventAt: string | null,
  formatAgo: (iso: string | null) => string,
  /** The device an execution elsewhere runs on, for the states that name it. */
  where: { name: string; lastSeenAt: string | null } | null = null,
  /** Subagents the agent will hear back from, for `background`. 0 when it asked you something. */
  waitingOnSubagents = 0,
  /**
   * The agent said its last turn needs nothing from you (`needs_you: false`).
   * Only that says no reply is needed: silence never does.
   */
  nothingNeeded = false,
): ChatStatusDescription {
  const name = where?.name ?? 'Its device';
  const heard = where?.lastSeenAt ? formatAgo(where.lastSeenAt) : '';
  const lastHeard = !heard ? undefined : heard === 'now' ? 'last heard from just now' : /^\d/.test(heard) ? `last heard from ${heard} ago` : `last heard from ${heard}`;
  const ago = lastOutcomeEventAt ? formatAgo(lastOutcomeEventAt) : '';
  const finished = !ago ? 'Finished' : ago === 'now' ? 'Finished just now' : /^\d/.test(ago) ? `Finished ${ago} ago` : `Finished ${ago}`;
  const turnNote = 'This chat finished its last turn. That is not the same as the task being done.';

  switch (kind) {
    case 'archived':
      return { label: 'Archived', tone: 'muted', pulse: false, title: 'This execution is archived. Opening it resumes it.' };
    case 'setup-failed':
      return { label: 'Setup failed', tone: 'rose', pulse: false, title: 'The worktree could not be created. See the chat to retry.' };
    case 'setting-up':
      return { label: 'Setting up', tone: 'blue', pulse: true, title: 'Creating the worktree for this execution.' };
    case 'pending':
      return { label: 'Needs input', tone: 'amber', pulse: true, title: 'This chat is waiting on you. The question is above the message box.', tabOnly: true };
    case 'working':
      return { label: 'Working', tone: 'green', pulse: true, tabOnly: true };
    case 'waiting':
      return {
        label: `Waiting for ${name}`,
        detail: 'your message is saved',
        tone: 'amber',
        pulse: false,
        title: `${name} isn't connected. Your message is saved here and goes to it when it connects. You can cancel it from the message until then.`,
      };
    case 'disconnected':
      return {
        label: `${name} disconnected`,
        detail: lastHeard,
        tone: 'amber',
        pulse: false,
        title: `${name} lost contact while this chat was working. What it sent last is below. It may still be working, and whatever it does meanwhile arrives when it reconnects.`,
      };
    case 'asleep':
      return {
        label: `${name} is asleep`,
        detail: lastHeard,
        tone: 'muted',
        pulse: false,
        title: `${name} said it was going to sleep. Its work continues when it wakes, and a message sent meanwhile waits for it.`,
      };
    case 'background':
      if (waitingOnSubagents > 0) {
        return {
          label: `Waiting on ${waitingOnSubagents} ${waitingOnSubagents === 1 ? 'subagent' : 'subagents'}`,
          tone: 'sky',
          pulse: false,
          title: nothingNeeded
            ? 'No reply needed. The agent continues when they finish, and Ri lets you know if it needs you.'
            : 'The agent continues when they finish. Its last message says whether it needs anything from you.',
          tabOnly: true,
        };
      }
      return {
        label: 'Background task running',
        // Not working: sky and still, never the green pulse of a live turn.
        tone: 'sky',
        pulse: false,
        title: 'This chat finished its turn, but work it started is still running.',
        tabOnly: true,
      };
    case 'respond':
    case 'idle':
      return { label: finished, tone: 'muted', pulse: false, title: turnNote, quiet: true };
    case 'ready':
      return { label: 'Not started', tone: 'muted', pulse: false, title: 'This chat has no turns yet.', quiet: true };
  }
}
