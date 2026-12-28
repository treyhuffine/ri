/**
 * Ri goes down with chats at work and comes back, as a stop and a start of the
 * real server leave things: harnesses gone, nothing said about their turns, runs
 * settled first and then the startup sweep. `update` is one somebody asked for
 * now, which notes the chats at work before it ends them.
 */
import { vi } from 'vitest';
import type { FakeHarness } from './fake-harness';

export async function restartRi(fake: FakeHarness, { update }: { update: boolean }) {
  const q = await import('@/lib/db/queries');
  const executor = await import('@/lib/executor/adapter');
  const { closeAllSessions } = await import('@/lib/runner/local-runner');
  const { leaveTurnsToNextServer } = await import('@/lib/runner/sink');
  const { installHomeSink } = await import('@/lib/executor/home-sink');
  const { endedChats, saveEndedChats } = await import('@/lib/service/ended-chats');
  const { workingChats } = await import('@/lib/sessions/working-chats');
  const { runnerState } = await import('@/lib/runner/live-state');
  if (update) saveEndedChats(workingChats());
  for (const session of fake.sessions) session.emit = async () => {};
  leaveTurnsToNextServer();
  await closeAllSessions();
  await vi.waitFor(() => { if (runnerState.harnessSessions.size) throw new Error('A harness is still open'); });
  executor._resetExecutorState();
  installHomeSink();
  q.reapStaleRunningRuns(endedChats());
  const { reconcileAllSessions } = await import('@/lib/executor/reconcile');
  return reconcileAllSessions({ markInterrupted: true });
}
