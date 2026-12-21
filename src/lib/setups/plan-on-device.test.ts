/**
 * Set a computer up once (docs/multi-device-spec.md, item 3): one plan for
 * every agent on a computer. A clone of a project already on that computer
 * is found by its Git remote, never by its name alone, and used as it is.
 * The computer's side runs through the real worker handler, in-process.
 */

import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestDevice, createTestHome, type TestDevice, type TestHome } from '@/test/fixtures/home';
import { createTwoDeviceLayout, type TwoDeviceLayout } from '@/test/fixtures/git';
import type { CommandJournal } from '@/lib/worker/command-journal';

vi.setConfig({ testTimeout: 30_000 });

const hub = vi.hoisted(() => ({ connected: true }));
vi.mock('@/lib/workers/hub', async (original) => {
  const real = await original<typeof import('@/lib/workers/hub')>();
  return {
    ...real,
    isDeviceConnected: () => hub.connected,
    sendToWorker: () => hub.connected,
    requestWorker: async (deviceId: string, kind: string, payload: unknown) => {
      if (!hub.connected) throw new real.WorkerUnavailableError(deviceId);
      const { executionRequests } = await import('@/lib/worker/handlers');
      return executionRequests({ journal: {} as CommandJournal, homeId: (globalThis as { __homeId?: string }).__homeId! })(kind as never, payload);
    },
  };
});

let home: TestHome;
let layout: TwoDeviceLayout;
let laptop: TestDevice;
let laptopId: string;

beforeEach(async () => {
  hub.connected = true;
  home = await createTestHome({ prefix: 'ri-plan-on-device-' });
  layout = createTwoDeviceLayout();
  laptop = createTestDevice('laptop');
  const identity = await import('@/lib/home/identity');
  identity.resetHomeIdentityCache();
  (globalThis as { __homeId?: string }).__homeId = identity.ensureHomeIdentity().home.id;
  const q = await import('@/lib/db/queries');
  const grant = q.createDeviceGrant({ kind: 'enroll', deviceId: null, deviceName: 'Laptop', createdByApiKeyId: null });
  laptopId = q.redeemEnrollGrant({ secret: grant.secret, name: 'Laptop' }).device.id;
});

afterEach(async () => {
  (await import('@/lib/home/identity')).resetHomeIdentityCache();
  laptop.cleanup();
  layout.cleanup();
  await home.cleanup();
});

/** An agent whose folder on the home is `folder`. */
async function agentAt(name: string, folder: string, isGit = true) {
  const q = await import('@/lib/db/queries');
  const id = q.createWorkspace({ name, cwd: folder, isGit, filesToCopy: [], collapsed: false, skipLiveConfirm: false, browserEnabled: false }).id;
  const { setHomeFolder } = await import('./home-context');
  await setHomeFolder(id, folder);
  return id;
}

describe('planning every agent on a computer', () => {
  it('finds a clone already there beside its other agents, by its Git remote', async () => {
    const appId = await agentAt('App', layout.mini.app);
    const otherId = await agentAt('Library', layout.mini.agentex);
    // On the laptop: the library is set up in ~/work/library, and a clone of the app sits beside it under the home's folder name.
    const { setUpAgentOn } = await import('@/test/fixtures/setups');
    const library = layout.git.clone(layout.agentexRemote, path.join(laptop.userDir, 'work', 'library'));
    await setUpAgentOn(otherId, laptopId, library);
    const clone = layout.git.clone(layout.appRemote, path.join(laptop.userDir, 'work', path.basename(layout.mini.app)));

    const { planAgentsOn } = await import('./plan-on-device');
    const plan = await planAgentsOn(laptopId);
    expect(plan.agents.find((a) => a.agentId === appId)).toMatchObject({ state: 'use_copy', folder: clone });
    expect(plan.agents.find((a) => a.agentId === otherId)).toMatchObject({ state: 'ready', folder: library });
  });

  it('never offers a folder with the same name holding something else', async () => {
    const appId = await agentAt('App', layout.mini.app);
    const otherId = await agentAt('Library', layout.mini.agentex);
    const { setUpAgentOn } = await import('@/test/fixtures/setups');
    await setUpAgentOn(otherId, laptopId, layout.git.clone(layout.agentexRemote, path.join(laptop.userDir, 'work', 'library')));
    // Same name, different project.
    layout.git.clone(layout.agentexRemote, path.join(laptop.userDir, 'work', path.basename(layout.mini.app)));

    const { planAgentsOn } = await import('./plan-on-device');
    const row = (await planAgentsOn(laptopId)).agents.find((a) => a.agentId === appId);
    expect(row).toMatchObject({ state: 'copy' });
    expect(row!.folder).toMatch(/projects/);
  });

  it('asks the person about an agent with nothing to copy from', async () => {
    const plain = path.join(layout.mini.device.userDir, 'notes');
    fs.mkdirSync(plain, { recursive: true });
    const notesId = await agentAt('Notes', plain, false);
    const { planAgentsOn } = await import('./plan-on-device');
    expect((await planAgentsOn(laptopId)).agents.find((a) => a.agentId === notesId)).toMatchObject({
      state: 'needs_you',
      reason: "Notes has no Git remote to copy it from. Choose the folder it's in.",
    });
  });

  it('says when the computer is away instead of planning', async () => {
    await agentAt('App', layout.mini.app);
    hub.connected = false;
    const { planAgentsOn } = await import('./plan-on-device');
    const { SetupUnavailableError } = await import('./set-up-agent');
    await expect(planAgentsOn(laptopId)).rejects.toBeInstanceOf(SetupUnavailableError);
  });

  it('sets up a found clone as it is, with nothing copied', async () => {
    const appId = await agentAt('App', layout.mini.app);
    const otherId = await agentAt('Library', layout.mini.agentex);
    const { setUpAgentOn } = await import('@/test/fixtures/setups');
    await setUpAgentOn(otherId, laptopId, layout.git.clone(layout.agentexRemote, path.join(laptop.userDir, 'work', 'library')));
    const clone = layout.git.clone(layout.appRemote, path.join(laptop.userDir, 'work', path.basename(layout.mini.app)));
    const { planAgentsOn } = await import('./plan-on-device');
    const row = (await planAgentsOn(laptopId)).agents.find((a) => a.agentId === appId)!;
    const { applySetup } = await import('./set-up-agent');
    const result = await applySetup(appId, laptopId, { how: 'existing', folder: row.folder });
    expect(result).toMatchObject({ folder: clone, copied: [] });
    expect((await planAgentsOn(laptopId)).agents.find((a) => a.agentId === appId)).toMatchObject({ state: 'ready' });
  });
});
