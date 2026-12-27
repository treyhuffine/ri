import { afterEach, beforeEach, expect, it } from 'vitest';
import { createTestHome, type TestHome } from '@/test/fixtures/home';
import * as q from '@/lib/db/queries';

let home: TestHome;
let chatId: string;
beforeEach(async () => {
  home = await createTestHome();
  const workspace = q.createWorkspace({ name: 'Garden', cwd: home.root, isGit: false });
  chatId = q.createExecutionWithChat({ workspaceId: workspace.id, harness: 'claude', label: null }).session.id;
});
afterEach(async () => { await home.cleanup(); });

function run(chatSessionId: string | null = chatId, triggerId: string | null = null) {
  const { id } = q.createRun({ harness: 'claude', triggerKind: triggerId ? 'cron' : 'manual', triggerId, chatSessionId });
  q.markRunStarted(id);
  return id;
}
const FAILED = { status: 'failed', errorCode: 'process_restart', statusReason: null };

it('keeps the runs of the chats that carry on, and fails every other one', () => {
  const [carried, other] = [run(), run(null)];
  expect(q.reapStaleRunningRuns(new Set([chatId]))).toBe(1);
  expect(q.getRun(carried)).toMatchObject({ status: 'queued', statusReason: q.ENDED_BY_UPDATE });
  expect(q.getRun(other)).toMatchObject(FAILED);
  // The chat's next turn is this run's, and starts it again.
  expect(q.takeRunEndedByUpdate(chatId)?.id).toBe(carried);
  expect(q.markRunStarted(carried)).toMatchObject({ status: 'running', statusReason: null });
  expect(q.takeRunEndedByUpdate(chatId)).toBeNull();
});

it('gives the next turn the run somebody waits on, and ends the ones that rode along', () => {
  const trigger = q.createTrigger({ name: 'Watering', targetKind: 'workspace', harness: 'claude', prompt: 'Check the beds', kind: 'cron', cronExpression: '0 9 * * *' });
  const [scheduled, typed] = [run(chatId, trigger.id), run()];
  q.reapStaleRunningRuns(new Set([chatId]));
  expect(q.takeRunEndedByUpdate(chatId)?.id).toBe(scheduled);
  expect(q.getRun(typed)).toMatchObject(FAILED);
});

it('fails them when the server goes down again before the chat carried on', () => {
  const id = run();
  q.reapStaleRunningRuns(new Set([chatId]));
  // The list was taken, so the next start doesn't have it.
  expect(q.reapStaleRunningRuns()).toBe(1);
  expect(q.getRun(id)).toMatchObject(FAILED);
});

it('fails them when nothing carries the chat on, and leaves a run that did', () => {
  const id = run();
  q.reapStaleRunningRuns(new Set([chatId]));
  q.failRunsEndedByUpdate(chatId);
  expect(q.getRun(id)).toMatchObject(FAILED);
  const under = run();
  q.failRunsEndedByUpdate(chatId);
  expect(q.getRun(under)?.status).toBe('running');
});
