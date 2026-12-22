/**
 * One entry per computer (docs/multi-device-spec.md, item 2). An entry that
 * owns work is never revoked out from under it, and an entry nothing signs in
 * with can be folded into the computer it is: its agents and chats move, and
 * what was still waiting for it is cancelled, never sent.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTestHome, type TestHome } from '@/test/fixtures/home';
import { setUpAgentOn } from '@/test/fixtures/setups';

let home: TestHome;

beforeEach(async () => {
  process.env.RI_MIRROR_DISABLED = '1';
  home = await createTestHome({ prefix: 'ri-fold-' });
  (await import('@/lib/home/identity')).resetHomeIdentityCache();
});

afterEach(async () => {
  (await import('@/lib/workers/hub'))._resetWorkerHub();
  (await import('@/lib/home/identity')).resetHomeIdentityCache();
  await home.cleanup();
  delete process.env.RI_MIRROR_DISABLED;
});

/**
 * A laptop filed under two entries: "Imported" holds its agents and chats
 * (from its earlier Ri, with nothing signing in as it), and "Laptop" is the
 * worker it runs now.
 */
async function splitLaptop() {
  const q = await import('@/lib/db/queries');
  const { ensureHomeIdentity } = await import('@/lib/home/identity');
  const { ensureLocalToken } = await import('@/lib/auth/bootstrap');
  const host = ensureHomeIdentity().device;
  ensureLocalToken();
  const imported = q.createDevice({ name: 'Imported', kind: 'computer', platform: null, hostname: null });
  const laptop = q.pairDevice({ name: 'Laptop', kind: 'computer' });
  const grant = q.createDeviceGrant({ kind: 'enroll', deviceId: laptop.device.id, createdByApiKeyId: laptop.key.id });
  q.redeemEnrollGrant({ secret: grant.secret, name: 'Laptop' });

  const agent = (name: string) => q.createWorkspace({ name, cwd: home.root, isGit: false, filesToCopy: [], collapsed: false, skipLiveConfirm: false, browserEnabled: true });
  const onlyOld = agent('Garden planner');
  const both = agent('Fence quotes');
  const onlyLive = agent('Recipes');
  await setUpAgentOn(onlyOld.id, imported.id, '/Users/someone/garden');
  await setUpAgentOn(both.id, imported.id, '/Users/someone/old/fence');
  await setUpAgentOn(both.id, laptop.device.id, '/Users/someone/fence');
  await setUpAgentOn(onlyLive.id, laptop.device.id, '/Users/someone/recipes');
  q.updateWorkspace(onlyOld.id, { defaultDeviceId: imported.id });

  // One chat still open on the old entry, one that ran there and was moved home since.
  const open = q.createExecutionWithChat({ workspaceId: onlyOld.id, harness: 'claude', label: 'Open there' });
  q.createPlacement({ executionId: open.execution.id, deviceId: imported.id, startReason: 'adopted', worktreePath: '/Users/someone/garden' });
  const moved = q.createExecutionWithChat({ workspaceId: onlyOld.id, harness: 'claude', label: 'Moved home' });
  q.createPlacement({ executionId: moved.execution.id, deviceId: imported.id, startReason: 'adopted' });
  q.createPlacement({ executionId: moved.execution.id, deviceId: host.id, startReason: 'continued' });

  // Old instructions it never took: an archive's git step and shutdown, and one sent but never acknowledged.
  const target = { executionId: open.execution.id, chatSessionId: open.session.id, generation: 2 };
  q.queueWorkerCommand({ deviceId: imported.id, kind: 'stop', payload: null, actor: { source: 'system' }, ...target });
  expect(q.takeCommandsForStream(imported.id, 0)).toHaveLength(1);
  q.queueWorkerCommand({ deviceId: imported.id, kind: 'quiesce', payload: null, actor: { source: 'system' }, ...target });
  q.queueWorkerCommand({ deviceId: imported.id, kind: 'git', payload: null, actor: { source: 'system' }, ...target });

  return { q, host, imported, laptop: laptop.device, onlyOld, both, onlyLive, open, moved };
}

describe('an entry that owns work', () => {
  it('is never revoked when its last key moves to another entry', async () => {
    const q = await import('@/lib/db/queries');
    const { ensureHomeIdentity } = await import('@/lib/home/identity');
    ensureHomeIdentity();
    const old = q.pairDevice({ name: 'Old', kind: 'computer' });
    const agent = q.createWorkspace({ name: 'Garden planner', cwd: home.root, isGit: false, filesToCopy: [], collapsed: false, skipLiveConfirm: false, browserEnabled: true });
    await setUpAgentOn(agent.id, old.device.id, '/Users/someone/garden');
    const remembered = q.pairDevice({ name: 'Remembered', kind: 'computer' });
    // A computer connects with a link made for Old while it remembers another entry.
    q.registerDeviceForApiKey({ apiKeyId: old.key.id, name: 'x', deviceId: remembered.device.id });
    expect(q.getDevice(old.device.id)?.status).toBe('active');
    expect(q.listWorkspaceSetups({ deviceId: old.device.id })).toHaveLength(1);
  });
});

describe('Same computer as…', () => {
  it('previews what moves and what is cancelled', async () => {
    const { imported, laptop } = await splitLaptop();
    const { previewDeviceFold } = await import('@/lib/devices/fold');
    expect(previewDeviceFold(imported.id, laptop.id)).toMatchObject({
      problem: null,
      holdings: { agents: 2, chats: 2, openChats: 1, waiting: 2, unconfirmed: 1 },
      bothHave: 1,
    });
  });

  it("moves the agents and chats to the live computer, keeps its own folders, and cancels the old queue unsent", async () => {
    const { q, imported, laptop, onlyOld, both, onlyLive, open, moved } = await splitLaptop();
    // It was the default for new chats before it was paired again.
    q.updateUserState({ defaultDeviceId: imported.id });
    const { foldDevice } = await import('@/lib/devices/fold');
    const result = foldDevice(imported.id, laptop.id);
    // Two never left. The one it was sent may have run there, so it isn't called cancelled.
    expect(result).toMatchObject({ agents: 1, chats: 2, keptLive: 1, cancelled: 2, unconfirmed: 1 });

    expect(q.getDevice(imported.id)?.status).toBe('revoked');
    const setups = new Map(q.listWorkspaceSetups({ deviceId: laptop.id }).map((s) => [s.workspaceId, s.sourcePath]));
    expect(setups).toEqual(new Map([
      [onlyOld.id, '/Users/someone/garden'],
      [both.id, '/Users/someone/fence'],
      [onlyLive.id, '/Users/someone/recipes'],
    ]));
    expect(q.listWorkspaceSetups({ deviceId: imported.id })).toHaveLength(0);
    expect(q.getWorkspace(onlyOld.id)?.defaultDeviceId).toBe(laptop.id);
    expect(q.getUserState()?.defaultDeviceId).toBe(laptop.id);

    // The open chat now belongs to the laptop. History keeps its order.
    expect(q.chatPlacement(open.session.id)).toMatchObject({ deviceId: laptop.id, isHome: false, generation: 2 });
    expect(q.chatPlacement(moved.session.id)).toMatchObject({ isHome: true, generation: 3 });

    // Nothing that waited for the old entry will reach the laptop.
    const old = q.listWorkerCommands(imported.id);
    expect(old.map((c) => c.state).sort()).toEqual(['cancelled', 'cancelled', 'uncertain']);
    expect(old.find((c) => c.state === 'uncertain')?.error).toMatch(/may have run/);
    expect(q.listWorkerCommands(laptop.id, { states: ['queued', 'sent'] })).toHaveLength(0);
  });

  it('is harmless to repeat, and refused for an entry that still signs in, a computer that runs no agents, or the one running Ri', async () => {
    const { q, host, imported, laptop } = await splitLaptop();
    const { foldDevice, DeviceFoldError } = await import('@/lib/devices/fold');
    const signsIn = q.pairDevice({ name: 'Phone', kind: 'phone' });
    const notWorker = q.pairDevice({ name: 'Browser', kind: 'computer' });
    expect(() => foldDevice(signsIn.device.id, laptop.id)).toThrow(DeviceFoldError);
    expect(() => foldDevice(imported.id, notWorker.device.id)).toThrow(/doesn't run agents/);
    expect(() => foldDevice(imported.id, host.id)).toThrow(DeviceFoldError);
    expect(q.getDevice(imported.id)?.status).toBe('active');

    foldDevice(imported.id, laptop.id);
    expect(() => foldDevice(imported.id, laptop.id)).toThrow(/no longer here/);
    expect(q.listWorkspaceSetups({ deviceId: laptop.id })).toHaveLength(3);
  });
});
