/**
 * In-process pub/sub for session-scoped realtime fan-out.
 *
 * The executor, queries.ts, and any route handler that mutates a chat
 * session's timeline publishes here; SSE endpoints subscribe. One Node
 * process, one bus — Next.js's executor and API routes share memory, so
 * no Redis / NOTIFY / cross-process plumbing is needed at this scale.
 *
 * State lives on `globalThis` under a Symbol key so it survives Next.js
 * HMR reloads in dev (same pattern as `executor/adapter.ts`'s session
 * cache). Subscribers added before a reload would otherwise leak; this
 * way the second instance reuses the live set.
 *
 * Channels are strings. Per-session channels use `session:<id>`; future
 * cross-cutting channels will namespace similarly. No globbing.
 */
import type { ChatEventRecord } from '@/db/types';
import type { PendingInput } from '@/lib/runner/pending';

/** A record people see in more than one window at once (docs/multi-window.md). */
export type LiveEntity = 'task' | 'note' | 'area' | 'stream' | 'deck' | 'scratchpad' | 'execution_scratchpad';

/**
 * Lightweight cross-session signal for rail-facing state. The detailed
 * payload stays on the per-session channel. Dashboard listeners only need to
 * know that their authoritative rail snapshot is stale.
 */
export type GlobalSessionStreamMessage =
  | {
      kind: 'session_updated';
      sessionId: string;
      executionId?: string | null;
      reason: 'outcome' | 'runtime' | 'background_task' | 'pending_input' | 'reconcile' | 'delivery' | 'transfer' | 'title' | 'lifecycle';
    }
  /**
   * A device's worker connected, dropped, or reported a new state (awake,
   * asleep, stopped): what executions there say about it changes (P3.2).
   */
  | { kind: 'device_updated'; deviceId: string }
  /**
   * A record was written or deleted, by anyone: another window, an agent, the
   * CLI. It names the record and carries none of it, so each window reads
   * again only what it shows. Never sent to a team's pages.
   */
  | { kind: 'entity_updated'; entity: LiveEntity; id: string }
  | { kind: 'rate_limits_updated' }
  | { kind: 'model_favorites_updated' }
  | { kind: 'harness_models_updated'; harness: import('@/lib/harness/registry').HarnessId };

/** Payload variants carried by the in-process realtime bus. */
export type SessionStreamMessage =
  | { kind: 'title_changed' }
  /** Something the chat's own row says changed: its goal, or its level (docs/goals.md). */
  | { kind: 'session_changed' }
  /** A review of this chat's work by another agent started or ended. */
  | { kind: 'review_changed' }
  | { kind: 'chat_event'; event: ChatEventRecord }
  | { kind: 'runtime'; running: boolean }
  | { kind: 'background_tasks'; active: boolean; taskIds: string[] }
  | { kind: 'pending_input'; pending: PendingInput[] }
  /**
   * Ids of this chat's integration approvals still waiting on the user (see
   * integrations/approval.ts). Last-write-wins, replayed in full on connect, so
   * an approval card only offers buttons while its request is actually live.
   */
  | { kind: 'integration_approvals'; pending: string[] }
  /**
   * Reconcile lifecycle. Server-side replay of Claude's on-disk JSONL
   * runs in the background; `started` lets the UI show a "Syncing…"
   * affordance, `done` clears it. The replay itself emits regular
   * `chat_event` frames as rows land — this variant just brackets them.
   */
  | { kind: 'reconcile'; status: 'started' | 'done'; replayed?: number }
  /**
   * Where a message sent to a device elsewhere stands (P3.2): waiting,
   * on its way, delivered, not delivered, or uncertain. Its shape is the
   * delivery module's (`src/lib/workers/delivery.ts`).
   */
  | { kind: 'delivery'; eventId: string; delivery: unknown }
  /** Where a Continue here stands (P4.2), as `src/lib/transfer/view.ts` shows it. */
  | { kind: 'transfer'; transfer: unknown }
  /** The chat's queue of messages waiting for their turn (docs/message-queue.md), in full. */
  | { kind: 'queue'; messages: unknown[]; limit: unknown }
  /** Its work finished and closed the checklist, so what Progress shows changed. */
  | { kind: 'plan_closed' }
  /** What a turn changed in the chat's folders is known now, or a restore moved on. Read again. */
  | { kind: 'turn_changes' }
  /** The person changed a message (forks/edit.ts). The chat's messages from `fromId` on left it, and `messageId` took their place. Null when it had none of its own yet. */
  | { kind: 'messages_replaced'; messageId: string; fromId: string | null }
  | GlobalSessionStreamMessage;

type Listener = (message: SessionStreamMessage) => void;

interface BusState {
  channels: Map<string, Set<Listener>>;
}

const STATE_KEY = Symbol.for('@ri/realtime-bus-state');
const globalRef = globalThis as unknown as { [STATE_KEY]?: BusState };

if (!globalRef[STATE_KEY]) {
  globalRef[STATE_KEY] = { channels: new Map() };
}

const state = globalRef[STATE_KEY]!;

export function publish(channel: string, message: SessionStreamMessage): void {
  const listeners = state.channels.get(channel);
  if (!listeners || listeners.size === 0) return;
  for (const listener of listeners) {
    try {
      listener(message);
    } catch (err) {
      console.error(`[realtime-bus] listener threw on channel ${channel}:`, err);
    }
  }
}

export function subscribe(channel: string, listener: Listener): () => void {
  let listeners = state.channels.get(channel);
  if (!listeners) {
    listeners = new Set();
    state.channels.set(channel, listeners);
  }
  listeners.add(listener);
  return () => {
    const set = state.channels.get(channel);
    if (!set) return;
    set.delete(listener);
    if (set.size === 0) state.channels.delete(channel);
  };
}

/** Channel name for a specific chat session's stream. */
export function sessionChannel(sessionId: string): string {
  return `session:${sessionId}`;
}

/** Dashboard-wide lifecycle channel used to refresh background sessions. */
export const globalSessionChannel = 'sessions:all';

function publishGlobal(message: GlobalSessionStreamMessage): void {
  publish(globalSessionChannel, message);
}

export function publishDeviceUpdated(deviceId: string): void {
  publishGlobal({ kind: 'device_updated', deviceId });
}

export function publishEntityUpdated(entity: LiveEntity, id: string): void {
  publishGlobal({ kind: 'entity_updated', entity, id });
}

/** A transfer moved on (P4.2): each of its chats hears it, and every screen refreshes where the work is. */
export function publishTransfer(chatSessionIds: string[], transfer: unknown): void {
  for (const sessionId of chatSessionIds) {
    publish(sessionChannel(sessionId), { kind: 'transfer', transfer });
    publishGlobal({ kind: 'session_updated', sessionId, reason: 'transfer' });
  }
}

/**
 * Convenience helper. Used by the queries.ts insert path and the
 * messages route's direct user-event write. Keeping the channel
 * derivation here means callers don't have to remember the prefix.
 */
export function publishChatEvent(event: ChatEventRecord): void {
  publish(sessionChannel(event.sessionId), { kind: 'chat_event', event });
  // Root results and detached background outcomes are durable review boundaries.
  // Agent/tool activity can be very frequent, and runtime edges already cover
  // live bucket changes.
  if (event.source === 'result' || event.source === 'background_task') {
    publishGlobal({ kind: 'session_updated', sessionId: event.sessionId, reason: 'outcome' });
  }
}

export function publishRuntime(sessionId: string, running: boolean): void {
  publish(sessionChannel(sessionId), { kind: 'runtime', running });
  publishGlobal({ kind: 'session_updated', sessionId, reason: 'runtime' });
}

/** A chat's goal or level changed, so a screen showing it reads the chat again. */
export function publishSessionChanged(sessionId: string): void {
  publish(sessionChannel(sessionId), { kind: 'session_changed' });
}

/** A review of a chat's work started or ended: its card, and the chat's state in every list. */
export function publishReviewChanged(sessionId: string): void {
  publish(sessionChannel(sessionId), { kind: 'review_changed' });
  publishGlobal({ kind: 'session_updated', sessionId, reason: 'outcome' });
}

/** A chat's work finished and closed its checklist (sessions/plan-close.ts). */
export function publishPlanClosed(sessionId: string): void {
  publish(sessionChannel(sessionId), { kind: 'plan_closed' });
}

/** A turn's changes or a restore of this chat changed (lib/turn-changes). */
export function publishTurnChanges(sessionId: string): void {
  publish(sessionChannel(sessionId), { kind: 'turn_changes' });
}

/** The person changed a message: every screen showing the chat drops what it replaced. */
export function publishMessagesReplaced(sessionId: string, messageId: string, fromId: string | null): void {
  publish(sessionChannel(sessionId), { kind: 'messages_replaced', messageId, fromId });
}

/** A chat's queue changed: every screen showing the chat gets the whole queue. */
export function publishMessageQueue(sessionId: string, messages: unknown[], limit: unknown = null): void {
  publish(sessionChannel(sessionId), { kind: 'queue', messages, limit });
}

/** Publish the authoritative per-session background state and refresh the rail. */
export function publishBackgroundTaskActivity(
  sessionId: string,
  active: boolean,
  taskIds: string[],
): void {
  publish(sessionChannel(sessionId), { kind: 'background_tasks', active, taskIds });
  publishGlobal({ kind: 'session_updated', sessionId, reason: 'background_task' });
}

export function publishPendingInput(sessionId: string, pending: PendingInput[]): void {
  publish(sessionChannel(sessionId), { kind: 'pending_input', pending });
  publishGlobal({ kind: 'session_updated', sessionId, reason: 'pending_input' });
}

export function publishIntegrationApprovals(sessionId: string, pending: string[]): void {
  publish(sessionChannel(sessionId), { kind: 'integration_approvals', pending });
}

export function publishDelivery(sessionId: string, eventId: string, delivery: unknown): void {
  publish(sessionChannel(sessionId), { kind: 'delivery', eventId, delivery });
  publishGlobal({ kind: 'session_updated', sessionId, reason: 'delivery' });
}

export function publishReconcileStarted(sessionId: string): void {
  publish(sessionChannel(sessionId), { kind: 'reconcile', status: 'started' });
}

export function publishReconcileDone(sessionId: string, replayed: number): void {
  publish(sessionChannel(sessionId), { kind: 'reconcile', status: 'done', replayed });
  if (replayed > 0) {
    publishGlobal({ kind: 'session_updated', sessionId, reason: 'reconcile' });
  }
}

/**
 * A chat was archived or reopened, from anywhere: a button, an agent's
 * `archive_execution`, a quiet heartbeat chat, another device. Screens that
 * show its state (a returned result's card, the rail) refresh it. With an
 * execution id, its sibling chats changed with it.
 */
export function publishSessionLifecycle(sessionId: string, executionId?: string | null): void {
  publishGlobal({ kind: 'session_updated', sessionId, reason: 'lifecycle', ...(executionId ? { executionId } : {}) });
}

/** Metadata refresh without adding a conversational event. */
export function publishSessionTitle(sessionId: string, executionId?: string | null): void {
  publish(sessionChannel(sessionId), { kind: 'title_changed' });
  publishGlobal({ kind: 'session_updated', sessionId, reason: 'title', ...(executionId !== undefined ? { executionId } : {}) });
}
