/** A working chat is told to keep a plan, in the way its harness delivers instructions. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createTestHome, type TestHome } from '@/test/fixtures/home';
import { installFakeHarness, type FakeHarness } from '@/test/fixtures/fake-harness';
import * as q from '@/lib/db/queries';
import { planInstructions } from '@/lib/executions/plan-instructions';
import type { HarnessId } from '@/lib/harness/registry';
import { buildSessionSpec } from './session-spec';

vi.mock('@/lib/integrations/server-instructions', () => ({ chatConnectorInstructions: async () => '' }));
vi.setConfig({ testTimeout: 60_000 });

let home: TestHome;
let fake: FakeHarness;
beforeEach(async () => { home = await createTestHome({ prefix: 'ri-spec-plan-' }); });
afterEach(async () => {
  fake?.restore();
  await home.cleanup();
});

function spec(harness: HarnessId, sessionType: 'execution' | 'coordinator') {
  fake = installFakeHarness(harness);
  const workspace = sessionType === 'execution' ? q.createWorkspace({ name: 'App', cwd: home.root, isGit: false, filesToCopy: [] }) : null;
  const execution = workspace ? q.createExecution({ workspaceId: workspace.id }) : null;
  return buildSessionSpec({
    chatSessionId: q.createChatSession({ type: sessionType, harness, status: 'active', workspaceId: workspace?.id ?? null }).id,
    harness, cwd: home.root, sessionType, workspaceId: workspace?.id ?? null, executionId: execution?.id ?? null, surfaceKind: null, surfaceRef: null,
    existingExternalSessionId: null, permissionMode: 'auto_all', prePlanMode: null, model: null, modelVariant: null, effort: null,
  });
}

it('goes with the session instructions on Claude and Codex', async () => {
  expect((await spec('claude', 'execution')).instructions).toContain(planInstructions('claude'));
  fake.restore();
  expect((await spec('codex', 'execution')).instructions).toContain(planInstructions('codex'));
});

it('goes with each message on OpenCode, which drops session instructions', async () => {
  const built = await spec('opencode', 'execution');
  expect(built.messagePreamble).toContain(planInstructions('opencode'));
  expect(built.instructions ?? '').not.toContain('Keep a plan');
});

it('leaves Ri\'s main chat alone', async () => {
  const built = await spec('claude', 'coordinator');
  expect(`${built.instructions ?? ''}${built.messagePreamble ?? ''}`).not.toContain('Keep a plan');
});
