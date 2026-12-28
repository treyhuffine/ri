/**
 * A person's saved message as their chat's agent gets it. A fresh send and
 * recovery sending one again (`executor/health.ts`) both come through here,
 * so the agent reads the same thing either way.
 */
import type { ChatEventRecord, WorkerCommandActor } from '@/db/types';
import { parseSkillReferences } from '@/lib/agent-skills/parse-invocation';
import { expandMarkers } from '@/lib/attachments/expand-markers';
import { sharedScratchpadFor } from '@/lib/db/queries';
import { expandEntityMarkers } from '@/lib/entity-refs/expand-markers';
import type { DispatchOptions } from '@/lib/executor/adapter';
import { goalMessage } from '@/lib/goals/goal-command';
import { withSenderLabel } from './sender';

export interface MessageForAgent {
  /** Its files and references written out, for naming the chat. */
  text: string;
  /** The same, labeled with the chat that sent it when one did. */
  labeled: string;
  options: Pick<DispatchOptions, 'goal' | 'selectedSkillNames' | 'attachments'>;
}

/**
 * Null when there's nothing to send: a goal command Ri has done itself
 * (docs/goals.md).
 *
 * Markers expand in two passes. References (task, note, scratchpad) become
 * inline `<task>` / `<note>` / `<scratchpad>` tags, with the scratchpad copy
 * the message was sent with (docs/scratchpad.md). Then files: the ones the
 * agent can't read itself become `<attachment>` text, and the rest stay
 * markers, which dispatch turns into paths on the device the chat runs on.
 */
export async function messageForAgent(message: ChatEventRecord, actor: WorkerCommandActor): Promise<MessageForAgent | null> {
  const toSend = await goalMessage(message, actor);
  if (!toSend) return null;
  const attachments = message.attachments ?? [];
  const text = await expandMarkers(expandEntityMarkers(toSend.content, sharedScratchpadFor(message.id)), attachments);
  return {
    text,
    labeled: withSenderLabel(text, message.senderSessionId),
    options: {
      attachments,
      selectedSkillNames: parseSkillReferences(toSend.content).map(({ name }) => name),
      goal: toSend.goal === 'message' ? { objective: text } : toSend.goal,
    },
  };
}
