import { getChatEventById, recordChatSendRefusal, restoreLevelBeforeGoal } from '@/lib/db/queries';
import { turnUnderWay } from './live-state';
/**
 * Session health check — three things, in order:
 *
 *   1. Mirror the on-disk transcript into `chat_events` (reconcile).
 *   2. Clean stale in-memory state — drop dead `agentSession` handles
 *      and clear stuck `running` flags so the next dispatch goes
 *      through a fresh subprocess via `--resume`.
 *   3. Re-fire user messages that landed in our DB but never reached
 *      Claude (because `dispatch` threw between insert and stdin).
 *      We re-send the user's actual content, not synthetic text.
 *
 * That's the whole job. The transcript is what Claude sees; if our DB
 * mirrors it AND our in-memory state isn't broken, the user can chat
 * and `ensureHarnessSession` will spawn fresh on their next send. Cases
 * where the agent died mid-turn (no `result` event at the tail) need
 * no special handling — the user can read the trailing message and
 * decide what to say next; their send will spawn the subprocess and
 * Claude picks up via `--resume`.
 *
 * Single shared brain. Per-send, per-view, the background sweep, the
 * cold-start sweep, and the Resync button all call this with
 * different options:
 *   - per-send       → redispatchOrphans:false (the route is about to
 *                     dispatch the same content)
 *   - everything else → redispatchOrphans:true
 *   - Resync         → also force:true to bypass the 3-min throttle
 */

import {
  chatPlacement,
  agentDeliveryForEvent,
  failRunsEndedByUpdate,
  getChatSession,
  listRecentChatEvents,
  workResultOperationForMessage,
  workResultOperationMetadata,
} from '@/lib/db/queries';
import { getExternalSessionImportForChat } from '@/lib/db/queries';
import { GOAL_NOTE_EVENT, goalNoteSettles, parseGoalCommand } from '@/lib/goals/goal';
import { publishSessionChanged } from '@/lib/realtime/bus';
import { actorOfMessage } from '@/lib/auth/actor';
import type { ChatEventRecord, ChatEventSource } from '@/db/types';
import {
  isHarnessSessionAlive,
  isHarnessStarting,
  invalidateHarnessSession,
  forceClearInflight,
  isMessageBeingPrepared,
  isRunning,
  dispatch,
} from './adapter';
import { reconcileSession } from './reconcile';
import { messageForAgent } from '@/lib/sessions/message-for-agent';
import { isImportMirror } from '@/lib/import/mirror';

/**
 * - `healthy`   — session is in a state where the user can send and
 *                 the next dispatch will work.
 * - `dead`      — subprocess is gone (or never existed). State has
 *                 been cleaned; next user send spawns fresh.
 * - `ambiguous` — subprocess looks alive but no recent activity AND
 *                 an unanswered user message is sitting at the tail.
 *                 No auto-recovery (could race a slow real turn);
 *                 caller may surface its own retry affordance.
 */
export type HealthClassification = 'healthy' | 'dead' | 'ambiguous';

export interface HealthReport {
  classification: HealthClassification;
  /** Human-readable list of what was auto-fixed during this check. */
  fixes: string[];
  /** True iff we re-fired an orphan user message. */
  redispatched: boolean;
  /** Number of transcript events replayed (forwarded from reconcile). */
  replayed: number;
  /**
   * Why the transcript sync failed, if it did. Everything else in the check
   * still ran. Callers that represent an explicit user gesture (Resync)
   * should show this instead of reporting success.
   */
  error?: string;
}

export interface HealthCheckOptions {
  /**
   * When false, the check still classifies the session and still
   * cleans in-memory state, but it does NOT re-fire orphan user
   * messages. The per-send caller sets this because it's about to
   * dispatch the same content directly.
   */
  redispatchOrphans?: boolean;
  /**
   * Bypass the 3-minute redispatch cooldown. Set only by explicit
   * user-initiated recovery (the Resync button) — automated triggers
   * (sweeps, per-view) should respect the throttle so a hard-failing
   * dispatch doesn't loop on every check.
   */
  force?: boolean;
  /**
   * An update ended this chat's agent a moment ago, so recent activity in it
   * says nothing about whether the agent has the message at the end.
   */
  endedByUpdate?: boolean;
}

/**
 * A message refused before anything took it (its worktree was gone, its app
 * context no longer allowed, the harness wouldn't start). The chat says so
 * with an error row carrying this subtype, and the refusal is final: orphan
 * recovery never sends that message again. The person sends anew.
 */
export const SEND_REFUSED_SUBTYPE = 'send_refused';

/** Say in the chat that a message wasn't sent, and why. */
export function recordSendRefused(sessionId: string, messageId: string, reason: string) {
  recordChatSendRefusal(sessionId, messageId, reason);
  failRunsEndedByUpdate(sessionId);
  // A goal that never started has no turn to end, which is what puts the
  // chat's own level back (docs/goals.md).
  if (parseGoalCommand(getChatEventById(messageId)?.content ?? '')?.kind === 'set' && !turnUnderWay(sessionId)
    && restoreLevelBeforeGoal(sessionId)) publishSessionChanged(sessionId);
}

/** Refused, or a goal command Ri did itself (docs/goals.md): either way the message is dealt with. */
const isSettledWithoutAgent = (event: ChatEventRecord) =>
  (event.source === 'error' && (event.raw as { subtype?: unknown } | null)?.subtype === SEND_REFUSED_SUBTYPE)
  || (event.source === 'system' && event.content === GOAL_NOTE_EVENT && goalNoteSettles(event.raw));

/** Window we count as "agent is doing something" for the activity probe. */
const RECENT_ACTIVITY_MS = 60_000;

/** Don't re-fire the same orphan more than once per this window. Caps
 *  retry loops when the dispatch itself fails (worktree gone, auth
 *  expired, etc.) — without it, every sweep + cold start would re-fire
 *  the same broken send. In-memory; resets on process restart. */
const REDISPATCH_COOLDOWN_MS = 180_000;

/** Events that count as "agent is doing work" for the activity probe. */
const AGENT_ACTIVITY_SOURCES: ReadonlySet<ChatEventSource> = new Set([
  'agent',
  'thinking',
  'tool_call',
  'tool_result',
  'permission_request',
]);

/** Per-session timestamp of the last redispatch attempt (success or
 *  failure). Stored on globalThis so HMR doesn't fragment the map. */
const REDISPATCH_STATE_KEY = Symbol.for('@ri/health-redispatch-throttle');
interface RedispatchThrottle { lastAttempt: Map<string, number> }
const redispatchGlobal = globalThis as unknown as { [REDISPATCH_STATE_KEY]?: RedispatchThrottle };
if (!redispatchGlobal[REDISPATCH_STATE_KEY]) {
  redispatchGlobal[REDISPATCH_STATE_KEY] = { lastAttempt: new Map() };
}
const redispatchThrottle = redispatchGlobal[REDISPATCH_STATE_KEY]!;

export async function healthCheckSession(
  sessionId: string,
  options: HealthCheckOptions = {},
): Promise<HealthReport> {
  const fixes: string[] = [];
  let redispatched = false;
  let replayed = 0;
  let error: string | undefined;

  const session = getChatSession(sessionId);
  if (!session) {
    return { classification: 'healthy', fixes, redispatched, replayed, error };
  }
  if (session.status === 'archived') {
    return { classification: 'healthy', fixes, redispatched, replayed, error };
  }

  if ((await import('@/lib/executor/adapter')).hasUnconfirmedClose(sessionId)) {
    return { classification: 'ambiguous', fixes, redispatched: false, replayed: 0, error: 'The previous harness has not confirmed it stopped. Restart this chat before continuing.' };
  }

  // A chat on a connected device (P2.4): its harness, its native history
  // and its live state are that device's. The home neither reconciles a
  // transcript it doesn't have nor clears state it only mirrors. What's left
  // is making sure a message that never reached the queue gets there, which
  // the message's own id makes safe to repeat.
  const placement = chatPlacement(sessionId);
  const remote = !!placement && !placement.isHome;

  // 1. DB ↔ transcript. reconcileSession is itself idempotent and
  //    deduped — calling it from multiple triggers is safe. A session
  //    imported from a connected device is synced from there, through the
  //    importer (P2.9).
  if (!remote || getExternalSessionImportForChat(sessionId)?.deviceId) {
    try {
      const recon = await reconcileSession(sessionId);
      replayed = recon.replayed;
      error = recon.error;
      if (recon.drift && recon.replayed > 0) {
        fixes.push(`reconciled ${recon.replayed} transcript events`);
      }
    } catch (err) {
      console.error(`[health] reconcile failed for ${sessionId}:`, err);
      error = err instanceof Error ? err.message : String(err);
    }
  }

  const recent = listRecentChatEvents(sessionId, 30);
  const activity = inspectActivity(recent);
  // The newest message was just saved here and its send is still preparing
  // it (a new chat waits seconds for its worktree) before `dispatch` has it.
  // It isn't an orphan, the running flag is that send's, and that send says
  // what became of it. Re-sending it from here ran ahead of the worktree and
  // put "Session has no resolvable cwd" in the chat as the message went.
  const preparing = !!activity.orphan && isMessageBeingPrepared(activity.orphan.id);

  // 2. In-memory ↔ reality. For a chat elsewhere, "alive" is what its
  //    device last reported: working, or not.
  //    A harness still starting is alive: it can take seconds, and dropping
  //    its state now would throw away everything it then says.
  const alive = remote ? isRunning(sessionId) : isHarnessSessionAlive(sessionId) || isHarnessStarting(sessionId);
  const wasRunning = isRunning(sessionId);

  if (!alive && !remote) {
    // invalidateHarnessSession is a no-op when no cached handle exists,
    // so this covers both "handle present but dead" and "no handle but
    // still flagged running" cases.
    invalidateHarnessSession(sessionId);
    if (wasRunning && !preparing) {
      forceClearInflight(sessionId);
      fixes.push('cleared stale running flag');
    }
  }

  // 3. Orphan detection + re-fire.
  if (preparing) {
    return { classification: 'healthy', fixes, redispatched, replayed, error };
  }

  if (activity.hasRecentAgentEvent && !options.endedByUpdate) {
    return { classification: 'healthy', fixes, redispatched, replayed, error };
  }

  if (activity.orphan && !alive) {
    // Only genuine user messages are safe to re-fire. A
    // permission_response row's content is the literal string
    // "allowed" / "denied" (see buildPendingResponseEvent), and it's
    // tied to a specific tool_use_id in the now-dead subprocess —
    // there's no way to resume that tool lifecycle in a fresh CLI.
    //
    // `externalEventId` is the other disqualifier. Rows carrying one were
    // mirrored in from a provider transcript, not sent from this app: a
    // session running in the user's terminal, paused on their question, is
    // supposed to sit there waiting for them. Re-firing it would start an
    // agent turn nobody asked this app for, against a transcript another
    // process owns. Only this app's own sends (externalEventId null) are
    // ours to retry.
    //
    // A chat still mirroring an import is disqualified outright, whatever the
    // row looks like. It has no provider session to resume, so a dispatch
    // would spawn a fresh agent with none of the context the transcript
    // shows — the exact silent fork the import gate exists to prevent, and
    // an automated trigger must not walk through that gate on the user's
    // behalf.
    const isMirroredImport = isImportMirror(session);
    const isRedispatchable =
      activity.orphan.role === 'user'
      && activity.orphan.source === 'user'
      && !activity.orphan.externalEventId
      && !isMirroredImport;
    if (agentDeliveryForEvent(activity.orphan.id)) {
      if (options.redispatchOrphans) void import('@/lib/coordination/service').then(({ drainAgentCoordination }) => drainAgentCoordination());
      return { classification: 'dead', fixes, redispatched: false, replayed, error };
    }
    const resultOperation = workResultOperationMetadata(activity.orphan.raw);
    if (resultOperation) {
      // Feature messages are admitted through their conditional durable run.
      // Generic orphan recovery must never replay cancelled/disabled work or
      // resurrect an interrupted reviewer under a new runtime.
      const run = workResultOperationForMessage(activity.orphan.id);
      if (run?.status === 'queued' && options.redispatchOrphans) {
        const { dispatchQueuedWorkResultOperations } = await import('@/lib/work-results/runtime');
        void dispatchQueuedWorkResultOperations(sessionId);
      }
      return { classification: 'dead', fixes, redispatched: false, replayed, error };
    }
    if (options.redispatchOrphans && isRedispatchable) {
      const now = Date.now();
      const last = redispatchThrottle.lastAttempt.get(sessionId) ?? 0;
      if (!options.force && now - last < REDISPATCH_COOLDOWN_MS) {
        // Recent attempt already fired (succeeded or failed) — don't
        // pile on. The next sweep after the cooldown will retry.
        return { classification: 'dead', fixes, redispatched, replayed, error };
      }
      redispatchThrottle.lastAttempt.set(sessionId, now);
      try {
        const orphan = activity.orphan;
        const actor = actorOfMessage(orphan.senderSessionId);
        const message = await messageForAgent(orphan, actor);
        if (!message) return { classification: 'dead', fixes: [...fixes, 'did the goal command'], redispatched, replayed, error };
        // Fire-and-forget: awaiting the full turn would block the
        // sweep for minutes. Errors are logged and the throttle
        // prevents thrash if dispatch keeps failing.
        // The orphan's own id: if the original send did reach a connected
        // device's queue, this finds that command instead of sending twice.
        // Refused before anything took it, as a fresh send would be, it is
        // final: the chat says why, and no later check sends it again.
        let taken = false;
        void dispatch(sessionId, message.labeled, {
          ...message.options,
          sourceEventId: orphan.id,
          actor,
          onTaken: () => { taken = true; },
        }).catch((err) => {
          console.error(`[health] orphan redispatch failed for ${sessionId}:`, err);
          if (!taken) recordSendRefused(sessionId, orphan.id, `This message wasn't sent: ${err instanceof Error ? err.message : String(err)}`);
        });
        redispatched = true;
        fixes.push('re-fired orphan user message');
      } catch (err) {
        console.error(`[health] orphan redispatch setup failed for ${sessionId}:`, err);
      }
    }
    return { classification: 'dead', fixes, redispatched, replayed, error };
  }

  if (!alive && wasRunning) {
    // Subprocess gone, no orphan to re-fire — still classify as
    // dead so callers (rail) can refresh.
    return { classification: 'dead', fixes, redispatched, replayed, error };
  }

  if (activity.orphan && alive) {
    // Subprocess looks alive AND no recent activity AND the user is
    // waiting on a response. Could be a slow real turn or wedged —
    // we don't auto-recover because re-firing might race the live
    // turn. Caller decides whether to surface this to the user.
    return { classification: 'ambiguous', fixes, redispatched, replayed, error };
  }

  return { classification: 'healthy', fixes, redispatched, replayed, error };
}

interface ActivityProbe {
  /** True iff any agent event landed within RECENT_ACTIVITY_MS. */
  hasRecentAgentEvent: boolean;
  /**
   * Latest user-side row (user message or permission_response) with
   * no follow-up agent activity, or null. Identifies a user message
   * that never reached Claude — those are safe to re-fire because
   * the content is the user's own.
   */
  orphan: ChatEventRecord | null;
}

function inspectActivity(recentDesc: ChatEventRecord[]): ActivityProbe {
  if (recentDesc.length === 0) {
    return { hasRecentAgentEvent: false, orphan: null };
  }
  const now = Date.now();
  let hasRecentAgentEvent = false;
  for (const e of recentDesc) {
    if (!AGENT_ACTIVITY_SOURCES.has(e.source as ChatEventSource)) continue;
    const age = now - new Date(e.createdAt).getTime();
    if (age <= RECENT_ACTIVITY_MS) {
      hasRecentAgentEvent = true;
      break;
    }
  }

  // Orphan = latest interesting row is user-side with no agent event
  // afterwards. Walk newest-first; the first interesting event we
  // hit decides the outcome.
  let orphan: ChatEventRecord | null = null;
  for (const e of recentDesc) {
    // The newest message was refused or done without the agent: final, not an orphan.
    if (isSettledWithoutAgent(e)) break;
    if (e.role === 'user' || e.source === 'permission_response') {
      orphan = e;
      break;
    }
    if (AGENT_ACTIVITY_SOURCES.has(e.source as ChatEventSource) || e.source === 'result') {
      // Newest event is agent activity or turn end — not an orphan.
      break;
    }
  }

  return { hasRecentAgentEvent, orphan };
}

/** How far back a startup looks for work a restart cut off. A crash loop can
 * keep a Home down for hours before it starts again. */
const CUT_OFF_WINDOW_MS = 24 * 60 * 60_000;

/** The facts about a chat that `cutOffUnseen` reads. */
export interface CutOffFacts {
  lastViewedAt: string | null;
  unreadMarkerAt: string | null;
  lastOutcomeEventAt: string | null;
}

const time = (value: string | null | undefined) => (value ? Date.parse(value) : 0) || 0;

/**
 * The last thing a chat did before a restart cut its turn off, or null when
 * none was. Its newest turn event, read newest first, is the agent at work (a
 * reply, thinking, a tool, a permission question whose prompt died with the
 * server) or the person's own message sent from this app, not a turn's end,
 * and it happened in the last day. The caller rules out chats the startup sent
 * again, chats on another device and import mirrors.
 */
export function cutOffAt(recentDesc: ChatEventRecord[], now = Date.now()): ChatEventRecord | null {
  for (const e of recentDesc) {
    if (isSettledWithoutAgent(e)) return null;
    const fromPerson = e.role === 'user' || e.source === 'permission_response';
    if (!fromPerson && !AGENT_ACTIVITY_SOURCES.has(e.source as ChatEventSource) && e.source !== 'result') continue;
    if (e.source === 'result') return null;
    // Only a person's message says where it came from: this app's sends carry
    // no ID, and one mirrored from a terminal does. Every other row has an ID
    // of this app's own: `parseStreamEvent` on agent events, and
    // `pending-response:` on an answer to a permission prompt.
    if (e.role === 'user' && e.externalEventId) return null;
    return now - time(e.createdAt) > CUT_OFF_WINDOW_MS ? null : e;
  }
  return null;
}

/**
 * Whether a chat cut off there must show as needing the person
 * (docs/always-on-spec.md 6.3): it was after they last looked, and the chat
 * doesn't already show as unread, so a restart never adds noise or moves a
 * chat that already asks for them.
 */
export function cutOffUnseen(lastEvent: ChatEventRecord, session: CutOffFacts): boolean {
  const seen = Math.max(time(session.lastViewedAt), time(session.unreadMarkerAt));
  const unread = Math.max(time(session.lastOutcomeEventAt), time(session.unreadMarkerAt)) > time(session.lastViewedAt);
  return time(lastEvent.createdAt) > seen && !unread;
}

// Exported only for tests.
export const _internals = {
  inspectActivity,
  RECENT_ACTIVITY_MS,
  AGENT_ACTIVITY_SOURCES,
};
