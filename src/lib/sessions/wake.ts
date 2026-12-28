/**
 * Tell a waiting chat something happened, as a new turn: an account got
 * connected, or the person handed the browser back. Nothing here writes the
 * transcript. The caller has already recorded what the person should see.
 */
import { getChatSessionWithExecution, preserveSystemContext } from '@/lib/db/queries';
import * as executor from '@/lib/executor/adapter';
import { healthCheckSession } from '@/lib/executor/health';
import { isImportMirror } from '@/lib/import/mirror';
import { dispatchSessionTurn } from './deliver';

/** How long a woken agent may wait for its running turn to end before the note goes in anyway. */
const IDLE_WAIT_MS = 10 * 60_000;
const IDLE_POLL_MS = 2_000;

/** The chat, when it can still take a message. */
export function deliverableChat(sessionId: string) {
  const session = getChatSessionWithExecution(sessionId);
  if (!session || session.status === 'archived' || isImportMirror(session)) return null;
  return session;
}

/**
 * If the chat's turn is still running, wait for it to end (bounded), so a
 * `reload` doesn't cut the turn off and the note starts a turn of its own.
 */
export function wakeChat(sessionId: string, note: string, opts: { reload?: boolean } = {}): void {
  let preserved = false;
  const preserveNote = () => {
    if (preserved) return;
    preserved = true;
    preserveSystemContext(sessionId, note, note);
  };
  const go = async () => {
    const session = deliverableChat(sessionId);
    if (!session) return;
    if (opts.reload) await executor.recycleWhenIdle(sessionId);
    if (executor.hasUnconfirmedClose(sessionId)) {
      // Keep the complete note visible and durable. Do not silently lose it
      // in a refused fire-and-forget dispatch, or replay it later as
      // unexpected work after Restart.
      preserveNote();
      return;
    }
    try {
      await healthCheckSession(sessionId, { redispatchOrphans: false });
    } catch (err) {
      console.error(`[sessions] pre-dispatch health check failed for ${sessionId}:`, err);
    }
    dispatchSessionTurn(sessionId, session.executionId ?? null, note, { onFailure: preserveNote });
  };
  const started = Date.now();
  const tick = () => {
    if (executor.hasUnconfirmedClose(sessionId) || !executor.isRunning(sessionId) || Date.now() - started > IDLE_WAIT_MS) {
      void go().catch((err) => { preserveNote(); console.error(`[sessions] waking ${sessionId} failed:`, err); });
      return;
    }
    setTimeout(tick, IDLE_POLL_MS);
  };
  tick();
}
