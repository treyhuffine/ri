/**
 * Where on Board a message was written: on the card, or in the chat open over
 * the Board. Saved with the message (`raw.sentFrom`), so the Board trial can
 * be judged by what people do with it (docs/board-trial.md). A message sent
 * anywhere else carries nothing.
 */
export const SENT_FROM = ['board_card', 'board_chat'] as const;
export type SentFrom = (typeof SENT_FROM)[number];
