import { terminalsInUse } from '@/lib/terminal/in-use';
import type { RunningWork } from '@/lib/service/running-work';
import { listBackgroundTaskSessions, listRunningSessions } from './live-state';
import { listSessionsWithPending } from './pending';

/** What's running in this server right now, as an update counts it. */
export function runningWork(): RunningWork {
  return { executions: listRunningSessions().length, background: listBackgroundTaskSessions().length, permissions: listSessionsWithPending().length, terminals: terminalsInUse() };
}
