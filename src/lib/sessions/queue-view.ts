/**
 * What every screen showing a chat sees of its queue and of a usage-limit
 * wait (docs/message-queue.md, docs/send-later.md), and how it's published.
 *
 * Light on purpose, like `message-queue-state.ts`: `executor/apply.ts` reaches
 * this through `chat-limit.ts` as turns end, so it must never load the send
 * path (`message-queue.ts`, `send-message.ts`).
 */
import type { Attachment, QueuedMessageRecord } from '@/db/types';
import * as q from '@/lib/db/queries';
import type { HarnessId } from '@/lib/harness/registry';
import { publishMessageQueue } from '@/lib/realtime/bus';
import type { ChatLimitState } from './chat-limit-state';

/** Ri's message when a usage limit's wait ends. */
export const CONTINUE_MESSAGE = 'Continue where you left off.';
/** Ri's own message to a chat Update now ended. The agent can't tell that what it left running is gone. */
export const CONTINUE_AFTER_UPDATE_MESSAGE = 'Continue where you left off. Updating Ri ended your turn, along with any subagents and commands you had running. If you were waiting for an answer, ask again.';

/** Limit stops in a row after which Ri stops queueing the Continue on its own. */
export const MAX_LIMIT_STOPS = 3;

/** How long after a reported reset the Continue goes, so the window has really opened. */
export const LIMIT_RESUME_DELAY_MS = 60_000;

/** What a screen shows of a queued message. */
export interface QueuedMessageView {
  id: string;
  content: string;
  attachments: Attachment[];
  /** The composer's document, for Edit. */
  draft: Record<string, unknown> | null;
  createdAt: string;
  /** When the home sends it. Null for a message queued behind the turn. */
  sendAt: string | null;
  /** Ri wrote it: the usage limit's Continue. */
  automatic: boolean;
  /** It waits out the chat's usage limit, so a finished turn frees it. */
  waitsForLimit: boolean;
}

export function queuedMessageView(message: QueuedMessageRecord): QueuedMessageView {
  return {
    id: message.id,
    content: message.content,
    attachments: message.attachments,
    draft: message.draft ?? null,
    createdAt: message.createdAt,
    sendAt: message.sendAt ?? null,
    automatic: message.automatic === true,
    waitsForLimit: !!message.limitEventId,
  };
}

/** The usage limit a chat is waiting out, as its limit line and message box show it. */
export interface ChatLimitView {
  /** The `rate_limit` row that stopped the turn: the line with the controls. */
  eventId: string;
  harness: HarnessId;
  /** When the limit resets, as the provider said. Null when it didn't. */
  resetAt: string | null;
  /** When the Continue goes for it: a minute after the reset. */
  resumeAt: string | null;
  /** "5-hour limit", "weekly limit". Null when the provider didn't say which. */
  limit: string | null;
  /** Limit stops in a row. */
  stops: number;
  /** Ri queues the Continue on its own: false after `MAX_LIMIT_STOPS` in a row. */
  retrying: boolean;
  /** Whether Ri continues this chat on its own: the checkbox's choice for this wait, else the Settings default. */
  autoContinue: boolean;
}

/** A minute after the limit's reset, or null when the provider didn't say. */
export function limitResumeAt(state: Pick<ChatLimitState, 'resetAt'>): string | null {
  const reset = state.resetAt ? Date.parse(state.resetAt) : NaN;
  return Number.isFinite(reset) ? new Date(reset + LIMIT_RESUME_DELAY_MS).toISOString() : null;
}

/** Whether a usage-limit stop queues the Continue on its own, unless a chat's checkbox says otherwise (Settings). */
export function limitAutoContinueDefault(): boolean {
  return q.getUserState()?.limitAutoContinue ?? true;
}

export function chatLimitView(chatSessionId: string, state = q.getChatLimitState(chatSessionId)): ChatLimitView | null {
  if (!state) return null;
  const chat = q.getChatSession(chatSessionId);
  if (!chat) return null;
  return {
    eventId: state.eventId,
    harness: chat.harness,
    resetAt: state.resetAt,
    resumeAt: limitResumeAt(state),
    limit: state.limit,
    stops: state.stops,
    retrying: state.stops < MAX_LIMIT_STOPS,
    autoContinue: state.autoContinue ?? limitAutoContinueDefault(),
  };
}

export interface QueueSnapshot {
  messages: QueuedMessageView[];
  limit: ChatLimitView | null;
}

export function queueSnapshot(chatSessionId: string): QueueSnapshot {
  return {
    messages: q.listQueuedMessages(chatSessionId).map(queuedMessageView),
    limit: chatLimitView(chatSessionId),
  };
}

/** Tell every screen showing the chat what its queue holds now, and any limit it waits out. */
export function publishQueue(chatSessionId: string): void {
  const snapshot = queueSnapshot(chatSessionId);
  publishMessageQueue(chatSessionId, snapshot.messages, snapshot.limit);
}
