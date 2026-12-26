/**
 * How the composer sends while its chat works (docs/message-queue.md) or
 * waits out a usage limit (docs/send-later.md): the send key queues, ⌘↩
 * sends now, and Edit on a queued message brings it back into the box. In
 * Persistent the send key sends (docs/persistent-mode.md). Kept apart from
 * the composer so it's plain to test.
 */
import { HOTKEYS } from '@/constants/commands';
import { whenAt } from '@/components/chat-ui/queue/send-later-time';
import { hasGoals, parseGoalCommand } from '@/lib/goals/goal';

/**
 * While the chat works, the send key queues and ⌘↩ sends now, so the box
 * names the key it doesn't show (docs/message-queue.md). A phone has no ⌘↩:
 * Send now is on the queued message.
 */
export function queuePlaceholder(touchFirst: boolean): string {
  return touchFirst ? 'Queue a follow-up' : `Queue a follow-up, ${HOTKEYS.sendMessageNow.label} to send now`;
}

/**
 * In Persistent one turn stays open for hours, so "when this turn finishes"
 * is no time to wait for: the send key sends, and the box says the agent
 * reads it while it works.
 */
export const PERSISTENT_PLACEHOLDER = 'Send a message while it works';

/**
 * While a usage limit holds the chat, the box says when it resets and that a
 * message will wait for it.
 */
export function limitPlaceholder(engine: string, resetAt: string, now = new Date()): string {
  return `${engine} resets ${whenAt(resetAt, now)}. Your message will wait.`;
}

/**
 * A goal command Ri does itself, whatever the agent is doing: clear, pause, or
 * how the goal stands (docs/goals.md). It never reaches the agent, so it has
 * no turn or usage limit to wait for.
 */
export function doneByRi(text: string, harness: string | null): boolean {
  const kind = hasGoals(harness) ? parseGoalCommand(text)?.kind : undefined;
  return kind === 'clear' || kind === 'pause' || kind === 'show';
}

/**
 * How a message from the composer goes. While the chat works it waits in the
 * queue, unless the person sends it now. Send now goes straight into the turn
 * on a harness that takes messages mid-turn, and through the queue (which
 * stops the turn first) on one that doesn't. In Persistent the send key goes
 * straight in too, and only Queue waits for the turn. While a usage limit holds an
 * idle chat, a message waits for the reset, and Send now just sends: there's
 * no turn to stop. What Ri does itself goes at once. Otherwise it's an
 * ordinary send.
 */
export function composerSendRoute(
  { working, limited = false, queueAvailable, takesMessagesMidTurn, persistent = false, byRi = false }: {
    working: boolean;
    limited?: boolean;
    queueAvailable: boolean;
    takesMessagesMidTurn: boolean;
    /** The chat works in Persistent. */
    persistent?: boolean;
    /** Ri does it without the agent (`doneByRi`). */
    byRi?: boolean;
  },
  mode: 'auto' | 'queue' | 'now',
): 'send' | 'queue' | 'queue-and-send-now' {
  if (!queueAvailable || (byRi && mode !== 'queue')) return 'send';
  if (!working && limited) return mode === 'now' ? 'send' : 'queue';
  if (!working) return 'send';
  if (mode === 'auto' && persistent && takesMessagesMidTurn) return 'send';
  if (mode !== 'now') return 'queue';
  return takesMessagesMidTurn ? 'send' : 'queue-and-send-now';
}

type DocJSON = { type?: string; content?: unknown[] };

/** The message box's document with another's paragraphs after it, for Edit on a queued message. */
export function appendDraft(current: unknown, next: unknown): DocJSON {
  const a = (current ?? {}) as DocJSON;
  const b = (next ?? {}) as DocJSON;
  return { type: 'doc', content: [...(a.content ?? []), ...(b.content ?? [])] };
}
