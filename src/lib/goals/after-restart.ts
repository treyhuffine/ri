/**
 * Work toward a goal goes on by itself after a restart (docs/goals.md).
 *
 * The person asked for work that goes on until it's done, so a crash or
 * `ri update --now` in the middle of it isn't theirs to notice and undo. Ri
 * sends the message that takes it up again, and the chat says so. So does any
 * chat Update now ended: whoever pressed it was told the chats carry on.
 */
import type { ChatEventRecord } from '@/db/types';
import { agentDeliveryForEvent, getChatSessionWithExecution, pickedUpAfterRestartSince } from '@/lib/db/queries';
import { isRunning } from '@/lib/executor/live-state';
import { CONTINUE_AFTER_UPDATE_MESSAGE, CONTINUE_MESSAGE } from '@/lib/sessions/queue-view';
import { admitNewMessage, sendHumanMessage } from '@/lib/sessions/send-message';
import { RESUME_GOAL_MESSAGE, goalActive } from './goal';

/** Work that itself brings Ri down, or the computer, is taken up again once, not every time. */
const ONCE_IN_MS = 60 * 60_000;

/**
 * Take the chat's work up again after a restart cut its turn off, at
 * `lastEvent`. False when there's none to take up, or it's for the person.
 */
export async function pickUpAfterRestart(chatSessionId: string, lastEvent: ChatEventRecord, { endedByUpdate = false, now = Date.now() } = {}): Promise<boolean> {
  const chat = getChatSessionWithExecution(chatSessionId);
  if (!chat) return false;
  // Ri started this review, and its result already says it was interrupted (`recoverWorkResultOperations`).
  if (chat.surfaceKind === 'result_review') return false;
  // In Persistent there's no goal to resume, only the turn `/goal` started.
  const content = goalActive(chat.goal) ? RESUME_GOAL_MESSAGE : endedByUpdate ? CONTINUE_AFTER_UPDATE_MESSAGE : chat.effortBeforeGoal ? CONTINUE_MESSAGE : null;
  // What they wrote last may never have reached the agent, and only they can say it
  // again. Another chat's message that the agent took is in its own transcript.
  if (!content || (lastEvent.role === 'user' && agentDeliveryForEvent(lastEvent.id)?.status !== 'accepted')) return false;
  // A usage limit keeps its own Continue, until the agent has worked since: the
  // wait is only cleared by a turn that finishes, which this one didn't.
  if (chat.limitState && Date.parse(chat.limitState.at) >= Date.parse(lastEvent.createdAt)) return false;
  // They wrote to it before the sweep got here.
  if (isRunning(chat.id)) return false;
  // An update someone asked for isn't work bringing Ri down.
  if (!endedByUpdate && pickedUpAfterRestartSince(chat.id, new Date(now - ONCE_IN_MS).toISOString())) return false;
  if (await admitNewMessage(chat.id, content)) return false;
  const sent = await sendHumanMessage(chat, {
    content,
    attachments: [],
    senderSessionId: null,
    // Not a person stepping in, which a chat waiting on this one would be told.
    actor: { source: 'system' },
    connectedContext: null,
    afterRestart: true,
    isExistingRetry: false,
  });
  return sent.ok;
}
