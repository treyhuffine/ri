/**
 * Open a copy of another conversation, up to a point (docs/forking-chats.md).
 * Each harness makes the copy itself and leaves the original as it was, so
 * this only says where to stop, in that harness's own ids.
 */

import { providerConversations, type ControlResult, type ConversationTurn, type ProviderConfig, type ProviderModule } from '@agentex/agent';
import type { NativeForkPoint } from '@/lib/forks/types';
import { ExecutorError } from './errors';

interface ForkContext {
  cwd: string;
  env: Record<string, string>;
  config: ProviderConfig;
}

/** What a session is started with to be the copy. */
export interface OpenedFork {
  sessionId: string;
  extraArgs: string[];
}

const GONE = 'The saved conversation this chat goes on from is gone from this computer, so the agent can\'t pick it up. Start a new chat instead.';

function valueOf<T>(result: ControlResult<T>): T {
  if (result.status === 'ok') return result.value;
  if (result.status === 'rejected' && (result.code === 'not_found' || result.code === 'invalid_boundary')) throw new ExecutorError('invalid_state', GONE);
  throw new ExecutorError(result.status === 'unsupported' ? 'unsupported' : 'invalid_state', `Couldn't copy the conversation. ${result.reason}`);
}

/** The turn a message is in. OpenCode names messages, and its turns are what it can copy. */
const turnWith = (turns: readonly ConversationTurn[], messageId: string | null) => turns.find((turn) => messageId && turn.messageIds.includes(messageId))?.id;

export async function openFork(provider: ProviderModule, from: NativeForkPoint, ctx: ForkContext): Promise<OpenedFork> {
  // Claude Code copies as it starts: everything up to a record of its own, which can be anywhere in a turn.
  if (provider.type === 'claude') {
    // It deletes a conversation nobody used for 30 days, and then only says the session is closed.
    if (!from.eventId || (provider.transcript && !await provider.transcript.find({ sessionId: from.sessionId, cwd: ctx.cwd }))) throw new ExecutorError('invalid_state', GONE);
    return { sessionId: from.sessionId, extraArgs: ['--fork-session', '--resume-session-at', from.eventId] };
  }
  const conversations = providerConversations(provider);
  const turnId = from.turnId ?? turnWith(valueOf(await conversations.read(from.sessionId, ctx)).turns, from.messageId);
  if (!turnId) throw new ExecutorError('invalid_state', GONE);
  const { sessionId } = valueOf(await conversations.fork(from.sessionId, { kind: 'after_turn', turnId }, ctx));
  return { sessionId, extraArgs: [] };
}
