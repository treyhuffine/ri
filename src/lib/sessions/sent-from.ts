/**
 * Where on Home a message was written: on a Board card, in the chat open over
 * the Board, or on the deck. Saved with the message (`raw.sentFrom`), so the
 * trial can be judged by what people do with it (docs/home-tabs.md). A message
 * sent anywhere else carries nothing.
 */
export const SENT_FROM = ['board_card', 'board_chat', 'deck_card'] as const;
export type SentFrom = (typeof SENT_FROM)[number];
