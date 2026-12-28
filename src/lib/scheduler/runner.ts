/**
 * Scheduler runner — owns the 60s tick, the boot recovery, and the
 * dispatch chokepoint. Started from `instrumentation.ts` once per Node
 * process; the tick is `unref`'d so a stuck trigger doesn't keep the
 * process alive at shutdown.
 *
 * The tick body, in order:
 *   1. acquire scheduler lock (single-process safety against slow ticks)
 *   2. select enabled triggers whose `next_run_at <= now`
 *   3. for each, advance `next_run_at` BEFORE dispatch (at-most-once)
 *   4. honor active-hours window — outside hours = skip the slot, but
 *      we still advance so we don't busy-loop on the same row
 *   5. enforce per-trigger + per-execution concurrency before kicking
 *      the dispatch (see `runs.dispatchRun`)
 *   6. release the lock — dispatched runs continue async, the tick
 *      finishes immediately.
 *
 * What is NOT in this file: provider invocation, cost capture,
 * summary/artifact-ref capture — those land in `runs/dispatch.ts` and
 * `executor/adapter.ts`. The runner just decides "should this row fire
 * now" and hands work off.
 */

import { assertPersonalCapability } from '@/lib/home/authority';
import { withActivity, MaintenanceError } from '@/lib/service/maintenance';
import { perfScope } from '@/lib/perf/recorder';
import {
  acquireSchedulerLock,
  peekLockHolderPid,
  releaseLockIfOwnedSync,
  releaseSchedulerLock,
} from './lock';
import { computeNextRun, isWithinActiveHours } from './cron';
import {
  advanceTriggerNextRun,
  listChatsWithDueScheduledMessages,
  listDueTriggers,
} from '@/lib/db/queries';
import { drainQueue } from '@/lib/sessions/message-queue-state';
import type { TriggerRecord } from '@/db/types';
import { dispatchRun, oneTimeFireMustWait } from '@/lib/runs/dispatch';

const TICK_INTERVAL_MS = 60_000;
const STARTUP_DELAY_MS = 5_000;

interface RunnerState {
  interval: NodeJS.Timeout | null;
  ticking: boolean;
  /** How many ticks have run since boot — useful for tests + telemetry. */
  tickCount: number;
  /** Last logged lock-holder pid; suppresses repeated identical warnings. */
  lastReportedLockHolder: number | null;
}

const STATE_KEY = Symbol.for('@ri/scheduler-runner-state');
const globalRef = globalThis as unknown as { [STATE_KEY]?: RunnerState };
if (!globalRef[STATE_KEY]) {
  globalRef[STATE_KEY] = {
    interval: null,
    ticking: false,
    tickCount: 0,
    lastReportedLockHolder: null,
  };
} else if (globalRef[STATE_KEY].lastReportedLockHolder === undefined) {
  // HMR migration from an older shape.
  globalRef[STATE_KEY].lastReportedLockHolder = null;
}
const state = globalRef[STATE_KEY]!;

/**
 * Install process-level shutdown hooks so an orderly stop (SIGTERM /
 * SIGINT / `process.exit`) releases the file lock owned by this pid.
 * Without this the 5-minute stale window would always swallow a
 * graceful restart; with it, a fresh boot immediately holds the lock.
 *
 * Best-effort: failures inside the hook are swallowed because we're
 * already on the exit path and there's no graceful surface to report
 * them on.
 */
let shutdownHooksInstalled = false;
function installSchedulerShutdownHooks(): void {
  if (shutdownHooksInstalled) return;
  shutdownHooksInstalled = true;
  const release = () => {
    try { releaseLockIfOwnedSync(); } catch { /* exit path */ }
  };
  process.once('SIGTERM', () => {
    release();
    // Don't call process.exit — other shutdown hooks (preview teardown,
    // graceful HTTP close) are also chained off SIGTERM. They'll exit
    // naturally; we just need our lock gone.
  });
  process.once('SIGINT', release);
  process.once('beforeExit', release);
  process.once('exit', release);
}

/**
 * Start the periodic tick. Idempotent — safe to call from
 * `instrumentation.ts` even on HMR re-init. Returns the running state's
 * `tickCount` so tests can wait for a known number of ticks.
 */
export function startScheduler(): void {
  // A team space has no schedules (docs/homes-spec.md §9.2).
  assertPersonalCapability('Schedules');
  installSchedulerShutdownHooks();
  if (state.interval) return;
  // Runs the last process left were settled before anything could start one
  // (`startHomeExecutionRuntime`). One under way by now is this process's own.
  void import('@/lib/work-results/runtime').then(({ recoverWorkResultOperations, reconcileWorkResultCapabilities }) => {
    recoverWorkResultOperations();
    reconcileWorkResultCapabilities();
  }).catch((error) => console.warn('[scheduler] result recovery failed', error));

  // Defer first tick a few seconds so DB migrations and lazy modules
  // finish before we go banging on the triggers table.
  const tick = () => void perfScope('timer:scheduler', () => runTick());
  const initial = setTimeout(() => {
    tick();
    state.interval = setInterval(tick, TICK_INTERVAL_MS);
    state.interval.unref?.();
  }, STARTUP_DELAY_MS);
  initial.unref?.();
}

export function stopScheduler(): void {
  if (state.interval) {
    clearInterval(state.interval);
    state.interval = null;
  }
}

/**
 * Single tick body, exported for tests + manual invocation in dev. Does
 * not loop. Returns the number of dispatches it kicked off.
 */
export async function runTick(now: Date = new Date()): Promise<number> {
  try { return await withActivity(() => runAdmittedTick(now)); }
  catch (error) {
    if (error instanceof MaintenanceError) return 0;
    // The timer discards this promise, so this is the only place a failed tick
    // can be seen. What was due stays due, and the next tick picks it up.
    console.error('[scheduler] tick failed:', error);
    return 0;
  }
}

async function runAdmittedTick(now: Date): Promise<number> {
  if (state.ticking) return 0;
  state.ticking = true;
  // Everything after the flag runs inside this try. On 2026-11-02 a full disk
  // made the lock file fail to open outside it, the flag stayed set, and every
  // tick returned here for 18 hours, until the server restarted.
  try {
    const lock = acquireSchedulerLock();
    if (!lock) {
      // Another process / a slow previous tick still holds the file lock.
      // Log who once per minute so a stuck or duplicate scheduler is
      // visible in the log instead of silently dropping every fire.
      const holder = peekLockHolderPid();
      if (holder !== state.lastReportedLockHolder) {
        console.warn(
          `[scheduler] tick skipped, lock held by pid ${holder ?? 'unknown'}`,
        );
        state.lastReportedLockHolder = holder;
      }
      return 0;
    }
    // Reset the holder memo so a subsequent contention gets its own log.
    state.lastReportedLockHolder = null;
    let dispatched = 0;
    try {
      state.tickCount++;
      const due = listDueTriggers(now);
      for (const trigger of due) {
        try {
          const fired = await processTrigger(trigger, now);
          if (fired) dispatched++;
        } catch (err) {
          // One bad row can't break the tick — log and move on.
          console.error(`[scheduler] tick failed for trigger ${trigger.id}:`, err);
        }
      }
      // Messages a person scheduled (Send later) or Ri queued for a usage
      // limit's reset, whose time has come (docs/send-later.md). Each chat's
      // queue sends them as soon as the chat is quiet. The sends carry on
      // without the tick, so a slow one never holds the next.
      for (const chatSessionId of listChatsWithDueScheduledMessages(now.toISOString())) {
        void drainQueue(chatSessionId).catch((err) => console.error(`[scheduler] scheduled message for ${chatSessionId} failed:`, err));
      }
    } finally {
      releaseSchedulerLock(lock);
    }
    return dispatched;
  } finally {
    state.ticking = false;
  }
}

/**
 * Drive a single trigger's fire decision: advance next_run_at first,
 * skip-if-outside-active-hours, then call into the dispatch layer.
 *
 * Always advances next_run_at before dispatch — that's the at-most-once
 * guarantee. A crash between advance and dispatch loses the slot; a
 * crash between dispatch start and result leaves the run in `running`
 * and the boot reaper marks it failed.
 *
 * Webhook triggers don't fire from the tick (their next_run_at is
 * NULL); this function is a no-op for them by virtue of the listDue
 * query.
 */
async function processTrigger(trigger: TriggerRecord, now: Date): Promise<boolean> {
  // Left due and untouched, so the next tick asks again.
  if (oneTimeFireMustWait(trigger)) return false;

  // Compute the next fire POST-dispatch so an already-fired `at` slot
  // doesn't loop on its own past `runAt`. Passing `lastFiredAt: now`
  // models the world after we fire: for `at` that returns null (one-
  // off complete), for `every` that returns base+interval, and for
  // `cron` it ignores lastFiredAt and resolves the next slot after
  // `now` — all the right answers in one shape.
  const nextRunAt = computeNextRun(
    { ...trigger, lastFiredAt: now.toISOString() },
    now,
  );
  advanceTriggerNextRun(trigger.id, nextRunAt, now.toISOString());

  // Active-hours skip — the slot is consumed (we already advanced
  // next_run_at) so we don't busy-loop on the same row at the next tick.
  if (!isWithinActiveHours(trigger, now)) {
    return false;
  }

  await dispatchRun({
    trigger,
    triggerKind: trigger.kind === 'webhook' ? 'webhook' : trigger.kind,
    triggerPayload: null,
    // The slot this fire was due, read before it advanced, not when the tick
    // got to it: how late a run started is what this column is for.
    scheduledFor: trigger.nextRunAt ?? now.toISOString(),
  });
  return true;
}

/** Diagnostic. */
export function getSchedulerStats(): { tickCount: number; ticking: boolean; running: boolean } {
  return {
    tickCount: state.tickCount,
    ticking: state.ticking,
    running: state.interval != null,
  };
}
