/** Who else on this device could be writing in a folder right now. */

import { hasBackgroundTasks, isRunning, runnerState } from '@/lib/runner/live-state';
import { listForSession } from '@/lib/runner/pending';
import { runningCommandsIn } from '@/lib/terminal/in-use';
import { reservationOver } from './reservations';
import type { RestoreBlocker } from './restore-types';
import { canonicalPath, overlaps } from './roots';
import { chatsOver, hasOpenWindow, whenSettled } from './windows';

/** Everyone known to be working in these folders, in one synchronous look. `except` is the restore asking. */
export function writersOver(paths: readonly string[], except?: string): RestoreBlocker[] {
  const blockers: RestoreBlocker[] = [];
  const chats = new Set(chatsOver(paths));
  // One started but not sent to yet has no window, and may already be starting.
  for (const [chat, info] of runnerState.sessionInfo) {
    if (info.folders?.roots.some((root) => paths.some((each) => overlaps(canonicalPath(root.path), each)))) chats.add(chat);
  }
  for (const chatSessionId of chats) {
    // Waiting on a person is still mid-turn: the answer sets it going again.
    const doing = listForSession(chatSessionId).length > 0 ? 'waiting' as const
      : isRunning(chatSessionId) || hasOpenWindow(chatSessionId) || runnerState.unconfirmedCloses.has(chatSessionId) ? 'working' as const
        : hasBackgroundTasks(chatSessionId) ? 'background_tasks' as const : null;
    if (doing) blockers.push({ kind: 'chat', chatSessionId, doing });
  }
  for (const { command, ownerId } of runningCommandsIn((cwd) => paths.some((each) => overlaps(canonicalPath(cwd), each)))) {
    blockers.push({ kind: 'terminal', command: command.slice(0, 200), ownerId });
  }
  const reserved = reservationOver(paths, except);
  if (reserved) blockers.push({ kind: 'restore', id: reserved.id, stuck: reserved.stuck });
  return blockers;
}

/** Let turns that have ended finish their closing picture, which takes a moment and isn't work. */
export async function settleTurnsOver(paths: readonly string[]): Promise<void> {
  await Promise.all(chatsOver(paths).filter((chat) => !isRunning(chat)).map(whenSettled));
}
