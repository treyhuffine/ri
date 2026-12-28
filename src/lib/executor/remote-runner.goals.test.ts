/** Goals on a connected device (docs/goals.md): only where its Ri can be given one. */
import { beforeEach, expect, it, vi } from 'vitest';
import type { SendRequest, SessionSpec } from '@/lib/runner/types';

const mocks = vi.hoisted(() => ({ connected: true, capable: false, queue: vi.fn(() => ({ id: 'command' })), wake: vi.fn() }));
vi.mock('@/lib/db/queries', () => ({ chatPlacement: () => ({ deviceId: 'laptop', generation: 1, executionId: 'execution' }), queueWorkerCommand: mocks.queue }));
vi.mock('@/lib/workers/hub', () => ({ isDeviceConnected: () => mocks.connected, deviceSupportsCapability: () => mocks.capable, wakeDevice: mocks.wake }));
vi.mock('./live-state', () => ({ listForSession: () => [] }));
import { remoteRunnerFor } from './remote-runner';

const request: SendRequest = {
  chatSessionId: 'chat', message: 'Ship it', selectedSkillNames: [], turnId: 'turn', runId: null, spec: {} as SessionSpec,
  goal: { objective: 'Ship it' }, goalStatus: 'paused',
};
beforeEach(() => { mocks.connected = true; mocks.capable = false; vi.clearAllMocks(); });

it('refuses a goal on a connected device with an older Ri, before anything is queued', async () => {
  await expect(remoteRunnerFor('laptop').send(request)).rejects.toMatchObject({ code: 'unsupported', message: expect.stringContaining('Update Ri') });
  expect(mocks.queue).not.toHaveBeenCalled();
  // It never had one, so there's nothing to clear there either.
  await remoteRunnerFor('laptop').clearGoal('chat');
  expect(mocks.queue).not.toHaveBeenCalled();
});

it('sends the goal, and where the home has it, to a device that takes it', async () => {
  mocks.capable = true;
  await expect(remoteRunnerFor('laptop').send(request)).resolves.toMatchObject({ status: 'queued' });
  expect(mocks.queue).toHaveBeenCalledWith(expect.objectContaining({ kind: 'send', payload: expect.objectContaining({ goal: { objective: 'Ship it' }, goalStatus: 'paused' }) }));
  await remoteRunnerFor('laptop').clearGoal('chat');
  expect(mocks.queue).toHaveBeenLastCalledWith(expect.objectContaining({ kind: 'clear_goal' }));
});

it('still sends an ordinary message to an older device', async () => {
  await expect(remoteRunnerFor('laptop').send({ ...request, goal: null })).resolves.toMatchObject({ status: 'queued' });
});
