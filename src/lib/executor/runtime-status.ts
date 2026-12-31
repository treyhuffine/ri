import type { TeamChatTurnRecord } from '@/db/types';
/** Client-safe two-axis snapshot for one chat session. */
export interface SessionRuntimeStatus {
  running: boolean;
  /** Whether the turn we saw end asked for a reply. */
  needsYou?: boolean;
  /** When the running turn started, where the Home knows. */
  runningSince?: string;
  backgroundTasks: boolean;
  /** Exact live task ids from the server's in-memory runtime index. */
  backgroundTaskIds: string[];
  /** Live contextual control rights, supplied by the authenticated Home. */
  canStop?: boolean;
  closeUnconfirmed?: boolean;
  closeProblem?: string;
  canAnswer?: boolean;
  canApprove?: boolean;
  activeTurnId?: string | null;
  teamTurns?: Pick<TeamChatTurnRecord, 'id' | 'messageEventId' | 'memberId' | 'status' | 'error'>[];
}

/** Whether any provider work still owns this session's data surface. */
export function hasRuntimeActivity(status: SessionRuntimeStatus | undefined): boolean {
  return status?.running === true || status?.backgroundTasks === true;
}

/** Replace root-turn state without losing detached background work. */
export function withRunningStatus(
  previous: SessionRuntimeStatus | undefined,
  running: boolean,
  needsYou = false,
): SessionRuntimeStatus {
  return {
    ...previous,
    running,
    needsYou: !running && needsYou,
    // A turn that just started isn't the one this time was for.
    runningSince: running && previous?.running ? previous.runningSince : undefined,
    backgroundTasks: previous?.backgroundTasks ?? false,
    backgroundTaskIds: previous?.backgroundTaskIds ?? [],
  };
}

/** Replace background-task state without losing the root-turn state. */
export function withBackgroundTaskStatus(
  previous: SessionRuntimeStatus | undefined,
  backgroundTasks: boolean,
  backgroundTaskIds: string[],
): SessionRuntimeStatus {
  return {
    ...previous,
    running: previous?.running ?? false,
    backgroundTasks,
    backgroundTaskIds: backgroundTasks ? backgroundTaskIds : [],
  };
}
