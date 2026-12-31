/**
 * When the work under way started, for the timer at the end of the chat, or
 * null when nothing says (the timer then shows no number, never a wrong one).
 *
 * That's when the turn started, or the message you sent during it. Not always
 * the last thing you said: an agent carries on by itself when a subagent or a
 * timer comes back, and a long turn pushes your message off the loaded page.
 *
 * `events` are the loaded ones, oldest first, turn ends (`result`) included.
 */
export function workingSince(input: {
  events: readonly { source: string; createdAt: string }[];
  /** From the Home. Absent for a chat on a connected device. */
  runningSince: string | null | undefined;
  /** When the chat started, for one so new it has no events. */
  chatStartedAt: string;
}): string | null {
  const { events, runningSince } = input;
  if (events.length === 0) return runningSince ?? input.chatStartedAt;
  for (let i = events.length - 1; i >= 0; i--) {
    const event = events[i]!;
    if (event.source === 'result') break;
    if (event.source === 'user') return runningSince && runningSince > event.createdAt ? runningSince : event.createdAt;
  }
  return runningSince ?? null;
}
