/**
 * The worker's connection to its home (docs/homes-build.md, P2.2).
 *
 * It holds the home's event stream open and answers what arrives, sends a
 * heartbeat every 20 seconds, and reconnects when the connection drops, with
 * backoff from 1 to 30 seconds. It stops for good only when the home says so:
 * the key was revoked or the address now answers for another home. A protocol
 * mismatch pauses admission and retries while preserving live work and journals. A stream that goes quiet for three ping
 * intervals is treated as dropped, since a half-open connection never errors
 * on its own.
 *
 * Nothing a command does happens before the home has accepted this worker:
 * after a restart, the commands a crash interrupted are recovered only once
 * the first stream is open (the key is good, the protocol and the home are
 * right) and a heartbeat has confirmed which placements are still this
 * device's. A turn the restart cut off is reported as failed, never sent
 * again (docs/homes-build.md, P2 review fixes).
 *
 * Runs on the connected device, so it never touches a database.
 */

import { compatibilityMessage, legacyCompatibility, negotiateWorker, PeerReleaseSchema } from '@/lib/releases/compatibility';
import type { HomeRelease } from '@/lib/service/follow-home';
import { runtimePeerRelease } from '@/lib/releases/runtime-identity';
import { readMaintenance, MaintenanceError } from '@/lib/service/maintenance-state';
import { uuidv7 } from 'uuidv7';
import type { WorkerHarnessReport } from '@/db/types';
import { runnerState } from '@/lib/runner/live-state';
import { close as closeSession, closeAllSessions, producingRun } from '@/lib/runner/local-runner';
import { listForSession, listSessionsWithPending } from '@/lib/runner/pending';
import {
  WORKER_HEARTBEAT_MS,
  WORKER_PROTOCOL,
  WORKER_STREAM_PING_MS,
  type WorkerHeartbeat,
  type WorkerHeartbeatReply,
  type WorkerLive,
  type WorkerPlacementReport,
  type WorkerRequestKind,
  type WorkerRequestResult,
  type WorkerStreamEvent,
} from '@/lib/workers/protocol';
import type { RunnerSink } from '@/lib/runner/types';
import { WorkerNetworkError, WorkerProtocolError, WorkerStoppedError, workerFetch, type WorkerStopReason, type WorkerTarget } from './client';
import { CommandJournal } from './command-journal';
import { CommandProcessor, type CommandHandlers } from './commands';
import { EventJournal } from './event-journal';
import { describeHarnesses } from './harnesses';
import { EventPoster } from './poster';
import { processRecorder, stopLeftovers } from './leftovers';
import { recoverSnapshots, startSnapshotCleanup } from '@/lib/turn-snapshots/device';
import { setSnapshotOwner } from '@/lib/turn-snapshots/store';
import { stopOrphanedHarnesses } from '@/lib/runner/harness-processes';
import { acquireWorkerLock, WorkerLockedError } from './lock';
import { createWorkerSink } from './sink';
import { readEventStream } from './sse';
import { agentFolderHere, setAgentFolders } from './agent-folder';
import { WorkerTerminals } from './terminals';
import type { TerminalOutputBatch, TerminalRequest } from '@/lib/workers/protocol';

/** `already_running`: another worker holds this root's lock, and this one never started. */
export type WorkerExit = { reason: 'stopped' } | { reason: WorkerStopReason | 'already_running'; message: string };

export type WorkerStatus =
  | { state: 'connecting'; attempt: number }
  | { state: 'connected' }
  | { state: 'disconnected'; error: string; retryInMs: number }
  | { state: 'update-required'; error: string; retryInMs: number; update: 'home' | 'worker' | 'both' };

export type RequestHandler = (kind: WorkerRequestKind, payload: unknown) => Promise<unknown>;

export interface WorkerRunOptions {
  target: WorkerTarget;
  version: string;
  signal?: AbortSignal;
  onStatus?: (status: WorkerStatus) => void;
  /** What its Home runs and is about to run, so this computer can follow (7.7). */
  onHome?: (home: HomeRelease) => void;
  /** Local update admission fence. Journals/heartbeats keep flushing while paused. */
  paused?: () => boolean;
  onJournals?: (journals: { commands: CommandJournal; events: EventJournal; requests: () => number }) => void;
  /** Teardown before releasing the root's exclusive worker ownership. */
  beforeUnlock?: (exit: WorkerExit | undefined) => Promise<void>;
  /** Makes the handler for the home's reads, given this worker's command journal. Tried before the built-in ones. */
  requests?: (journal: CommandJournal) => RequestHandler;
  /** What this device can run. Defaults to probing its harness runtimes. */
  describe?: () => Promise<WorkerHarnessReport[]>;
  /** How each kind of command runs and recovers here, given this worker's command journal. */
  handlers?: CommandHandlers | ((journal: CommandJournal, extras: WorkerHandlerExtras) => CommandHandlers);
  /** The journals, when a test supplies its own. Otherwise this device's, under its work folder. */
  journals?: { commands: CommandJournal; events: EventJournal };
  /** Where this worker records the processes it starts. Defaults to its work directory. */
  processRecordFile?: string;
  /** This root's worker lock. Defaults to its work directory. */
  lockFile?: string;
  /** Receives the sink this worker's runner reports to. The CLI installs it for the local runner. */
  onSink?: (sink: RunnerSink) => void;
  /** How often to retry posting events the home hasn't taken. */
  postRetryMs?: number;
  heartbeatMs?: number;
  backoffMinMs?: number;
  backoffMaxMs?: number;
  /** How long the stream may stay silent before it counts as dropped. */
  staleAfterMs?: number;
}

/** What a worker's command handlers can reach beyond the journal (P4.2). */
export interface WorkerHandlerExtras {
  terminals: WorkerTerminals;
  events: EventJournal;
  flushEvents: () => void;
}

export class UnsupportedRequestError extends Error {
  constructor(kind: string) {
    super(`This device doesn't know the request "${kind}". Update Ri here.`);
    this.name = 'UnsupportedRequestError';
  }
}

/** The requests every worker answers. */
export function defaultRequestHandler(
  describe: () => Promise<WorkerHarnessReport[]> = () => describeHarnesses({ refresh: true }),
): RequestHandler {
  return async (kind, payload) => {
    switch (kind) {
      case 'describe_harnesses':
        return describe();
      // Terminal history on this device, for the home to import (P2.9).
      case 'list_history':
        return (await import('./history')).listHistory();
      case 'read_history':
        return (await import('./history')).readHistory(payload as import('./history').ReadHistoryRequest);
      default:
        throw new UnsupportedRequestError(kind);
    }
  };
}

function backoffDelay(attempt: number, minMs: number, maxMs: number): number {
  const base = Math.min(maxMs, minMs * 2 ** attempt);
  const jitter = base * 0.25 * (Math.random() * 2 - 1);
  return Math.max(minMs, Math.round(base + jitter));
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve();
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => {
      clearTimeout(timer);
      resolve();
    }, { once: true });
  });
}

/** What this device's runner has live, for the home's mirror. */
export function liveSnapshot(): WorkerLive {
  return {
    running: [...runnerState.runningSessions],
    producingRuns: Object.fromEntries([...runnerState.runningSessions].map(chatId => [chatId, producingRun(chatId)])),
    pending: listSessionsWithPending().flatMap((id) => listForSession(id)),
    backgroundTasks: Object.fromEntries([...runnerState.backgroundTasks].map(([chat, ids]) => [chat, [...ids]])),
    backgroundTaskFacts: Object.fromEntries([...runnerState.backgroundTaskFacts].map(([chat, facts]) => [chat, Object.fromEntries(facts)])),
  };
}

/**
 * What a worker does as it stops, however it stops: close this device's
 * harness sessions, so nothing it started outlives it (each chat resumes
 * from its native session on its next message), and, when it's stopping of
 * its own accord, tell the home, which clears what it showed as live there.
 * Returns the chats whose process wouldn't close.
 */
export async function finishWorker(
  target: WorkerTarget,
  version: string,
  exit: WorkerExit,
  describe?: () => Promise<WorkerHarnessReport[]>,
): Promise<string[]> {
  const unclosed = await closeAllSessions();
  if (exit.reason === 'stopped') await sendHeartbeat(target, version, 'stopped', describe).catch(() => {});
  return unclosed;
}

export async function sendHeartbeat(
  target: WorkerTarget,
  version: string,
  state: WorkerHeartbeat['state'] = 'awake',
  describe: () => Promise<WorkerHarnessReport[]> = describeHarnesses,
  extras: { live?: WorkerLive; placements?: WorkerPlacementReport[]; journal?: WorkerHeartbeat['journal'] } = {},
): Promise<WorkerHeartbeatReply | null> {
  const heartbeat: WorkerHeartbeat = { protocol: WORKER_PROTOCOL, version, harnesses: await describe(), state, ...extras };
  const res = await workerFetch(target, '/api/workers/me/heartbeat', { method: 'POST', body: JSON.stringify(heartbeat) });
  if (!res.ok) throw new WorkerNetworkError(`${target.homeName} refused the heartbeat (HTTP ${res.status}).`);
  const reply = (await res.json().catch(() => null)) as WorkerHeartbeatReply | null;
  return reply?.ok ? reply : null;
}

async function answerRequest(
  target: WorkerTarget,
  event: Extract<WorkerStreamEvent, { type: 'request' }>,
  handle: RequestHandler,
): Promise<void> {
  let result: WorkerRequestResult;
  try {
    result = { ok: true, value: await handle(event.kind, event.payload) };
  } catch (err) {
    result = {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
      ...(err instanceof UnsupportedRequestError ? { unsupported: true } : {}),
    };
  }
  await workerFetch(target, `/api/workers/me/requests/${encodeURIComponent(event.id)}/result`, {
    method: 'POST',
    body: JSON.stringify(result),
  });
}

/**
 * One worker per root: the lock first, before anything of the root's is
 * opened, held until this returns (lock.ts).
 */
export async function runWorker(options: WorkerRunOptions): Promise<WorkerExit> {
  // Check on both sides of durable ownership: the updater closes admission
  // before stopping its child and holds this same worker lock while touching
  // storage. No worker opens SQLite or creates database lease sidecars.
  if (readMaintenance()) throw new MaintenanceError();
  let lock;
  try {
    lock = await acquireWorkerLock(options.lockFile);
    if (readMaintenance()) throw new MaintenanceError();
  } catch (err) {
    lock?.release();
    if (err instanceof WorkerLockedError) return { reason: 'already_running', message: err.message };
    throw err;
  }
  let exit: WorkerExit | undefined;
  try {
    exit = await runLocked(options);
    return exit;
  } finally {
    try { await options.beforeUnlock?.(exit); }
    finally { lock.release(); }
  }
}

async function runLocked(options: WorkerRunOptions): Promise<WorkerExit> {
  const {
    target,
    version,
    signal,
    onStatus,
    onHome,
    describe = describeHarnesses,
    heartbeatMs = WORKER_HEARTBEAT_MS,
    backoffMinMs = 1_000,
    backoffMaxMs = 30_000,
    staleAfterMs = WORKER_STREAM_PING_MS * 3,
    postRetryMs = 10_000,
  } = options;

  let exit: WorkerExit | null = null;
  const stop = (next: WorkerExit) => {
    exit ??= next;
    current?.abort();
  };
  let current: AbortController | null = null;

  // The journals: commands received and their outcomes, and everything this
  // device's runner reports, both on disk before the home hears of them.
  const commandJournal = options.journals?.commands ?? new CommandJournal(target.homeId);
  const eventJournal = options.journals?.events ?? new EventJournal(target.homeId);
  let pendingRequests = 0;
  options.onJournals?.({ commands: commandJournal, events: eventJournal, requests: () => pendingRequests });
  // In-app terminals here (P3.5): shells in the worktrees this device
  // prepared and the agent folders set up here, their output posted home.
  const terminals = new WorkerTerminals({
    journal: commandJournal,
    agentFolder: (agentId) => agentFolderHere(target.homeId, agentId),
    post: async (batch: TerminalOutputBatch) => {
      const res = await workerFetch(target, '/api/workers/me/terminals/output', { method: 'POST', body: JSON.stringify(batch) });
      if (!res.ok) throw new WorkerNetworkError(`${target.homeName} answered with HTTP ${res.status}.`);
    },
  });
  const poster = new EventPoster(target, eventJournal, (err) => {
    if (err instanceof WorkerStoppedError) stop({ reason: err.reason, message: err.message });
  });
  const handlers =
    typeof options.handlers === 'function'
      ? options.handlers(commandJournal, { terminals, events: eventJournal, flushEvents: () => void poster.kick() })
      : options.handlers ?? {};
  const builtIn = defaultRequestHandler(options.describe);
  const extra = options.requests?.(commandJournal);
  // Each read goes to the one that knows it: the supplied handler first, then the built-in ones.
  const handleRequest: RequestHandler = async (kind, payload) => {
    if (kind === 'terminal') return terminals.handle(payload as TerminalRequest);
    if (extra) {
      try {
        return await extra(kind, payload);
      } catch (err) {
        if (!(err instanceof UnsupportedRequestError)) throw err;
      }
    }
    return builtIn(kind, payload);
  };
  // What this worker starts, written down so a successor can stop it after a
  // crash (leftovers.ts): after each command, and on each heartbeat.
  const recordProcesses = processRecorder(options.processRecordFile);
  const processor = new CommandProcessor({
    journal: commandJournal,
    handlers,
    target,
    paused: options.paused,
    onStopped: (err) => stop({ reason: err.reason, message: err.message }),
    onHandled: () => {
      void recordProcesses();
      // A started send found in native history belongs to the predecessor.
      // Settle it as soon as recovery identifies it, independently of later
      // recovered work that may now be waiting for a person's input.
      reportInterruptedTurns(commandJournal.openTurns().filter(turn => turn.reconciled));
    },
  });
  options.onSink?.(
    createWorkerSink({
      journal: eventJournal,
      generationOf: (chat, runId) =>
        (runId ? commandJournal.sendGeneration({ runId }) : undefined) ?? commandJournal.chatGeneration(chat),
      runOf: (chat) => producingRun(chat),
      turnGeneration: (turnId) => commandJournal.sendGeneration({ turnId }),
      onTurnEnded: (turnId) => commandJournal.turnEnded(turnId),
      onAppend: () => void poster.kick(),
    }),
  );
  // Turns an earlier run of this worker delivered and never finished. The
  // process running them is gone. Taken before anything here can deliver.
  const cutOff = commandJournal.openTurns();
  // And a harness it left running after a crash is stopped, so a turn
  // reported cut off doesn't go on working (P2.8). Only processes it recorded
  // starting, still the same processes. Then this worker's own record begins.
  const leftovers = await stopLeftovers(options.processRecordFile);
  if (leftovers.length > 0) {
    console.warn(`[worker] stopped ${leftovers.length} process(es) left running by an earlier worker: ${leftovers.join(', ')}`);
  }
  // The runner's own record of harnesses by chat, which the stop above
  // covered: this drops what it ended and stops any it missed.
  const strayHarnesses = await stopOrphanedHarnesses();
  if (strayHarnesses.length > 0) {
    console.warn(`[worker] stopped ${strayHarnesses.length} harness process(es) left running by an earlier worker: ${strayHarnesses.join(', ')}`);
  }
  await recordProcesses();
  // With everything an earlier worker ran stopped, and before anything new
  // starts: finish the restores and turns it was in the middle of.
  setSnapshotOwner(target.homeId);
  await recoverSnapshots().catch((error) => console.warn('[worker] could not finish interrupted restores and turns:', error));
  const stopSnapshotCleanup = startSnapshotCleanup();
  const postRetry = setInterval(() => {
    if (eventJournal.pending(1).length > 0) void poster.kick();
  }, postRetryMs);
  postRetry.unref?.();

  // Heartbeats run on their own clock, connected or not: a missed one while
  // reconnecting is just a gap in last contact. Each carries what's live, with
  // each chat's generation, and the placements held. A placement the home no
  // longer gives this device is fenced in the journal, so nothing older for
  // it runs even after a restart, and then its sessions stop.
  const heartbeat = async () => {
    void recordProcesses();
    const live = liveSnapshot();
    const chats = new Set([...live.running, ...live.pending.map((p) => p.sessionId), ...Object.keys(live.backgroundTasks)]);
    live.generations = Object.fromEntries([...chats].map((chat) => [chat, commandJournal.chatGeneration(chat)]));
    const reply = await sendHeartbeat(target, version, 'awake', describe, { live, placements: commandJournal.placements(), journal: {
      pendingEvents: eventJournal.pending().length, pendingCommands: commandJournal.interrupted().length + commandJournal.unconfirmed().length,
      openTurns: commandJournal.openTurns().length, lastEvent: eventJournal.lastPosition(),
    } });
    if (reply) onHome?.({ next: reply.homeUpdate ?? undefined, published: reply.homePublished });
    for (const released of reply?.release ?? []) {
      commandJournal.release(released.executionId, released.generation);
      for (const chat of released.chatSessionIds) await closeSession(chat).catch(() => {});
      // Its shells here stop too: they were the execution's, and it moved on.
      await terminals.releaseExecution(released.executionId).catch(() => 0);
    }
  };
  const beat = () => {
    void heartbeat().catch((err: unknown) => {
      if (err instanceof WorkerStoppedError) stop({ reason: err.reason, message: err.message });
    });
  };

  const reportInterruptedTurns = (turns: ReturnType<CommandJournal['openTurns']>) => {
    for (const turn of turns) {
      eventJournal.append({
        kind: 'signal',
        eventId: uuidv7(),
        chatSessionId: turn.chatSessionId,
        generation: turn.generation,
        occurredAt: new Date().toISOString(),
        signal: {
          type: 'turn_result', turnId: turn.turnId, runId: turn.runId, ok: false,
          error: `The turn stopped when Ri's worker on ${target.deviceName} restarted.`,
        },
      });
      commandJournal.turnEnded(turn.turnId);
    }
    if (turns.length) void poster.kick();
  };

  // Once, after the home verifies ownership: enqueue all recovery before
  // admitting new commands. Do not wait for its turns to finish. A received
  // send can now need permission while a later recycle waits for its turn,
  // and the answer must be read from this stream to let recovery progress.
  let recoveryStarted = false;
  const recover = async () => {
    await heartbeat();
    reportInterruptedTurns(cutOff);
    void processor.recoverAll().catch(error => console.error('[worker] recovery failed:', error));
    void poster.kick();
    recoveryStarted = true;
  };
  const heartbeatTimer = setInterval(beat, heartbeatMs);
  heartbeatTimer.unref?.();

  let attempt = 0;
  try {
    while (!exit && !signal?.aborted) {
      if (options.paused?.()) { await sleep(200, signal); continue; }
      onStatus?.({ state: 'connecting', attempt });
      current = new AbortController();
      const connection = signal ? AbortSignal.any([signal, current.signal]) : current.signal;
      let lastEventAt = Date.now();
      const watchdog = setInterval(() => {
        if (options.paused?.() || Date.now() - lastEventAt > staleAfterMs) current?.abort();
      }, Math.min(staleAfterMs, 5_000));
      watchdog.unref?.();
      let error = 'The connection closed.';
      let mismatch: WorkerProtocolError | null = null;
      let accepted = false;
      try {
        const res = await workerFetch(target, `/api/workers/me/stream?after=${commandJournal.cursor()}`, {
          signal: connection,
          timeoutMs: null,
          headers: { accept: 'text/event-stream' },
        });
        if (!res.ok || !res.body) throw new WorkerNetworkError(`${target.homeName} answered with HTTP ${res.status}.`);
        for await (const frame of readEventStream(res.body)) {
          lastEventAt = Date.now();
          const event = JSON.parse(frame.data) as WorkerStreamEvent;
          if (event.type === 'hello') {
            if (event.homeId !== target.homeId) {
              stop({
                reason: 'wrong_home',
                message: `${target.homeUrl} now answers for a different Ri. Connect this device again.`,
              });
              break;
            }
            const peer = event.peer ? PeerReleaseSchema.parse(event.peer) : undefined;
            // First: a computer too old to talk to its Home has to know what to move to.
            onHome?.({ peer });
            const agreement = negotiateWorker(peer?.compatibility ?? legacyCompatibility(event.protocol), runtimePeerRelease().compatibility);
            if (!agreement.compatible) throw new WorkerProtocolError(compatibilityMessage(agreement, target.deviceName, target.homeName), agreement.update);
            if (event.protocol !== agreement.protocol) throw new WorkerProtocolError('The connected Ri selected a worker protocol outside the agreed contract.', 'home');
            accepted = true;
            attempt = 0;
            // A journal that was cleared numbers on after what the home holds.
            eventJournal.rebase(event.ackedEventSeq);
            // Placement verification and recovery admission happen first.
            if (!recoveryStarted) {
              await recover();
              lastEventAt = Date.now();
            } else {
              beat();
            }
            onStatus?.({ state: 'connected' });
            void poster.kick();
            void processor.resendAcks();
          } else if (!accepted) {
            throw new WorkerNetworkError('The connected Ri sent work before its compatibility handshake.');
          } else if (options.paused?.() && (event.type === 'command' || event.type === 'request')) {
            current.abort();
            break; // No receipt cursor advance, so reconnect delivers it exactly once.
          } else if (event.type === 'folders') {
            // This device's folders, as its home records them: the only
            // copy it has, in memory (docs/homes-spec.md §4.1).
            setAgentFolders(target.homeId, event.setups);
          } else if (event.type === 'command') {
            processor.receive(event.command);
          } else if (event.type === 'request') {
            pendingRequests++;
            void answerRequest(target, event, handleRequest).catch(() => {
              // The Home stopped waiting, or the connection dropped.
            }).finally(() => { pendingRequests--; });
          } else if (event.type === 'revoked') {
            stop({ reason: 'revoked', message: event.message });
            break;
          }
        }
      } catch (err) {
        if (err instanceof WorkerProtocolError) { mismatch = err; error = err.message; }
        else if (err instanceof WorkerStoppedError) stop({ reason: err.reason, message: err.message });
        else error = err instanceof Error ? err.message : String(err);
      } finally {
        clearInterval(watchdog);
      }
      if (exit || signal?.aborted) break;
      const retryInMs = backoffDelay(attempt++, backoffMinMs, backoffMaxMs);
      onStatus?.(mismatch ? { state: 'update-required', error, retryInMs, update: mismatch.update } : { state: 'disconnected', error, retryInMs });
      await sleep(retryInMs, signal);
    }
  } finally {
    processor.stop();
    clearInterval(heartbeatTimer);
    clearInterval(postRetry);
    stopSnapshotCleanup();
    // Stopping the worker stops the shells it started.
    await terminals.closeAll().catch(() => {});
  }
  return exit ?? { reason: 'stopped' };
}
