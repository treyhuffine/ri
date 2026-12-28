import { listBackgroundTaskSessions, listRunningSessions } from '@/lib/runner/live-state';
import { listContinuingSessions } from './continuing';

/** The chats at work on this computer, as the rail shows them: in a turn, or
 * waiting for a subagent to report back. One that only left a command running
 * is done, so it isn't here. */
export function workingChats(): string[] {
  const running = listRunningSessions();
  return [...running, ...listContinuingSessions(new Set(running), listBackgroundTaskSessions())];
}
