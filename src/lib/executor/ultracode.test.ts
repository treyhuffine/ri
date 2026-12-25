import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getProvider } from '@agentex/agent';
import { createTestHome, type TestHome } from '@/test/fixtures/home';
import { installFakeHarness, type FakeHarness } from '@/test/fixtures/fake-harness';
import type { OperationContext } from '@/lib/server/operation';
import type { HarnessId } from '@/lib/harness/registry';

/** Claude Code's Ultracode, from the switch to what the harness is started with. */
let home: TestHome;
const fakes: FakeHarness[] = [];
const ctx: OperationContext = {
  headers: new Headers(), url: 'http://localhost', nextUrl: new URL('http://localhost'), signal: new AbortController().signal,
};
const efforts = ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'] as const;

function install(harness: HarnessId) {
  const fake = installFakeHarness(harness);
  fakes.push(fake);
  return fake;
}

beforeEach(async () => {
  home = await createTestHome({ prefix: 'ri-ultracode-' });
  fakes.length = 0;
});
afterEach(async () => {
  (await import('./adapter'))._resetExecutorState();
  for (const fake of fakes) fake.restore();
  await home?.cleanup();
});

/** Claude with a model that can use Ultracode and one that can't. */
function claude() {
  const fake = install('claude');
  getProvider('claude').listModels = async () => [
    { id: 'opus', name: 'Opus', supportedEfforts: [...efforts], defaultEffort: 'high', supportsUltracode: true },
    { id: 'haiku', name: 'Haiku', supportedEfforts: ['low', 'medium', 'high'], defaultEffort: 'medium', supportsUltracode: false },
  ];
  return fake;
}

/** The computer still has a Claude Code from before the switch, which lists no support. */
async function oldClaude() {
  const fake = claude();
  const provider = getProvider('claude');
  const auth = await provider.resolveAuth({});
  provider.resolveAuth = async () => ({ ...auth, binary: { ...auth.binary, version: '2.1.283 (Claude Code)' } });
  provider.listModels = async () => [{ id: 'opus', name: 'Opus', supportedEfforts: [...efforts] }];
  const { clearHarnessRuntimeCache } = await import('@/lib/harness/runtime');
  const { clearHarnessModelCache } = await import('@/lib/harness/model-discovery');
  clearHarnessRuntimeCache();
  clearHarnessModelCache('claude');
  return fake;
}

const patch = async (id: string, body: Record<string, unknown>) => {
  const { PATCH } = await import('@/lib/server/operations/sessions/[id]');
  const answer = await PATCH({ params: { id }, body } as never, ctx);
  return { status: answer.status, body: answer.ok ? answer.data : answer.body };
};
const act = async (name: string, input: Record<string, unknown>) => {
  const { actions } = await import('@/lib/actions/registry');
  return actions.find(action => action.name === name)!.handler({ remote: false }, input as never);
};

describe('what a chat starts with', () => {
  it('is off unless asked for, and refused where the model or harness can’t use it', async () => {
    claude();
    const { resolveStartSelection } = await import('@/lib/harness/start-selection');
    expect(await resolveStartSelection({ providerId: 'claude', model: 'opus' })).toMatchObject({ ultracode: false });
    expect(await resolveStartSelection({ providerId: 'claude', model: 'opus', effort: 'low', ultracode: true })).toMatchObject({ effort: 'low', ultracode: true });
    expect(await resolveStartSelection({ providerId: 'claude', model: 'opus', effort: 'ultra' })).toMatchObject({ effort: 'xhigh', ultracode: true });
    await expect(resolveStartSelection({ providerId: 'claude', model: 'haiku', ultracode: true })).rejects.toThrow('can\'t use Ultracode');
    await expect(resolveStartSelection({ providerId: 'codex', ultracode: true })).rejects.toThrow('Codex doesn\'t have Ultracode');
  });

  it('follows the home’s default, which a chat can turn off and a model without it drops', async () => {
    claude();
    const q = await import('@/lib/db/queries');
    const { resolveStartSelection } = await import('@/lib/harness/start-selection');
    q.setHomeDefaultSelection({ harness: 'claude', model: 'opus', variant: null, effort: 'high', serviceTier: null, ultracode: true });
    expect(await resolveStartSelection({})).toMatchObject({ model: 'opus', effort: 'high', ultracode: true });
    expect(await resolveStartSelection({ ultracode: false })).toMatchObject({ ultracode: false });
    expect(await resolveStartSelection({ model: 'haiku' })).toMatchObject({ model: 'haiku', ultracode: false });
  });
});

describe('what reaches the harness', () => {
  it('sends it on, then off, resuming the same conversation', async () => {
    const fake = claude();
    const q = await import('@/lib/db/queries');
    const { dispatch } = await import('./adapter');
    const chat = q.createChatSession({ type: 'coordinator', harness: 'claude', model: 'opus', effort: 'low', ultracode: true });
    await dispatch(chat.id, 'First turn');
    const original = fake.latest();
    expect(original.ctx.config).toMatchObject({ effort: 'low', ultracode: true });
    const native = q.getChatSession(chat.id)!.externalSessionId;

    expect((await patch(chat.id, { ultracode: false })).status).toBe(200);
    await dispatch(chat.id, 'Second turn');
    expect(original.state).toBe('closed');
    expect(fake.sessions).toHaveLength(2);
    // Off is said out loud, so the person's own Claude settings can't turn it back on.
    expect(fake.latest().ctx.config).toMatchObject({ effort: 'low', ultracode: false });
    expect(fake.latest().ctx.sessionParams?.sessionId).toBe(native);
  });

  it('sends off for a chat from before the switch', async () => {
    const fake = claude();
    const q = await import('@/lib/db/queries');
    const { dispatch } = await import('./adapter');
    const chat = q.createChatSession({ type: 'coordinator', harness: 'claude', model: 'opus' });
    q.updateChatSession(chat.id, { ultracode: null });
    await dispatch(chat.id, 'Hello');
    expect(fake.latest().ctx.config?.ultracode).toBe(false);
  });

  it('sends Codex nothing, and leaves its ultra effort alone', async () => {
    const fake = install('codex');
    getProvider('codex').listModels = async () => [{ id: 'gpt-6.1-sol', name: 'Sol', supportedEfforts: ['high', 'ultra'] }];
    const q = await import('@/lib/db/queries');
    const { dispatch } = await import('./adapter');
    const chat = q.createChatSession({ type: 'coordinator', harness: 'codex', model: 'gpt-6.1-sol', effort: 'ultra' });
    await dispatch(chat.id, 'Hello');
    expect(fake.latest().ctx.config?.effort).toBe('ultra');
    expect(fake.latest().ctx.config).not.toHaveProperty('ultracode');
  });

  it('stops before anything runs on a Claude Code too old for the switch, and says what to do', async () => {
    const fake = await oldClaude();
    const q = await import('@/lib/db/queries');
    const { dispatch } = await import('./adapter');
    const chat = q.createChatSession({ type: 'coordinator', harness: 'claude', model: 'opus', effort: 'xhigh', ultracode: true });
    await expect(dispatch(chat.id, 'Must not run')).rejects.toThrow('Update Claude Code or turn Ultracode off');
    expect(fake.sessions).toHaveLength(0);
    // The way out works on that Claude Code too.
    expect((await patch(chat.id, { ultracode: false })).status).toBe(200);
    await dispatch(chat.id, 'Runs now');
    expect(fake.latest().ctx.config).toMatchObject({ effort: 'xhigh', ultracode: false });
  });
});

describe('changing a chat', () => {
  it('turns it on beside the effort, or from the old ultra effort', async () => {
    claude();
    const q = await import('@/lib/db/queries');
    const chat = q.createChatSession({ type: 'coordinator', harness: 'claude', model: 'opus', effort: 'low' });
    expect((await patch(chat.id, { ultracode: true })).status).toBe(200);
    expect(q.getChatSession(chat.id)).toMatchObject({ effort: 'low', ultracode: true });
    await patch(chat.id, { effort: 'max' });
    expect(q.getChatSession(chat.id)).toMatchObject({ effort: 'max', ultracode: true });
    await patch(chat.id, { ultracode: false });
    expect((await patch(chat.id, { effort: 'ultra' })).status).toBe(200);
    expect(q.getChatSession(chat.id)).toMatchObject({ effort: 'xhigh', ultracode: true });
  });

  it('refuses it on a model that can’t use it, and drops it on the way to one', async () => {
    claude();
    const q = await import('@/lib/db/queries');
    const chat = q.createChatSession({ type: 'coordinator', harness: 'claude', model: 'opus', effort: 'high', ultracode: true });
    expect((await patch(chat.id, { model: 'haiku' })).status).toBe(200);
    expect(q.getChatSession(chat.id)).toMatchObject({ model: 'haiku', ultracode: false });
    const refused = await patch(chat.id, { ultracode: true });
    expect(refused.status).toBe(400);
    expect(refused.body).toMatchObject({ error: 'Haiku can\'t use Ultracode. Choose another model or leave it off.' });
    expect(q.getChatSession(chat.id)?.ultracode).toBe(false);
  });

  it('refuses it on a Claude Code too old for the switch', async () => {
    await oldClaude();
    const q = await import('@/lib/db/queries');
    const chat = q.createChatSession({ type: 'coordinator', harness: 'claude', model: 'opus', effort: 'high' });
    const refused = await patch(chat.id, { ultracode: true });
    expect(refused.status).toBe(409);
    expect(refused.body).toMatchObject({ error: expect.stringContaining('2.1.284') });
    expect(q.getChatSession(chat.id)?.ultracode).toBe(false);
  });

  it('waits for the running turn', async () => {
    const fake = claude();
    const q = await import('@/lib/db/queries');
    const { dispatch, isRunning } = await import('./adapter');
    let finish!: () => void;
    const working = new Promise<void>(resolve => { finish = resolve; });
    fake.onTurn(async () => { await working; });
    const chat = q.createChatSession({ type: 'coordinator', harness: 'claude', model: 'opus', effort: 'high' });
    const turn = dispatch(chat.id, 'Work');
    await vi.waitFor(() => expect(isRunning(chat.id)).toBe(true));
    expect((await patch(chat.id, { ultracode: true })).status).toBe(409);
    expect(q.getChatSession(chat.id)?.ultracode).toBeFalsy();
    finish();
    await turn;
  });

  it('comes along to a new chat on the same harness, and not to another', async () => {
    claude();
    install('codex');
    const q = await import('@/lib/db/queries');
    const { POST } = await import('@/lib/server/operations/sessions/[id]/new-chat');
    const workspace = q.createWorkspace({ name: 'Agent', cwd: home.root, isGit: false });
    const { session } = q.createExecutionWithChat({ workspaceId: workspace.id, harness: 'claude', label: null, model: 'opus', effort: 'low', ultracode: true, permissionMode: 'ask' });
    // An empty chat is reused, so each one has been written in.
    const start = async (body: Record<string, unknown>) => {
      q.insertChatEvent({ sessionId: session.id, role: 'user', source: 'user', content: 'Hello', createdAt: new Date().toISOString() });
      const answer = await POST({ params: { id: session.id }, body } as never, ctx);
      if (!answer.ok) throw new Error(JSON.stringify(answer.body));
      return (answer.data as { session: Record<string, unknown> }).session;
    };
    expect(await start({})).toMatchObject({ harness: 'claude', effort: 'low', ultracode: true });
    expect(await start({ ultracode: false })).toMatchObject({ harness: 'claude', ultracode: false });
    expect(await start({ providerId: 'codex' })).toMatchObject({ harness: 'codex', ultracode: false });
  });
});

describe('schedules and the heartbeat', () => {
  it('carries a schedule’s Ultracode into its runs', async () => {
    const fake = claude();
    const q = await import('@/lib/db/queries');
    const { dispatchRun } = await import('@/lib/runs/dispatch');
    const { trigger } = await act('create_trigger', { name: 'Nightly', prompt: 'Go', targetKind: 'coordinator', kind: 'manual', provider: 'claude', model: 'opus', effort: 'low', ultracode: true }) as { trigger: { id: string } };
    const fire = await dispatchRun({ trigger: q.getTrigger(trigger.id)!, triggerKind: 'manual' });
    await vi.waitFor(() => expect(q.getRun(fire.run.id)?.status).toBe('completed'), { timeout: 15_000 });
    expect(q.getChatSession(fire.chatSession!.id)).toMatchObject({ effort: 'low', ultracode: true });
    expect(fake.latest().ctx.config).toMatchObject({ effort: 'low', ultracode: true });
  });

  it('stays off on a schedule that never asked, whatever the default says', async () => {
    const fake = claude();
    const q = await import('@/lib/db/queries');
    const { dispatchRun } = await import('@/lib/runs/dispatch');
    q.setHomeDefaultSelection({ harness: 'claude', model: 'opus', variant: null, effort: 'xhigh', ultracode: true });
    const { trigger } = await act('create_trigger', { name: 'Nightly', prompt: 'Go', targetKind: 'coordinator', kind: 'manual' }) as { trigger: { id: string } };
    expect(q.getTrigger(trigger.id)?.ultracode).toBe(false);
    const fire = await dispatchRun({ trigger: q.getTrigger(trigger.id)!, triggerKind: 'manual' });
    await vi.waitFor(() => expect(q.getRun(fire.run.id)?.status).toBe('completed'), { timeout: 15_000 });
    expect(fake.latest().ctx.config).toMatchObject({ ultracode: false });
  });

  it('refuses it for Codex and for a model that can’t use it', async () => {
    claude();
    install('codex');
    const base = { name: 'Nightly', prompt: 'Go', targetKind: 'coordinator', kind: 'manual', ultracode: true };
    await expect(act('create_trigger', { ...base, provider: 'codex' })).rejects.toThrow('Codex doesn\'t have Ultracode');
    await expect(act('create_trigger', { ...base, provider: 'claude', model: 'haiku' })).rejects.toThrow('can\'t use Ultracode');
  });

  it.each(['update_trigger', 'update_heartbeat'])('%s keeps it on the same model and drops it with one that can’t use it', async name => {
    claude();
    install('codex');
    const q = await import('@/lib/db/queries');
    const { ensureHeartbeatTrigger } = await import('@/lib/heartbeat/trigger');
    const trigger = name === 'update_heartbeat' ? (await ensureHeartbeatTrigger())!
      : q.createTrigger({ name: 'Nightly', targetKind: 'coordinator', harness: 'claude', prompt: 'Go', kind: 'manual' });
    q.updateTrigger(trigger.id, { harness: 'claude', model: 'opus', effort: 'low', ultracode: false });
    const change = (input: Record<string, unknown>) => act(name, { ...(name === 'update_trigger' ? { id: trigger.id } : {}), ...input });
    await change({ ultracode: true });
    await change({ effort: 'high' });
    expect(q.getTrigger(trigger.id)).toMatchObject({ effort: 'high', ultracode: true });
    await change({ model: 'haiku' });
    expect(q.getTrigger(trigger.id)).toMatchObject({ model: 'haiku', ultracode: false });
    await expect(change({ ultracode: true })).rejects.toThrow('can\'t use Ultracode');
    await change({ model: 'opus', effort: 'ultra' });
    expect(q.getTrigger(trigger.id)).toMatchObject({ effort: 'xhigh', ultracode: true });
    await change({ provider: 'codex' });
    expect(q.getTrigger(trigger.id)).toMatchObject({ harness: 'codex', ultracode: false });
  });
});
