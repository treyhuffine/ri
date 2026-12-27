/**
 * What the home does with `/goal` in a person's message (docs/goals.md).
 *
 * Setting or resuming a goal goes to the agent as a message that carries the
 * goal. The rest Ri does itself, and says so in the chat with a small line
 * (`goal_note`), so no agent is started to clear a goal.
 */
import type { ChatEventRecord, WorkerCommandActor } from '@/db/types';
import { getChatSession, insertChatEvent, lastChatEventBefore, setChatGoal, updateChatSession } from '@/lib/db/queries';
import * as executor from '@/lib/executor/adapter';
import { turnUnderWay } from '@/lib/executor/live-state';
import { getHarnessModelCatalog } from '@/lib/harness/model-discovery';
import { effortOptionsForModel, explicitHarnessSelection, type EffortOption } from '@/lib/harness/options';
import { publishSessionChanged } from '@/lib/realtime/bus';
import { dropLimitContinue } from '@/lib/sessions/chat-limit';
import {
  GOAL_MAX_CHARS,
  GOAL_NOTE_EVENT,
  GOAL_RESUME_MESSAGE,
  GOAL_TOO_LONG,
  blockedGoalLine,
  goalActive,
  goalPickedUp,
  hasGoals,
  parseGoalCommand,
  type ChatGoal,
  type GoalCommand,
} from './goal';

type Chat = NonNullable<ReturnType<typeof getChatSession>>;

/** A message on its way to the agent. */
export interface GoalMessage {
  content: string;
  /** The goal it sets. `message`: what it says is the goal. */
  goal: 'message' | { objective: string } | null;
}

export const PERSISTENT_NEEDS_IDLE = 'This model works on a goal in Persistent, which starts with a new turn. Queue this message, or stop the agent first.';

/**
 * Codex works toward a goal two ways. A model with Persistent keeps one turn
 * open for it (docs/persistent-mode.md), as Codex's own `/goal` does. The
 * others start turn after turn, and get null here. Otherwise, the level the
 * chat has now.
 */
async function levelBesidePersistent(chat: Chat): Promise<EffortOption | null> {
  if (chat.harness !== 'codex') return null;
  const catalog = await getHarnessModelCatalog(chat.harness);
  const { model, effort } = explicitHarnessSelection(chat.harness, { model: chat.model, variant: chat.modelVariant, effort: chat.effort }, catalog);
  const levels = effortOptionsForModel(chat.harness, catalog.find((option) => option.id === model) ?? null);
  return levels.some((level) => level.id === 'persistent') ? levels.find((level) => level.id === effort) ?? null : null;
}

/** Why a goal can't be set with this message, before it's saved. Null for any other message. */
export async function goalRefusal(chatSessionId: string, content: string): Promise<string | null> {
  const command = parseGoalCommand(content);
  const chat = getChatSession(chatSessionId);
  if (command?.kind !== 'set' || !chat || !hasGoals(chat.harness)) return null;
  if (command.objective.length > GOAL_MAX_CHARS) return GOAL_TOO_LONG;
  // A turn keeps the level it started with.
  return turnUnderWay(chat.id) && chat.effort !== 'persistent' && await levelBesidePersistent(chat) ? PERSISTENT_NEEDS_IDLE : null;
}

/**
 * Say what Ri did with a goal command, under it in the chat. That settles the
 * command, unless it's still on its way to the agent (`goalNoteSettles`).
 */
function note(chatSessionId: string, text: string, { onItsWay = false } = {}): null {
  insertChatEvent({ sessionId: chatSessionId, role: 'system', source: 'system', content: GOAL_NOTE_EVENT, raw: { text, ...(onItsWay ? { onItsWay } : {}) } });
  return null;
}

/**
 * The message to send for one the person saved, or null when it was a command
 * Ri has now done. Safe to run again for a message recovery sends a second time.
 */
export async function goalMessage(message: ChatEventRecord, actor: WorkerCommandActor): Promise<GoalMessage | null> {
  const content = message.content ?? '';
  const chat = getChatSession(message.sessionId);
  // Only the person sets a goal this way. Another chat's words are a message.
  if (!chat || message.senderSessionId || !hasGoals(chat.harness)) return { content, goal: null };
  let goal = chat.goal && chat.goal.status !== 'cleared' ? chat.goal : null;
  if (goal && goalActive(goal) && !turnUnderWay(chat.id)) {
    goal = goalPickedUp(goal, lastChatEventBefore(chat.id, message.createdAt));
    setChatGoal(chat.id, goal);
    publishSessionChanged(chat.id);
  }
  const command = parseGoalCommand(content);
  if (command?.kind === 'set') {
    const level = await levelBesidePersistent(chat);
    if (!level) return { content: command.objective, goal: 'message' };
    // Set on another model, the last goal would come back when Codex reopens,
    // or stand above the new work.
    if (goal) await executor.clearGoal(chat.id, actor);
    if (chat.effort !== 'persistent') {
      updateChatSession(chat.id, { effort: 'persistent', effortBeforeGoal: level.id });
      publishSessionChanged(chat.id);
      await executor.recycleForModeChange(chat.id);
      note(chat.id, `Working in Persistent. The agent keeps going, waiting when it needs to, until the goal is met. Then this chat goes back to ${level.label}.`, { onItsWay: true });
    }
    return { content: command.objective, goal: null };
  }
  if (command) return doGoalCommand(chat, goal, command.kind, actor);
  if (!goal) return { content, goal: null };
  // Asked for the person, the agent has its answer and goes on with the goal.
  // Codex wouldn't by itself. Something they wrote before it asked, queued or
  // for later, is no answer. Ri's Continue after a usage limit goes on too.
  const raw = message.raw as { limitContinue?: unknown; writtenAt?: unknown } | null;
  const writtenAt = typeof raw?.writtenAt === 'string' ? raw.writtenAt : message.createdAt;
  const answers = goal.blockedReason === 'needs_input' && Date.parse(writtenAt) >= Date.parse(goal.statusAt);
  if (goal.status === 'blocked' && (answers || (raw?.limitContinue === true && goal.blockedReason === 'usage_limit'))) {
    return { content, goal: { objective: goal.objective } };
  }
  // Met, and the person has moved on.
  if (goal.status === 'met') {
    setChatGoal(chat.id, null);
    publishSessionChanged(chat.id);
  }
  return { content, goal: null };
}

async function doGoalCommand(chat: Chat, goal: ChatGoal | null, kind: Exclude<GoalCommand['kind'], 'set'>, actor: WorkerCommandActor): Promise<GoalMessage | null> {
  if (!goal) {
    if (kind === 'show' || chat.effort !== 'persistent') return note(chat.id, "No goal set. Write /goal and what the agent should work toward until it's done.");
    return note(chat.id, turnUnderWay(chat.id)
      ? 'In Persistent the work is one long turn, with no goal to change. Stop the agent to end it.'
      : 'This chat has no goal. To leave Persistent, pick another level in the model menu.');
  }
  switch (kind) {
    case 'clear':
      await executor.clearGoal(chat.id, actor);
      return note(chat.id, 'Goal cleared.');
    case 'pause':
      if (!goalActive(goal)) return note(chat.id, `The agent isn't working on the goal. ${standing(chat.id, goal)}`);
      // With no agent open there is nothing to stop, only the goal to hold.
      if (turnUnderWay(chat.id)) await executor.abort(chat.id, actor);
      else { setChatGoal(chat.id, { ...goal, status: 'paused' }); publishSessionChanged(chat.id); }
      // Waiting out a usage limit, Ri's Continue would have the agent back at work.
      dropLimitContinue(chat.id);
      return note(chat.id, 'Goal paused.');
    case 'resume':
      if (goal.status === 'met') return note(chat.id, 'The goal is met. Set a new one with /goal.');
      if (goalActive(goal) && turnUnderWay(chat.id)) return note(chat.id, 'The agent is already working on the goal.');
      return { content: GOAL_RESUME_MESSAGE, goal: { objective: goal.objective } };
    case 'show':
      return note(chat.id, `Goal: ${goal.typed ?? goal.objective}\n${standing(chat.id, goal)}`);
  }
}

function standing(chatSessionId: string, goal: ChatGoal): string {
  const status = goal.status === 'active' ? (turnUnderWay(chatSessionId) ? 'Working on it.' : 'The agent stopped before it was met.')
    : goal.status === 'paused' ? 'Paused.'
    : goal.status === 'met' ? 'Met.'
    : `${blockedGoalLine(goal)}.`;
  return goal.reason ? `${status} ${goal.reason}` : status;
}
