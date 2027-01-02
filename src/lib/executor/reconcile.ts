/**
 * Transcript reconciliation: keep `chat_events` in sync with the
 * provider's durable on-disk JSONL after server crashes, missed live
 * events, or sleep/disconnect gaps.
 *
 * The shape is the same for both providers — drift check via
 * `peek(size)`, replay via `read(fromOffset)`, checkpoint the offset
 * back onto the chat_session row — but the data types diverge:
 *
 *   - Claude yields `StreamEvent`s. Wire-level uuids land in
 *     `externalEventId` (see `parseStreamEvent`), so the partial
 *     unique index makes replay-vs-live collisions a no-op. Reconcile
 *     is safe to run even while a turn is mid-flight.
 *
 *   - Codex yields `CodexTranscriptLine`s in a different vocabulary
 *     from the live stream, under different synthetic ids, so the
 *     index can't dedup replay against live. Two guards instead: we
 *     only reconcile while the executor's `isRunning` flag is false
 *     (the live stream owns an active turn), and every replayed line
 *     goes through `createCodexReplayFilter`, which drops turns the
 *     live stream already wrote. Without that filter, every turn
 *     replayed a second time on the next send or session open.
 *
 * Drift detection is a single `fs.stat`. First-ever reconcile per
 * session initializes the cursor at the current head without
 * replaying, so pre-reconcile-era rows aren't duplicated.
 */

import {
  // Claude
  getClaudeTranscriptPath,
  peekClaudeTranscript,
  readClaudeTranscript,
  type ClaudeTranscriptLocation,
  // Codex
  getCodexTranscriptPath,
  peekCodexTranscript,
  readCodexTranscript,
  type CodexTranscriptLocation,
  createSessionRecord,
  getProvider,
  type HistoryCheckpoint,
} from '@agentex/agent';
import {
  getChatSessionWithExecution,
  updateChatSession,
  listReconcilableSessions,
  listStuckBootstrapExecutions,
  recordExecutionSetupError,
  getExternalSessionImportForChat,
  listChatEventIdentities,
  getChatSession,
  listRecentChatEvents,
  markSessionUnread,
  failRunsEndedByUpdate,
  chatPlacement,
} from '@/lib/db/queries';
import { isImportMirror } from '@/lib/import/mirror';
import {
  publishReconcileStarted,
  publishReconcileDone,
} from '@/lib/realtime/bus';
import type { ChatSessionRecord, ChatSessionWithExecution } from '@/db/types';
import { persistStreamEvent, resolveCwd, isRunning } from './adapter';
import { localEventWriter, type EventWriter } from './event-writer';
import { codexLiveCoverage, createCodexReplayFilter, mapCodexLineToInput } from './codex-on-disk';
import { runtimeContextForHarness } from '@/lib/harness/runtime';

export interface ReconcileResult {
  /** Whether the on-disk transcript was ahead of our chat_events. */
  drift: boolean;
  /** Number of new events appended to chat_events during this call. */
  replayed: number;
  /**
   * Set when the replay itself failed. The events we did get are still
   * committed and the cursor still advanced, so this isn't fatal — but a
   * user-initiated Resync needs to say so rather than report success.
   */
  error?: string;
  /**
   * Why we no-op'd, if applicable. `'no_transcript'` is a normal state
   * (the provider hasn't written a file yet); `'unsupported_provider'`
   * applies to harnesses without an agentex transcript reader;
   * `'no_cwd'` means the chat_session row doesn't have enough info to
   * locate the transcript; `'running'` means we deferred to the live
   * stream for a Codex session that's currently mid-turn;
   * `'in_flight'` means another reconcile for this session was already
   * running and we returned without starting a second one;
   * `'import_current'` / `'import_source_missing'` /
   * `'import_discovery_failed'` are the imported-chat outcomes (see
   * `syncImportedSession`).
   */
  skipped?:
    | 'no_transcript'
    | 'unsupported_provider'
    | 'no_cwd'
    | 'no_external_session'
    | 'running'
    | 'in_flight'
    | 'import_current'
    | 'import_source_missing'
    | 'import_discovery_failed';
}

/**
 * Per-session in-flight guard. Two callers race in practice:
 *   - React StrictMode double-mounts the on-visit reconcile effect,
 *     firing the POST twice.
 *   - The cold-start sweep can overlap with an on-visit reconcile if
 *     the user opens a session within the sweep's window.
 *
 * Both would read the same `externalSyncOffset`, replay the same
 * delta, and race on the cursor update. For Claude the wire-uuid dedup
 * makes the replays idempotent at the DB level, but for Codex (no wire
 * id) the second replay would produce duplicate rows. Skipping the
 * second call entirely is simplest and correct for both providers.
 *
 * Stashed on `globalThis` under a Symbol so Next.js HMR doesn't
 * fragment the set across module reloads — same pattern as the
 * executor and bus state.
 */
interface ReconcileState {
  inFlight: Set<string>;
}
const STATE_KEY = Symbol.for('@ri/reconcile-state');
const globalRef = globalThis as unknown as { [STATE_KEY]?: ReconcileState };
if (!globalRef[STATE_KEY]) globalRef[STATE_KEY] = { inFlight: new Set() };
const state = globalRef[STATE_KEY]!;

/**
 * Reconcile one session against its on-disk transcript. Safe to call
 * concurrently for any number of sessions; concurrent calls for the
 * same session id are deduped by the in-flight guard above — the
 * second caller returns immediately with `skipped: 'in_flight'`.
 */
export async function reconcileSession(
  sessionId: string,
  writer: EventWriter = localEventWriter,
): Promise<ReconcileResult> {
  if (state.inFlight.has(sessionId)) {
    return { drift: false, replayed: 0, skipped: 'in_flight' };
  }
  state.inFlight.add(sessionId);
  try {
    const session = getChatSessionWithExecution(sessionId);
    if (!session) return { drift: false, replayed: 0, skipped: 'no_cwd' };

    if (!session.externalSessionId) {
      // An imported chat has no executor session of its own: its transcript
      // is still being written by whatever terminal the user started it in,
      // and the import ledger is the only record of where to read from.
      // Routing it here is what makes every trigger that keeps a live
      // session honest — session-open, per-send, Resync, cold start — keep
      // an imported one current too. Without it, this bail made Resync a
      // guaranteed no-op that still reported success.
      //
      // Ordered after the `externalSessionId` test on purpose. Sending into
      // an imported chat from this app promotes a real provider session onto
      // the row, and from then on that transcript is the chat's history.
      // Merging the old imported one back in would interleave two different
      // conversations into a thread that contradicts itself.
      if (getExternalSessionImportForChat(sessionId)) {
        return await reconcileImportedSession(sessionId);
      }
      return { drift: false, replayed: 0, skipped: 'no_external_session' };
    }

    const provider = session.harness;
    if (provider === 'claude') return await reconcileClaudeSession(session, writer);
    if (provider === 'codex') return await reconcileCodexSession(session, writer);
    if (provider === 'opencode') return await reconcileOpenCodeSession(session, writer);
    return { drift: false, replayed: 0, skipped: 'unsupported_provider' };
  } finally {
    state.inFlight.delete(sessionId);
  }
}

// ─── Imported provider history ────────────────────────────────

const IMPORT_SKIP_REASONS = {
  current: 'import_current',
  source_missing: 'import_source_missing',
  discovery_failed: 'import_discovery_failed',
} as const;

async function reconcileImportedSession(sessionId: string): Promise<ReconcileResult> {
  try {
    // Local import: the import module pulls in provider discovery and the
    // workspace helpers, and only a session that actually has a ledger needs
    // any of it.
    const { syncImportedSession } = await import('@/lib/import/external-agents');
    const result = await syncImportedSession(sessionId);
    const skipped = result.skipped && result.skipped in IMPORT_SKIP_REASONS
      ? IMPORT_SKIP_REASONS[result.skipped as keyof typeof IMPORT_SKIP_REASONS]
      : undefined;
    return { drift: result.replayed > 0, replayed: result.replayed, skipped };
  } catch (err) {
    // `synchronizeCandidate` already wrote the reason onto the ledger, which
    // is what the imports panel renders. Surface it here too so a Resync can
    // say what went wrong instead of flashing a check mark.
    console.error(`[reconcile] import sync failed for ${sessionId}:`, err);
    return {
      drift: false,
      replayed: 0,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

// ─── OpenCode service history ─────────────────────────────────

function isCheckpointNotFound(error: unknown): boolean {
  return Boolean(
    error
    && typeof error === 'object'
    && 'code' in error
    && error.code === 'history_checkpoint_not_found',
  );
}

async function reconcileOpenCodeSession(
  session: ChatSessionWithExecution,
  writer: EventWriter,
): Promise<ReconcileResult> {
  if (!session.externalSessionId) {
    return { drift: false, replayed: 0, skipped: 'no_external_session' };
  }
  const cwd = resolveCwd(session);
  if (!cwd) return { drift: false, replayed: 0, skipped: 'no_cwd' };
  if (isRunning(session.id)) {
    return { drift: false, replayed: 0, skipped: 'running' };
  }

  const provider = getProvider('opencode');
  if (!provider.attachHistory) {
    return { drift: false, replayed: 0, skipped: 'unsupported_provider' };
  }
  const runtime = await runtimeContextForHarness('opencode', { cwd });
  const record = createSessionRecord({
    providerType: 'opencode',
    params: { sessionId: session.externalSessionId, cwd },
    cwd,
    displayId: session.externalSessionId,
  });
  const attachment = await provider.attachHistory(record, {
    env: runtime.env,
    config: runtime.config,
  });
  publishReconcileStarted(session.id);
  let replayed = 0;
  // A fork's saved history starts with a copy of the original's, under new
  // ids and from before the fork was made. This chat shows those messages
  // from the chats they're in, so they aren't added again here. Nor are the
  // ones in the copy a chat goes on in since a message of it was changed.
  const copies = [session.forkedFrom && session.startedAt, session.rewoundTo?.native && session.rewoundTo.at].flatMap((at) => (at ? [Date.parse(at)] : []));
  const copiedUntil = copies.length > 0 ? Math.max(...copies) : null;

  const consume = async (
    after: HistoryCheckpoint | undefined,
    mode: 'incremental' | 'bounded_full_resync',
  ) => {
    for await (const yielded of attachment.catchUp({ after, mode })) {
      const event = yielded.eventId && !yielded.event.eventId
        ? { ...yielded.event, eventId: yielded.eventId }
        : yielded.event;
      if (copiedUntil === null || !(Date.parse(event.timestamp) < copiedUntil)) {
        await persistStreamEvent(session.id, event, writer);
        replayed++;
      }
      // Advance only after persistence. A crash can replay the last event, but
      // stable OpenCode event ids make that retry an idempotent insert.
      updateChatSession(session.id, { externalHistoryCheckpoint: yielded.checkpoint });
    }
  };

  try {
    try {
      await consume(session.externalHistoryCheckpoint ?? undefined, 'incremental');
    } catch (error) {
      if (!isCheckpointNotFound(error)) throw error;
      await consume(undefined, 'bounded_full_resync');
    }
  } finally {
    await attachment.close?.();
    publishReconcileDone(session.id, replayed);
  }

  return { drift: replayed > 0, replayed };
}

// ─── Shared helpers ───────────────────────────────────────────

/**
 * No-replay outcome with an optional path-cache side effect. Used in
 * the "no transcript on disk" and "no drift" paths for both providers.
 * `freshlyResolved` is true only when this call computed the path for
 * the first time — repeat calls already have it cached on the session
 * row, so the update is a no-op we elide.
 */
function noReplayResult(
  sessionId: string,
  filePath: string,
  freshlyResolved: boolean,
  skipped?: ReconcileResult['skipped'],
): ReconcileResult {
  if (freshlyResolved) {
    updateChatSession(sessionId, { externalTranscriptPath: filePath });
  }
  return { drift: false, replayed: 0, skipped };
}

/**
 * First-time-init outcome — write the cursor at current head without
 * replaying. Existing `chat_events` rows from before reconcile landed
 * used minted uuid7s as `externalEventId`; replaying their JSONL
 * counterparts would produce duplicates because the wire uuid now
 * lands in that column for new writes. Anchoring without replay
 * accepts losing pre-existing drift on the first call and dedups
 * cleanly forever after.
 */
function anchorCursor(
  sessionId: string,
  filePath: string,
  size: number,
  lastEventId: string | null,
): ReconcileResult {
  updateChatSession(sessionId, {
    externalTranscriptPath: filePath,
    externalSyncOffset: size,
    externalSyncLastEventId: lastEventId,
  });
  return { drift: false, replayed: 0 };
}

function hasOffsetCursor(session: ChatSessionRecord): boolean {
  return session.externalSyncOffset !== null && session.externalSyncOffset !== undefined;
}

// ─── Claude ───────────────────────────────────────────────────

async function reconcileClaudeSession(session: ChatSessionWithExecution, writer: EventWriter): Promise<ReconcileResult> {
  if (!session.externalSessionId) {
    return { drift: false, replayed: 0, skipped: 'no_external_session' };
  }
  const cwd = resolveCwd(session);
  if (!cwd) return { drift: false, replayed: 0, skipped: 'no_cwd' };

  // Resolve or recover the transcript path. After the first successful
  // resolve we cache it on the chat_session row — saves an O(1) compute
  // (and a `realpath` syscall) on subsequent reconciles.
  let filePath = session.externalTranscriptPath ?? null;
  const freshlyResolved = !filePath;
  if (!filePath) {
    const location: ClaudeTranscriptLocation = await getClaudeTranscriptPath({
      sessionId: session.externalSessionId,
      cwd,
    });
    filePath = location.filePath;
  }

  const peek = await peekClaudeTranscript(filePath);
  if (peek.size === null) {
    return noReplayResult(session.id, filePath, freshlyResolved, 'no_transcript');
  }

  if (!hasOffsetCursor(session)) {
    return anchorCursor(session.id, filePath, peek.size, peek.lastEvent?.eventId ?? null);
  }

  if (peek.size === session.externalSyncOffset) {
    return noReplayResult(session.id, filePath, freshlyResolved);
  }

  publishReconcileStarted(session.id);
  let replayed = 0;
  let lastOffset = session.externalSyncOffset!;
  let lastEventId: string | null = session.externalSyncLastEventId ?? null;

  try {
    for await (const yielded of readClaudeTranscript({
      filePath,
      fromOffset: lastOffset,
    })) {
      await persistStreamEvent(session.id, yielded.event, writer);
      replayed++;
      lastOffset = yielded.offset;
      if (yielded.event.eventId) lastEventId = yielded.event.eventId;
    }
  } catch (err) {
    console.error(`[reconcile] claude replay failed for ${session.id}:`, err);
  }

  updateChatSession(session.id, {
    externalTranscriptPath: filePath,
    externalSyncOffset: lastOffset,
    externalSyncLastEventId: lastEventId,
  });
  publishReconcileDone(session.id, replayed);

  return { drift: true, replayed };
}

// ─── Codex ────────────────────────────────────────────────────

async function reconcileCodexSession(session: ChatSessionWithExecution, writer: EventWriter): Promise<ReconcileResult> {
  if (!session.externalSessionId) {
    return { drift: false, replayed: 0, skipped: 'no_external_session' };
  }

  // Replay can't dedup against a concurrent live stream: the replay
  // filter below only knows about turns that already have live rows,
  // and a turn that just started may not have any yet. Defer to the
  // live path while a turn is in flight; the next session-open, send,
  // or cold start catches up afterwards.
  if (isRunning(session.id)) {
    return { drift: false, replayed: 0, skipped: 'running' };
  }

  // Codex rollouts are organized by date, not cwd; find() scans the
  // date tree by session id. Caching the resolved path on the chat
  // session row avoids that scan on every subsequent call.
  let filePath = session.externalTranscriptPath ?? null;
  const freshlyResolved = !filePath;
  if (!filePath) {
    const location: CodexTranscriptLocation | null = await getCodexTranscriptPath({
      sessionId: session.externalSessionId,
    });
    if (!location) {
      return { drift: false, replayed: 0, skipped: 'no_transcript' };
    }
    filePath = location.filePath;
  }

  const peek = await peekCodexTranscript(filePath);
  if (peek.size === null) {
    return noReplayResult(session.id, filePath, freshlyResolved, 'no_transcript');
  }

  if (!hasOffsetCursor(session)) {
    // Codex lines have no eventId field — track only the offset.
    return anchorCursor(session.id, filePath, peek.size, null);
  }

  if (peek.size === session.externalSyncOffset) {
    return noReplayResult(session.id, filePath, freshlyResolved);
  }

  publishReconcileStarted(session.id);
  let replayed = 0;
  let lastOffset = session.externalSyncOffset!;
  const isUnseen = createCodexReplayFilter(codexLiveCoverage(listChatEventIdentities(session.id)));

  try {
    for await (const yielded of readCodexTranscript({
      filePath,
      fromOffset: lastOffset,
    })) {
      // Advance the byte cursor regardless — lines we drop (telemetry,
      // metadata, turns the live stream already wrote) are still consumed
      // and shouldn't be re-read on the next reconcile.
      lastOffset = yielded.offset;
      // The filter tracks the current turn, so it sees every line, even
      // the ones the mapper would drop.
      if (!isUnseen(yielded.event)) continue;
      const input = mapCodexLineToInput(session.id, yielded.event);
      if (input && (await writer.write(input))) replayed++;
    }
  } catch (err) {
    console.error(`[reconcile] codex replay failed for ${session.id}:`, err);
  }

  updateChatSession(session.id, {
    externalTranscriptPath: filePath,
    externalSyncOffset: lastOffset,
  });
  publishReconcileDone(session.id, replayed);

  return { drift: true, replayed };
}

// ─── Cold-start sweep ─────────────────────────────────────────

/**
 * Reconcile every active session with an `externalSessionId` AND
 * heal in-memory state. Used at server cold start. Runs sequentially —
 * each call is cheap when there's no drift, and the sequential pattern
 * keeps SQLite-write contention trivially zero and the log output
 * ordered.
 *
 * Note: sequential here only rate-limits the *kickoff* of orphan
 * redispatches, not their subprocess spawns. health.ts fires `dispatch`
 * as fire-and-forget so the sweep can finish quickly; the actual CLI
 * spawns happen in parallel. For realistic loads (single-user, small
 * number of mid-turn sessions when the server died) this is fine. If
 * we ever observe a wide stampede on cold start — say 20+ sessions
 * with unanswered messages — add a small spawn-rate semaphore around
 * the `void dispatch(...)` call in health.ts. The 3-minute redispatch
 * throttle prevents thrash on repeated cold starts but doesn't bound
 * the initial wave.
 *
 * The cold-start health check redispatches confirmed orphans so the
 * user comes back to completed responses without having to open each
 * stuck session manually.
 */
export async function reconcileAllSessions(options: { redispatchOrphans?: boolean; teamOnly?: boolean; markInterrupted?: boolean } = {}): Promise<{
  checked: number;
  drifted: number;
  replayed: number;
  redispatched: number;
  interrupted: number;
  /** Goals, and chats an update ended, taken up again. */
  pickedUp: number;
  reapedStuckBootstraps: number;
  importsChecked: number;
  importsSynced: number;
  errors: number;
}> {
  // Local import — health.ts imports reconcileSession from this file,
  // so the top-of-file import would loop.
  const { healthCheckSession, cutOffAt, cutOffUnseen } = await import('./health');

  // Reap stuck bootstraps before the main sweep so they get a
  // setupError visible in the rail by the time the UI loads. The
  // provisionWorktreeForSession promise is gone (it died with the
  // previous process if the server restarted mid-provision; otherwise
  // it's hanging on a syscall that never returns). Either way, the
  // row is wedged with no recovery — marking it lets the UI surface
  // a retry affordance.
  //
  // SAFETY: this reaper is ONLY safe from cold start. The 5-minute
  // age check is a wall-clock heuristic, not a process-liveness one.
  // A provision in a sibling worker (or a future scheduled-task
  // process) could still legitimately be running at the 5-minute
  // mark. Don't call this from a hot-path background sweep without
  // also gating on a process-scoped "this provision is mine"
  // marker.
  let reapedStuckBootstraps = 0;
  try {
    const stuck = listStuckBootstrapExecutions();
    for (const e of stuck) {
      recordExecutionSetupError(e.id, 'Setup did not complete in time. Retry to start over.');
      reapedStuckBootstraps++;
    }
  } catch (err) {
    console.error('[reconcile] bootstrap reap failed:', err);
  }

  const sessions: ChatSessionRecord[] = listReconcilableSessions().filter(session => !options.teamOnly || session.surfaceKind === 'team_chat' || session.surfaceKind === 'result_review');
  const { takeEndedChats } = await import('@/lib/service/ended-chats');
  const endedByUpdate = options.markInterrupted ? takeEndedChats() : new Set<string>();
  // Chats whose next turn is on its way, and finishes the run the update ended.
  const carriedOn = new Set<string>();
  let checked = 0;
  let drifted = 0;
  let replayed = 0;
  let redispatched = 0;
  let interrupted = 0;
  let pickedUp = 0;
  let errors = 0;

  for (const session of sessions) {
    checked++;
    try {
      const report = await healthCheckSession(session.id, { redispatchOrphans: options.redispatchOrphans ?? true, endedByUpdate: endedByUpdate.has(session.id) });
      if (report.replayed > 0) drifted++;
      replayed += report.replayed;
      if (report.redispatched) { redispatched++; carriedOn.add(session.id); }
      // A restart ended this chat's harness. Work toward a goal goes on by
      // itself (docs/goals.md), and so does a chat Update now ended. Anything
      // else it cut off that nothing sends again shows as needing the person
      // (docs/always-on-spec.md 6.3). A chat on another device kept running there.
      else if (options.markInterrupted && !isImportMirror(session) && chatPlacement(session.id)?.isHome !== false) {
        const current = getChatSession(session.id);
        const recent = listRecentChatEvents(session.id, 30);
        // One waiting on a subagent had ended its turn, so nothing in it looks cut off.
        const ended = endedByUpdate.has(session.id);
        const lastEvent = current ? cutOffAt(recent) ?? (ended ? recent[0] : null) : null;
        if (current && lastEvent) {
          const { pickUpAfterRestart } = await import('@/lib/goals/after-restart');
          if (await pickUpAfterRestart(current.id, lastEvent, { endedByUpdate: ended })) { pickedUp++; carriedOn.add(session.id); }
          else if (cutOffUnseen(lastEvent, current)) {
            markSessionUnread(session.id);
            interrupted++;
          }
        }
      }
    } catch (err) {
      errors++;
      console.error(`[reconcile] session ${session.id} threw:`, err);
    }
  }

  for (const chat of endedByUpdate) if (!carriedOn.has(chat)) failRunsEndedByUpdate(chat);

  // Imported chats are invisible to `listReconcilableSessions` (no
  // `externalSessionId`), so they get their own pass. One shared provider
  // scan covers all of them, which is why this is a batch call rather than
  // a per-session loop through `healthCheckSession`.
  let importsChecked = 0;
  let importsSynced = 0;
  if (!options.teamOnly) {
    try {
      const { syncAllImportedSessions } = await import('@/lib/import/external-agents');
      const imports = await syncAllImportedSessions();
      importsChecked = imports.checked;
      importsSynced = imports.synced;
      replayed += imports.replayed;
      errors += imports.errors;
    } catch (err) {
      errors++;
      console.error('[reconcile] imported-session sweep failed:', err);
    }
  }

  return {
    checked,
    drifted,
    replayed,
    redispatched,
    interrupted,
    pickedUp,
    reapedStuckBootstraps,
    importsChecked,
    importsSynced,
    errors,
  };
}
