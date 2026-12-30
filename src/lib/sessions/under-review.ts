/**
 * Chats whose finished work another agent is reviewing. The reviewer never
 * shows as a chat (docs/durable-results-spec.md), so everything that lists or
 * counts chats reads the review off the chat that did the work: Working while
 * the reviewer reads, waiting on you when it asks something. How it ends goes
 * back to the chat that asked, or is a new reply there (`noteReviewOnChat`),
 * so nothing about a review needs a list of its own.
 */
import { listChatsUnderReview } from '@/lib/db/queries';
import { isSessionUnread } from '@/lib/utils/session-sort';
import type { ChatTurnStatus } from './turn-status';

export interface ReviewedChats {
  /** Chats whose reviewer is waiting on you, with the reviewer's session, which holds the question. */
  asking: Map<string, string>;
  /** Every chat with a review queued or running, the ones above included. */
  underReview: string[];
  /** The ones whose handoff puts a decision to you. */
  deciding: Set<string>;
}

export function reviewedChats(pending: ReadonlySet<string>): ReviewedChats {
  const rows = listChatsUnderReview();
  return {
    asking: new Map(rows.flatMap(({ chatId, reviewerSessionId }) =>
      (reviewerSessionId && pending.has(reviewerSessionId) ? [[chatId, reviewerSessionId] as const] : []))),
    underReview: [...new Set(rows.map((row) => row.chatId))],
    deciding: new Set(rows.flatMap((row) => (row.asksDecision ? [row.chatId] : []))),
  };
}

/**
 * Whether a review shows its chat as Working. Not while the chat asks for you,
 * on its status line or as its handoff's decision (`deciding`), and you haven't
 * seen it: that stays in Unread. Once you have, the review is what's going on.
 */
export function reviewShowsWorking(chat: (Parameters<typeof isSessionUnread>[0] & { turnStatus?: ChatTurnStatus | null }) | undefined, deciding: boolean): boolean {
  return !(chat && (deciding || chat.turnStatus?.needsYou) && isSessionUnread(chat));
}
