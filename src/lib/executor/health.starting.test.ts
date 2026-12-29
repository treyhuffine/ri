import type { SessionContext, StreamEvent } from '@agentex/agent';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * A harness can take seconds to start, and opening its chat in the meantime
 * checks the chat's health. There's no session to find yet, which isn't the
 * same as one that died: taking it for dead threw away the whole reply.
 */
const mock = vi.hoisted(() => ({ createSession: vi.fn() }));
vi.mock('@agentex/agent', async (original) => ({
  ...await original<typeof import('@agentex/agent')>(),
  getProvider: () => ({ type: 'claude', createSession: mock.createSession }),
  listInstalledSkills: async () => [],
}));
vi.mock('@/lib/harness/model-discovery', () => ({
  getHarnessModelCatalog: async () => [{ id: 'opus' }],
  resolveHarnessSelection: async () => ({ providerId: 'claude', model: 'opus', variant: null, effort: null }),
}));
vi.mock('@/lib/harness/runtime', () => ({
  runtimeContextForHarness: async () => ({ config: {}, env: {} }),
  getHarnessRuntime: async () => ({ capabilities: {
    sessions: { supported: true }, planMode: { supported: true }, mcp: { supported: false }, strictMcpIsolation: { supported: false },
    concurrentSend: { supported: true }, modelVariants: { supported: false }, reasoningEffort: { supported: false },
  } }),
}));
vi.mock('@/lib/coordinator/harness-surface', async (original) => ({
  ...await original<typeof import('@/lib/coordinator/harness-surface')>(),
  installCoordinatorSurface: async () => {}, coordinatorSessionConfig: () => ({}), integrationsMcpServer: () => null, browserMcpServer: () => null,
}));

let root: string;
let previous: Record<string, string | undefined>;
let q: typeof import('@/lib/db/queries');
let executor: typeof import('./adapter');

beforeEach(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'ri-health-starting-'));
  previous = Object.fromEntries(['RI_ROOT', 'RI_DB_PATH', 'RI_WORK_DIR', 'RI_CONFIG_DIR', 'RI_MIRROR_DISABLED'].map((key) => [key, process.env[key]]));
  Object.assign(process.env, { RI_ROOT: root, RI_DB_PATH: path.join(root, 'data.db'), RI_WORK_DIR: path.join(root, '.work'), RI_CONFIG_DIR: path.join(root, '.config'), RI_MIRROR_DISABLED: '1' });
  vi.resetModules(); vi.clearAllMocks();
  q = await import('@/lib/db/queries');
  executor = await import('./adapter');
  executor._resetExecutorState();
});

afterEach(async () => {
  executor._resetExecutorState();
  (await import('@/lib/db')).resetDb();
  for (const [key, value] of Object.entries(previous)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
  fs.rmSync(root, { recursive: true, force: true });
});

it('keeps the reply of a chat whose health is checked while its harness is starting', async () => {
  const { healthCheckSession } = await import('./health');
  const chat = q.createChatSession({ type: 'content', harness: 'claude' });
  const message = q.insertChatEvent({ sessionId: chat.id, role: 'user', source: 'user', content: 'Plan the week' })!;
  const started = Promise.withResolvers<void>();
  let harness!: SessionContext;
  mock.createSession.mockImplementation(async (context: SessionContext) => {
    harness = context;
    await started.promise;
    return {
      sessionId: 'native-1', close: async () => {}, interrupt: async () => {},
      send: async () => {
        await harness.onEvent?.({ type: 'assistant', providerType: 'claude', eventId: 'reply-1', timestamp: new Date().toISOString(), text: 'Here is the week.', sessionId: 'native-1' } as unknown as StreamEvent);
        return { result: Promise.resolve({ status: 'completed', summary: null }) };
      },
    };
  });

  const sent = executor.dispatch(chat.id, 'Plan the week', { sourceEventId: message.id });
  await vi.waitFor(() => expect(mock.createSession).toHaveBeenCalled());
  const report = await healthCheckSession(chat.id);
  expect(report).toMatchObject({ classification: 'ambiguous', fixes: [], redispatched: false });
  expect(executor.isRunning(chat.id)).toBe(true);

  started.resolve();
  await sent;
  await vi.waitFor(() => expect(executor.listRunningSessions()).toHaveLength(0));
  expect(q.listChatEvents(chat.id).filter((event) => event.source === 'agent').map((event) => event.content)).toEqual(['Here is the week.']);
  expect(mock.createSession).toHaveBeenCalledOnce();
});
