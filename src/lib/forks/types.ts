/**
 * Where a forked chat came from (docs/forking-chats.md). Set when the chat is
 * made, and nothing is copied: the earlier messages are read from the chats
 * that have them, and the harness makes its own copy of the conversation when
 * the fork's first message is sent.
 */
export interface ForkedFrom {
  /** The chat it was made in. */
  sessionId: string;
  /**
   * That chat's message the fork leaves out, with everything after it. The
   * files can go back to before it. Null when nothing came after.
   */
  beforeEventId: string | null;
  /** Made to send that message again with other words. */
  edited: boolean;
  /** The messages it starts with: a chat's, up to one of its events. Null when it starts with none. */
  history: ForkHistory | null;
  /** The harness conversation to copy, and where. Null when there's nothing to copy, so it starts fresh. */
  native: ForkedConversation | null;
  /** It wasn't forked: it has what that chat said before the person changed a message there. */
  replaced?: true;
}

export interface ForkHistory {
  sessionId: string;
  throughEventId: string;
}

/** The last thing to keep in a harness's own conversation, by the ids that harness gave it. */
export interface NativeForkPoint {
  sessionId: string;
  eventId: string | null;
  messageId: string | null;
  turnId: string | null;
}

export interface ForkedConversation extends NativeForkPoint {
  /** The device that has it. */
  deviceId: string | null;
}

/**
 * A chat went back to just before one of its messages, which the person
 * changed (docs/forking-chats.md, "Changing a message"). Its next message
 * starts a copy of the conversation that ends there. Kept afterwards, since
 * that copy's saved history has the earlier messages too.
 */
export interface RewoundTo {
  at: string;
  /** Null when nothing comes before the message, so the conversation starts fresh. */
  native: ForkedConversation | null;
}

/** Saved with a message the person changed (`raw.edited`). */
export interface EditedMessage {
  /** The closed chat with the message as it was, and everything that came after it. None for a fork's first message, sent in place of one it starts with. */
  version?: string;
  /** Messages right before it that the agent never answered. They're still in the chat but not in the copy, so they go along with this one. */
  unanswered?: string[];
}
