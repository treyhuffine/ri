/**
 * Wire shape for a session in a *list*.
 *
 * `listRailSessions` selects every column of `chat_sessions` and every column
 * of `executions`, and feeds two surfaces: the left rail (polled every 15s)
 * and the agent-facing `list_workspace_sessions` action. Both were shipping
 * fields neither one needs.
 *
 * One of them was a credential: `executions.takeoverToken`, the bearer for
 * the retired "take over locally" routes. Continue here replaced that flow
 * (docs/homes-spec.md P4.5) and the routes are gone, but the columns stay in
 * the schema until the next baseline squash, so a token left from before is
 * still kept off the wire.
 *
 * The rest is weight: `externalTranscriptPath` is a filesystem path nothing
 * renders and was 22.8% of rail bytes, and `scratchPad` is a retired chat
 * column (the pad lives in `execution_scratchpads` now) that only ever held
 * the person's own working memory.
 *
 * This is a denylist rather than an allowlist on purpose. The rail reads a
 * wide spread of fields across several views, so enumerating what to keep
 * would be a long list that silently breaks a view the day someone adds one.
 * Naming what must not leave is both the smaller claim and the safer one.
 */

const REDACTED_EXECUTION_FIELDS = [
  'takeoverToken',
  'takeoverTokenExpiresAt',
  'externalTranscriptPath',
] as const;

// `scratchPad` on a chat is retired (the pad moved to its execution) but the
// column stays until the next baseline squash, so it stays off the wire too.
// `planClosedId` is the server's own note for Progress (sessions.planGet).
const REDACTED_SESSION_FIELDS = ['scratchPad', 'externalTranscriptPath', 'planClosedId'] as const;

type Redacted<T> = Omit<
  T,
  (typeof REDACTED_SESSION_FIELDS)[number] | (typeof REDACTED_EXECUTION_FIELDS)[number]
>;

/** Strip list-unsafe fields from one row and its nested execution. */
export function toRailSessionDTO<T extends object>(row: T): Redacted<T> {
  const out: Record<string, unknown> = { ...(row as Record<string, unknown>) };
  for (const field of REDACTED_SESSION_FIELDS) delete out[field];

  const execution = out.execution;
  if (execution && typeof execution === 'object' && !Array.isArray(execution)) {
    const exec: Record<string, unknown> = { ...(execution as Record<string, unknown>) };
    for (const field of REDACTED_EXECUTION_FIELDS) delete exec[field];
    out.execution = exec;
  }

  return out as Redacted<T>;
}

export function toRailSessionDTOs<T extends object>(rows: readonly T[]): Redacted<T>[] {
  return rows.map(toRailSessionDTO);
}
