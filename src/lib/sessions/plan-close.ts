/**
 * Progress closes the agent's checklist when its work finishes
 * (docs/chat-sessions.md, "When it shows").
 *
 * Work finishes when a turn ends normally and nothing carries it on: the
 * agent didn't ask for the person, no question or approval waits, no
 * subagent it started still runs, no request it sent another chat is still
 * open, and it has no goal still to meet, even one that's paused or stuck. A
 * turn that failed, was stopped or hit a usage limit leaves the work open, so
 * an answer, a Continue or a later turn picks it up with the same checklist.
 * The status is this turn's own: a message reaching the chat clears it, and
 * so does a turn the harness starts itself.
 */
import { closeChatPlan, getChatSession, hasOutstandingAgentRequests } from '@/lib/db/queries';
import { listForSession } from '@/lib/executor/live-state';
import { goalActive, goalStopped } from '@/lib/goals/goal';
import { publishPlanClosed } from '@/lib/realtime/bus';
import { backgroundWork } from './background-work';

export function workFinished(chatSessionId: string): boolean {
  const chat = getChatSession(chatSessionId);
  return !!chat && chat.turnStatus?.needsYou !== true
    && listForSession(chatSessionId).length === 0
    && !goalActive(chat.goal) && !goalStopped(chat.goal)
    && backgroundWork(chatSessionId).subagents === 0
    && !hasOutstandingAgentRequests(chatSessionId);
}

/** Call when a turn ends normally. Closes the checklist if that ended the work. */
export function closePlanIfWorkFinished(chatSessionId: string): void {
  if (workFinished(chatSessionId) && closeChatPlan(chatSessionId)) publishPlanClosed(chatSessionId);
}
