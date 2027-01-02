import type { ChatEventDTO } from '@/lib/api/dto/chat-event';
import { isNoMessageReply } from '@/lib/heartbeat/prompt';
import type { ForkKind } from './fork-actions';

/**
 * Which messages a chat can go back to: the last reply before each message,
 * to fork from, and the person's own messages, to change. A reply in the turn
 * under way has nothing to go on from yet. Its message can be changed, which
 * stops the turn. `reader` is the member looking at a team's chat, who can
 * only change their own words, and not once someone else has written after
 * them, since what they wrote would go too.
 */
export function forkableMessages(events: readonly ChatEventDTO[], { isRunning, reader }: { isRunning: boolean; reader: string | null }): Map<string, ForkKind> {
  const found = new Map<string, ForkKind>();
  let reply: string | null = null;
  const settle = () => {
    if (reply) found.set(reply, 'reply');
    reply = null;
  };
  for (const event of events) {
    if (event.source === 'user') {
      settle();
      if (reader !== null && event.authorMemberId && event.authorMemberId !== reader) {
        for (const [id, kind] of found) if (kind === 'edit') found.delete(id);
      }
      if (typedByPerson(event) && (reader === null || event.authorMemberId === reader)) found.set(event.id, 'edit');
    } else if (event.source === 'agent' && event.content?.trim() && !isNoMessageReply(event.content)) reply = event.id;
  }
  if (!isRunning) settle();
  return found;
}

/** Not another chat's, a schedule's or Ri's own. */
const typedByPerson = (event: ChatEventDTO) =>
  !!event.content?.trim() && !event.senderSessionId && !event.fromSchedule && !event.sentAfterRestart
  && !(event.raw as { agentCoordination?: unknown } | null)?.agentCoordination;
