/**
 * Set a computer up once (docs/multi-device-spec.md, item 3): what setting
 * every agent up on one computer would do, so one dialog can do it together
 * instead of one agent's Setup tab at a time.
 *
 * Each agent gets one state. Ready: it's set up there and can take work.
 * Use a copy: a clone of its repository is already there, found by its Git
 * remote. Copy from Git: it has a remote and no copy was found. Needs you:
 * anything that needs a choice (no remote, a linked folder to choose, a
 * folder there gone missing), which the single-agent setup handles.
 *
 * Applying stays the single-agent setup, per agent: this only plans.
 */

import { getDevice, getHome, getWorkspaceSetup, listEnrolledDeviceIds, listWorkspaces } from '@/lib/db/queries';
import { isDeviceConnected } from '@/lib/workers/hub';
import { setupProblem, setupUsable } from './run-on';
import { planSetup, SetupUnavailableError } from './set-up-agent';

export type AgentSetupState = 'ready' | 'use_copy' | 'copy' | 'needs_you';

export interface AgentSetupRow {
  agentId: string;
  agentName: string;
  state: AgentSetupState;
  /** Where it is or will be: its folder there, the copy found, or where a copy goes. */
  folder: string | null;
  /** What needs a choice, for `needs_you`. */
  reason: string | null;
}

export interface DeviceSetupPlan {
  device: { id: string; name: string };
  agents: AgentSetupRow[];
}

/** How many agents are planned at once: each asks the computer a short question. */
const AT_ONCE = 4;

export async function planAgentsOn(deviceId: string): Promise<DeviceSetupPlan> {
  const device = getDevice(deviceId);
  if (!device || device.status !== 'active') throw new SetupUnavailableError('That computer is no longer connected to this Ri.');
  const isHome = deviceId === getHome()?.hostDeviceId;
  if (!isHome && !listEnrolledDeviceIds().has(deviceId)) throw new SetupUnavailableError(`${device.name} doesn't run agents yet.`);
  if (!isHome && !isDeviceConnected(deviceId)) {
    throw new SetupUnavailableError(`${device.name} isn't connected right now. Open it, then try again.`);
  }
  const agents = listWorkspaces({ status: 'active' }).sort((a, b) => a.name.localeCompare(b.name));
  const rows: AgentSetupRow[] = new Array(agents.length);
  let next = 0;
  const work = async () => {
    for (let i = next++; i < agents.length; i = next++) rows[i] = await planOne(agents[i]!, deviceId);
  };
  await Promise.all(Array.from({ length: Math.min(AT_ONCE, agents.length) }, work));
  return { device: { id: device.id, name: device.name }, agents: rows };
}

async function planOne(agent: { id: string; name: string }, deviceId: string): Promise<AgentSetupRow> {
  const row = (state: AgentSetupState, folder: string | null, reason: string | null = null): AgentSetupRow => ({
    agentId: agent.id,
    agentName: agent.name,
    state,
    folder,
    reason,
  });
  const setup = getWorkspaceSetup(agent.id, deviceId);
  if (setup) {
    return setupUsable(setup.status) ? row('ready', setup.sourcePath) : row('needs_you', setup.sourcePath, setupProblem(`Its folder there`, setup));
  }
  try {
    const plan = await planSetup(agent.id, deviceId);
    if (plan.copyAt) return row('use_copy', plan.copyAt);
    if (!plan.remote) return row('needs_you', null, `${agent.name} has no Git remote to copy it from. Choose the folder it's in.`);
    const toChoose = plan.references.filter((r) => !r.comesAlong).map((r) => r.alias);
    if (toChoose.length) return row('needs_you', null, `Choose where ${toChoose.join(', ')} ${toChoose.length === 1 ? 'is' : 'are'} on that computer.`);
    return row('copy', plan.defaultFolder);
  } catch (err) {
    return row('needs_you', null, err instanceof Error ? err.message : String(err));
  }
}
