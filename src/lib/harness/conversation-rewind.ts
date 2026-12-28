/**
 * Taking a conversation back to before a turn, only where the harness itself
 * can (docs/turn-changes-and-restore.md, "The conversation").
 *
 * What's possible is read from the live session's own controls, never from a
 * harness's name, and a rewind counts only once the harness has read its
 * history back without the turn in it. A session without these controls
 * answers `unsupported`. agentex 0.0.64 has its own shape for them
 * (`sessionControls`), which this doesn't read yet, so that's every session.
 */

import type { AgentSession } from '@agentex/agent';

/** The part of agentex's `SessionControls` this needs, as its native controls contract states it. */
interface HistoryControls {
  capabilities: { revert: readonly ('before_turn' | 'before_message')[]; revertMayStopBackgroundTasks?: boolean };
  revert(boundary: { kind: 'before_turn' | 'before_message'; id: string }): Promise<
    | { status: 'ok'; value: { snapshot: { sessionId: string; entries: readonly { id: string }[] }; filesRestored: false } }
    | { status: 'unsupported'; reason: string }
    | { status: 'rejected'; code: string; reason: string }
    | { status: 'failed'; code: string; reason: string; mayHaveApplied?: boolean }
  >;
}

/** The harness's own names for a turn's start. Ri's ids mean nothing to it. */
export interface NativeBoundary {
  nativeSessionId: string | null;
  nativeTurnId: string | null;
  nativeMessageId: string | null;
}

export type RewindSupport =
  | { supported: true; stopsBackgroundTasks: boolean }
  /**
   * `harness`: it can't at all. `not_running`: it isn't running, and only a
   * live session says what it can do. `no_boundary`: the turn has no name of
   * the harness's own. `other_conversation`: that turn was in an earlier one.
   */
  | { supported: false; reason: 'harness' | 'not_running' | 'no_boundary' | 'other_conversation' };

export type ConversationOutcome =
  | { status: 'rewound'; nativeSessionId: string }
  | { status: 'unsupported'; reason: Extract<RewindSupport, { supported: false }>['reason'] }
  /** `uncertain`: it may have happened, and nobody could confirm it. */
  | { status: 'failed'; uncertain: boolean; message: string };

const controlsOf = (session: AgentSession): HistoryControls | null => {
  const controls = (session as { controls?: Partial<HistoryControls> }).controls;
  return controls?.capabilities && Array.isArray(controls.capabilities.revert) && typeof controls.revert === 'function' ? controls as HistoryControls : null;
};

function choose(session: AgentSession | undefined, boundary: NativeBoundary) {
  if (!session || session.state === 'closed') return { reason: 'not_running' as const };
  const controls = controlsOf(session);
  if (!controls || controls.capabilities.revert.length === 0) return { reason: 'harness' as const };
  if (!boundary.nativeSessionId || session.sessionId !== boundary.nativeSessionId) return { reason: 'other_conversation' as const };
  const kinds = controls.capabilities.revert;
  const at = kinds.includes('before_turn') && boundary.nativeTurnId ? { kind: 'before_turn' as const, id: boundary.nativeTurnId }
    : kinds.includes('before_message') && boundary.nativeMessageId ? { kind: 'before_message' as const, id: boundary.nativeMessageId } : null;
  return at ? { controls, at } : { reason: 'no_boundary' as const };
}

export function rewindSupport(session: AgentSession | undefined, boundary: NativeBoundary): RewindSupport {
  const chosen = choose(session, boundary);
  return 'reason' in chosen ? { supported: false, reason: chosen.reason! } : { supported: true, stopsBackgroundTasks: chosen.controls.capabilities.revertMayStopBackgroundTasks === true };
}

/** Ask the harness, once. A control operation, never a message, so the model isn't involved. */
export async function rewindConversation(session: AgentSession | undefined, boundary: NativeBoundary): Promise<ConversationOutcome> {
  const chosen = choose(session, boundary);
  if ('reason' in chosen) return { status: 'unsupported', reason: chosen.reason! };
  const { controls, at } = chosen;
  let answer: Awaited<ReturnType<HistoryControls['revert']>>;
  try {
    answer = await controls.revert(at);
  } catch (error) {
    return { status: 'failed', uncertain: true, message: error instanceof Error ? error.message.slice(0, 300) : 'The harness gave no answer.' };
  }
  if (answer.status === 'unsupported') return { status: 'unsupported', reason: 'harness' };
  if (answer.status === 'rejected') return { status: 'failed', uncertain: false, message: answer.reason.slice(0, 300) };
  if (answer.status === 'failed') return { status: 'failed', uncertain: answer.mayHaveApplied !== false, message: answer.reason.slice(0, 300) };
  const { snapshot } = answer.value;
  // Its own reading of the history decides, not that the call returned.
  if (snapshot.entries.some((entry) => entry.id === at.id)) return { status: 'failed', uncertain: false, message: 'The harness still has that turn in its history.' };
  return { status: 'rewound', nativeSessionId: snapshot.sessionId };
}
