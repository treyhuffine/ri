/**
 * Where a forked chat came from (docs/forking-chats.md). Set once, when the
 * chat is made, and nothing is copied: the earlier messages are read from the
 * chats that have them, and the harness makes its own copy of the
 * conversation when the fork's first message is sent.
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
