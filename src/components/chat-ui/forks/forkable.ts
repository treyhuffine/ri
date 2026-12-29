import type { ChatEventDTO } from '@/lib/api/dto/chat-event';
import { isNoMessageReply } from '@/lib/heartbeat/prompt';
import type { ForkKind } from './fork-actions';

/**
 * Which messages offer to be forked: the last reply before each message, and
 * the person's own messages. Never in the turn under way, which has nothing
 * to go on from yet and may still be at the folder. `reader` is the member
 * looking at a team's chat, who can only rewrite their own words.
 */
export function forkableMessages(events: readonly ChatEventDTO[], { isRunning, reader }: { isRunning: boolean; reader: string | null }): Map<string, ForkKind> {
  const found = new Map<string, ForkKind>();
  let reply: string | null = null;
  let asked: string | null = null;
  const settle = () => {
    if (reply) found.set(reply, 'reply');
    if (asked) found.set(asked, 'edit');
    reply = asked = null;
  };
  for (const event of events) {
    if (event.source === 'user') {
      settle();
      if (typedByPerson(event) && (reader === null || event.authorMemberId === reader)) asked = event.id;
    } else if (event.source === 'agent' && event.content?.trim() && !isNoMessageReply(event.content)) reply = event.id;
  }
  if (!isRunning) settle();
  return found;
}

/** Not another chat's, a schedule's or Ri's own. */
const typedByPerson = (event: ChatEventDTO) =>
  !!event.content?.trim() && !event.senderSessionId && !event.fromSchedule && !event.sentAfterRestart
  && !(event.raw as { agentCoordination?: unknown } | null)?.agentCoordination;
