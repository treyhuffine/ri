/**
 * Changing a message, in this window (docs/forking-chats.md, "Changing a
 * message"). While the change is on its way it's only drawn over the chat:
 * the message in its new words, with nothing after it. What's cached stays as
 * the home has it, so a refusal has nothing to put back. Once the home has
 * made the change, what it replaced leaves the cache here as it does in every
 * other window.
 */

import { queryOptions, skipToken, type QueryClient } from '@tanstack/react-query';
import { compareTranscriptEvents, type ChatEventDTO } from '@/lib/api/dto/chat-event';
import { CHAT_PAGE_SIZE } from '@/constants/chat';
import { trpc } from '@/lib/trpc/client';
import { invalidateRailSoon } from './invalidate-rail';
import { sessionKey } from './session-keys';

export const chatEventsKey = (chatId: string | null) => ['session', chatId, 'events'] as const;
export const pendingEditKey = (chatId: string | null) => ['session', chatId, 'pending-edit'] as const;
export const chatPaginationKey = (chatId: string | null) => ['session', chatId, 'events-pagination'] as const;

/** What's known about a chat's events before the ones that are loaded. */
export interface ChatPagination {
  /** There are none. */
  exhausted: boolean;
  /** There are some, however few are loaded now: a change took the rest away. */
  more?: boolean;
}

/** A changed message the home hasn't answered for yet. */
export interface PendingEdit {
  /** The message as it was. */
  replaces: string;
  /** It's one of those a fork starts with, so everything the chat itself said goes. */
  inherited: boolean;
  /** The message as it will be. */
  row: ChatEventDTO;
}

/**
 * The change a chat is showing ahead of the home, if there is one. Only ever
 * set, never fetched: reading the chat again while the change settles would
 * otherwise bring it back just after it was cleared.
 */
export const pendingEditQuery = (chatId: string | null) => queryOptions<PendingEdit | null>({ queryKey: pendingEditKey(chatId), queryFn: skipToken, initialData: null, staleTime: Infinity });

/** A chat's events as they'll be once the change is made. */
export function withPendingEdit(events: ChatEventDTO[], edit: PendingEdit | null | undefined): ChatEventDTO[] {
  // Made already: the message is there, and what it replaced has gone.
  if (!edit || events.some((event) => event.id === edit.row.id)) return events;
  const at = edit.inherited ? 0 : events.findIndex((event) => event.id === edit.replaces);
  return [...(at < 0 ? events : events.slice(0, at)), edit.row];
}

/** What a home says when a message was changed (`messages_replaced`). */
export interface ReplacedMessages {
  messageId: string;
  /** The first of the chat's events that left it, or null when it had none. */
  fromId: string | null;
}

/** Take out what a change replaced, and ask again for everything that was read from it. */
export function dropReplaced(client: QueryClient, chatId: string, { messageId, fromId }: ReplacedMessages): void {
  const key = chatEventsKey(chatId);
  const events = client.getQueryData<ChatEventDTO[]>(key);
  // The message comes after this, so one that's here was already made room for.
  if (events && fromId && !events.some((event) => event.id === messageId)) {
    // What isn't loaded comes before what is, so then all of it goes.
    const kept = events.slice(0, Math.max(0, events.findIndex((event) => event.id === fromId)));
    client.setQueryData<ChatPagination>(chatPaginationKey(chatId), (pages) => (pages?.exhausted || events.length < CHAT_PAGE_SIZE ? pages : { exhausted: false, more: true }));
    client.setQueryData<ChatEventDTO[]>(key, kept);
  }
  void client.invalidateQueries({ queryKey: sessionKey(chatId) });
  void client.invalidateQueries({ queryKey: ['results'] });
  void client.invalidateQueries({ queryKey: trpc.forks.history.queryKey({ sessionId: chatId, limit: CHAT_PAGE_SIZE }) });
  void client.invalidateQueries({ predicate: ({ queryKey }) => queryKey[0] === 'execution' && queryKey[2] === 'chats' });
  invalidateRailSoon(client);
}

/**
 * The chat's newest page as just read, with what's cached beyond it: older
 * pages, and events that arrived since. A window that wasn't listening when a
 * message was changed still has what it replaced, and that's left out.
 */
export function mergeNewest(fresh: ChatEventDTO[], cached: ChatEventDTO[]): ChatEventDTO[] {
  const read = new Set(fresh.map((event) => event.id));
  // A page that isn't full starts with the chat's first event.
  const oldest = fresh.length < CHAT_PAGE_SIZE ? undefined : fresh[0];
  // Older pages only lead up to this one when the two meet.
  const meet = cached.some((event) => read.has(event.id));
  const changed = fresh.findLast((event) => event.earlierVersion);
  const gone = (event: ChatEventDTO) => (oldest && compareTranscriptEvents(event, oldest) < 0 ? !meet : !!changed && compareTranscriptEvents(event, changed) < 0);
  const beyond = cached.filter((event) => !read.has(event.id) && !gone(event));
  return beyond.length > 0 ? [...fresh, ...beyond].sort(compareTranscriptEvents) : fresh;
}
