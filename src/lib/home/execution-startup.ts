/** Recovery and process hygiene shared by both Home kinds. Never replays a send. */
import { getDbPath } from '@/lib/config/paths';
import { processState } from '@/lib/process-state';
import { perfScope } from '@/lib/perf/recorder';

const recovery = processState('runner:startup-recovery', () => new Map<string, string>());
export function executionRecoveryProblem() { return recovery.get(getDbPath()) ?? null; }

/** Optional cleanup never prevents the Home serving content. Known surviving
 * process records quarantine their chats. Unreadable or otherwise unsafe
 * recovery disables AI until a successful startup retry. `carryingOn` is the
 * chats an update ended, whose work the caller's startup sweep takes up again. */
export async function startHomeExecutionRuntime({ carryingOn }: { carryingOn?: ReadonlySet<string> } = {}) {
  const root = getDbPath();
  recovery.delete(root);
  async function step(name: string, action: () => unknown | Promise<unknown>, requiredForAi = false) {
    try { await action(); }
    catch (error) {
      console.warn(`[runner] ${name} failed`, error);
      if (requiredForAi && !recovery.has(root)) recovery.set(root, `AI is unavailable because ${name} failed. Restart Ri after fixing the problem. ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  await step('stopping leftover harnesses', async () => {
    const { stopOrphanedHarnesses, HarnessProcessRecoveryError } = await import('@/lib/runner/harness-processes');
    try { await stopOrphanedHarnesses(); }
    catch (error) {
      if (!(error instanceof HarnessProcessRecoveryError)) throw error;
      const { setCloseUnconfirmed } = await import('@/lib/runner/local-runner');
      for (const problem of error.problems) setCloseUnconfirmed(problem.chatId, true, problem.message);
    }
  }, true);
  await step('installing harness exit cleanup', async () => (await import('@/lib/runner/harness-processes')).installHarnessExitHook(), true);
  await step('recovering result operations', async () => (await import('@/lib/work-results/runtime')).recoverWorkResultOperations(), true);
  await step('reconciling result capabilities', async () => (await import('@/lib/work-results/runtime')).reconcileWorkResultCapabilities(), true);
  await step('settling interrupted runs', async () => (await import('@/lib/db/queries')).reapStaleRunningRuns(carryingOn));
  await step('resetting setup scripts', async () => (await import('@/lib/db/queries')).resetOrphanedSetupScripts());
  await step('finishing interrupted restores and turns', async () => {
    // What it finds is reported to the home like any turn.
    (await import('@/lib/executor/home-sink')).installHomeSink();
    await (await import('@/lib/turn-snapshots/device')).recoverSnapshots();
  });
  await step('starting snapshot cleanup', async () => void (await import('@/lib/turn-snapshots/device')).startSnapshotCleanup());
  void step('stopping leftover previews', async () => (await import('@/lib/preview/pid-store')).sweepOrphans());
  await step('registering preview providers', async () => { await import('@/lib/preview/providers'); });
  await step('starting preview cleanup', async () => (await import('@/lib/preview/service')).startIdleEvictLoop());
  await step('installing preview exit cleanup', async () => (await import('@/lib/preview/shutdown')).installShutdownHook());
  const timers = processState('runner:idle-sweeps', () => new Map<string, ReturnType<typeof setInterval>>());
  if (!timers.has(root)) {
    const timer = setInterval(() => {
      void perfScope('timer:idle-sessions', async () => {
        await (await import('@/lib/executor/adapter')).closeIdleSessions();
      }).catch(error => console.warn('[runner] idle cleanup failed', error));
    }, 60_000);
    timer.unref?.();
    timers.set(root, timer);
  }
  return { ready: !recovery.has(root), reason: recovery.get(root) ?? null };
}
