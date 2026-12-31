/**
 * What's on the deck: the person's own tasks, and chats waiting on them, in
 * one order (docs/deck-chats.md). Chats show only with Three tabs on, so
 * anything that reads a deck says which of the two it means.
 */
import type { DeckEntry } from '@/db/types';

/** For a saved entry and for the card drawn from it alike. */
type ChatOf<T> = Extract<T, { chatId: string }>;

export function isDeckChat<T extends object>(entry: T): entry is ChatOf<T> {
  return 'chatId' in entry;
}

/** The tasks among them, in order. */
export function deckTasks<T extends object>(entries: readonly T[]): Exclude<T, ChatOf<T>>[] {
  return entries.filter((entry): entry is Exclude<T, ChatOf<T>> => !isDeckChat(entry));
}

/**
 * A deck saved by someone who was only shown its tasks: an outside agent. Its
 * chats stay, each at the place it had.
 */
export function withChatsKept(before: readonly DeckEntry[], tasks: readonly DeckEntry[]): DeckEntry[] {
  const next = [...tasks];
  before.forEach((entry, at) => { if (isDeckChat(entry)) next.splice(at, 0, entry); });
  return next;
}
