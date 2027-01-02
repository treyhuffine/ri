/**
 * What a session's stream carries (the per-session route, and the page
 * stream): on open, the chat events missed since `lastEventId`; then every
 * chat event, runtime, background task, pending input, integration approval,
 * reconcile, delivery, transfer and queue change as it's published; and the current ephemeral state as
 * a seed, then `ready`. Returns the unsubscribe.
 *
 * Subscribed before the replay, so an event published during it still
 * arrives as a live frame; the client dedups chat events on id, and keeps
 * the newest revision of a part.
 *
 * `ready` says whether what was missed was replayed in full (`resumed`):
 * only when all of it fits in one replay, parts revised in place included
 * (found by `revisedSince`, the newest change the client saw). Otherwise
 * nothing is replayed, and the client reads the transcript afresh (P3
 * re-check). Either way `position` is where the transcript stands now, for
 * the client to resume from next time.
 */

import { toChatEventDTO } from '@/lib/api/dto/chat-event';
import { subscribe, sessionChannel, type SessionStreamMessage } from '@/lib/realtime/bus';
import { chatEventsPosition, chatTurnState, listChatEventsToResume } from '@/lib/db/queries';
import * as executor from '@/lib/executor/adapter';
import { listForSession as listPendingForSession } from '@/lib/executor/live-state';
import { listPendingApprovals } from '@/lib/integrations/approval';
import type { ChatEventRecord } from '@/db/types';

export type FeedEmit = (event: string, data: unknown, id?: string) => void;

export function openSessionFeed(
  sessionId: string,
  lastEventId: string | null,
  emit: FeedEmit,
  options: { revisedSince?: string | null; projectEvent?: (event: ChatEventRecord) => ReturnType<typeof toChatEventDTO> | null } = {},
): () => void {
  // Both the live publish and the resume replay funnel through here, so the
  // projection applies to each. It has to match the GET /events route
  // exactly (lib/api/dto/chat-event).
  const writeChatEvent = (event: ChatEventRecord) => {
    const projected = options.projectEvent ? options.projectEvent(event) : toChatEventDTO(event);
    if (projected) emit('chat_event', projected, event.id);
  };

  const unsubscribe = subscribe(sessionChannel(sessionId), (message: SessionStreamMessage) => {
    switch (message.kind) {
      case 'chat_event': writeChatEvent(message.event); break;
      case 'title_changed': emit('title_changed', {}); break;
      case 'session_changed': emit('session_changed', {}); break;
      case 'review_changed': emit('review_changed', {}); break;
      case 'runtime': emit('runtime', chatTurnState(sessionId, message.running)); break;
      case 'background_tasks': emit('background_tasks', { active: message.active, taskIds: message.taskIds }); break;
      case 'pending_input': emit('pending_input', { pending: message.pending }); break;
      case 'integration_approvals': emit('integration_approvals', { pending: message.pending }); break;
      case 'reconcile': emit('reconcile', { status: message.status, replayed: message.replayed }); break;
      case 'delivery': emit('delivery', { eventId: message.eventId, delivery: message.delivery }); break;
      case 'transfer': emit('transfer', { transfer: message.transfer }); break;
      case 'queue': emit('queue', { messages: message.messages, limit: message.limit }); break;
      case 'plan_closed': emit('plan_closed', {}); break;
      case 'turn_changes': emit('turn_changes', {}); break;
      case 'messages_replaced': emit('messages_replaced', { messageId: message.messageId, fromId: message.fromId }); break;
      case 'session_updated': break;
      case 'device_updated': break;
    }
  });

  // Resume replay: all of what was missed, or nothing and the client reads
  // the transcript afresh.
  let resumed = false;
  if (lastEventId) {
    try {
      const missed = listChatEventsToResume(sessionId, lastEventId, options.revisedSince ?? null);
      for (const row of missed.rows) writeChatEvent(row);
      resumed = missed.complete;
    } catch (err) {
      console.error(`[session feed ${sessionId}] resume failed:`, err);
    }
  }

  // Seed the same snapshot an idle edge would deliver, including after reconnect.
  emit('runtime', chatTurnState(sessionId, executor.isRunning(sessionId)));
  emit('background_tasks', { active: executor.hasBackgroundTasks(sessionId), taskIds: executor.listBackgroundTaskIds(sessionId) });
  emit('pending_input', { pending: listPendingForSession(sessionId) });
  // Live integration approval ids: approval cards offer buttons only for these.
  emit('integration_approvals', { pending: listPendingApprovals({ sessionId }).map((p) => p.id) });
  emit('ready', { sessionId, resumed, position: chatEventsPosition(sessionId) });
  return unsubscribe;
}
