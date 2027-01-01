/**
 * Work that waits for a chat's turn to finish, without `executor/apply.ts` importing it. apply.ts
 * calls `turnFinished` as each turn's result lands. A module that cares registers here when it
 * loads, and the home's startup loads it (src/service/startup.ts), so apply.ts's imports never lead back
 * to it.
 */
import { processState } from '@/lib/process-state';

type Listener = (chatSessionId: string) => void | Promise<void>;

const listeners = processState('sessions.turn-finished', () => new Map<string, Listener>());

/** Run `listener` after each turn that finishes normally. One per name, so loading again replaces it. */
export function onTurnFinished(name: string, listener: Listener): void {
  listeners.set(name, listener);
}

/** A chat's turn finished normally, not stopped or failed. Each listener runs on its own, and one that fails doesn't stop the rest. */
export function turnFinished(chatSessionId: string): void {
  for (const [name, listener] of listeners) {
    void Promise.resolve()
      .then(() => listener(chatSessionId))
      .catch((error) => console.warn(`[turn] ${name} failed after a turn of ${chatSessionId}:`, error));
  }
}
