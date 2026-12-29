/**
 * What the home knows about running a chat on a given device
 * (docs/homes-build.md, P2.4): a harness's capabilities there, and the
 * folder the chat runs in there. For the home's own device both come from
 * here. For a connected device, the capabilities come from its worker's
 * last heartbeat and the folder from its placement or its setup report: the
 * home never looks for a connected device's paths on its own disk.
 */

import type { ChatSessionWithExecution } from '@/db/types';
import type { ChatPlacement } from '@/lib/db/queries';
import { getWorkspaceSetup, getDevice, getWorkerKeyId } from '@/lib/db/queries';
import { doesntRunAgents, setupProblem, setupUsable } from '@/lib/setups/run-on';
import { getHarnessRuntime } from '@/lib/harness/runtime';
import type { HarnessId } from '@/lib/harness/registry';

export interface HarnessCapabilities {
  sessions: boolean;
  /** Why sessions aren't available, when they aren't. */
  sessionsReason: string | null;
  concurrentSend: boolean;
  strictMcpIsolation: boolean;
  planMode: boolean;
  modelVariants: boolean;
  reasoningEffort: boolean;
  serviceTiers: boolean;
  ultracode: boolean;
  /** Why Ultracode isn't available, when the device says. */
  ultracodeReason: string | null;
  /** Going on from an earlier point of a conversation, in a copy. */
  fork: boolean;
}

export async function harnessCapabilitiesOn(
  placement: Pick<ChatPlacement, 'deviceId' | 'isHome'>,
  harness: HarnessId,
  cwd?: string,
): Promise<HarnessCapabilities> {
  if (placement.isHome) {
    const runtime = await getHarnessRuntime(harness, { cwd });
    const c = runtime.capabilities;
    return {
      sessions: c.sessions.supported,
      sessionsReason: c.sessions.reason ?? null,
      concurrentSend: c.concurrentSend.supported,
      strictMcpIsolation: c.strictMcpIsolation.supported,
      planMode: c.planMode.supported,
      modelVariants: c.modelVariants.supported,
      reasoningEffort: c.reasoningEffort.supported,
      serviceTiers: c.serviceTiers?.supported === true,
      ultracode: c.ultracode?.supported === true,
      ultracodeReason: c.ultracode?.reason ?? null,
      fork: c.fork?.supported === true,
    };
  }
  const device = getDevice(placement.deviceId);
  const name = device?.name ?? 'that device';
  const report = device?.harnesses?.find((h) => h.harness === harness);
  const supported = (key: string) => report?.capabilities[key]?.supported === true;
  if (!report || report.binary.status !== 'supported') {
    return {
      sessions: false,
      // A device that doesn't run agents has reported nothing: that's the reason to give.
      sessionsReason: device && !getWorkerKeyId(device.id)
        ? doesntRunAgents(name)
        : report
          ? `${harness} isn't usable on ${name} (${report.binary.status}).`
          : `${name} hasn't reported ${harness}. Connect its worker, or install ${harness} there.`,
      concurrentSend: false,
      strictMcpIsolation: false,
      planMode: false,
      modelVariants: false,
      reasoningEffort: false,
      serviceTiers: false,
      ultracode: false,
      ultracodeReason: null,
      fork: false,
    };
  }
  return {
    sessions: supported('sessions'),
    sessionsReason: supported('sessions') ? null : report.capabilities.sessions?.reason ?? `${harness} sessions aren't available on ${name}.`,
    concurrentSend: supported('concurrentSend'),
    strictMcpIsolation: supported('strictMcpIsolation'),
    planMode: supported('planMode'),
    modelVariants: supported('modelVariants'),
    reasoningEffort: supported('reasoningEffort'),
    serviceTiers: supported('serviceTiers'),
    ultracode: supported('ultracode'),
    ultracodeReason: report.capabilities.ultracode?.reason ?? null,
    fork: supported('fork'),
  };
}

/**
 * The folder a chat runs in on a connected device: its execution's
 * worktree there (or, while that's being prepared, the promise of it), or
 * for an agent's main chat, the agent's folder as that device reported it.
 * A problem names what's missing.
 */
export function workingFolderOn(
  placement: ChatPlacement,
  session: Pick<ChatSessionWithExecution, 'type' | 'workspaceId' | 'executionId'> & { surfaceKind?: string | null },
): { cwd: string } | { preparing: string } | { problem: string } {
  const name = getDevice(placement.deviceId)?.name ?? 'that device';
  if (placement.executionId) {
    // Not prepared yet: the worktree it's preparing there, once it has.
    return placement.worktreePath ? { cwd: placement.worktreePath } : { preparing: placement.executionId };
  }
  if ((session.type === 'coordinator' || session.surfaceKind === 'result_review') && session.workspaceId) {
    const setup = getWorkspaceSetup(session.workspaceId, placement.deviceId);
    if (setup && setupUsable(setup.status)) return { cwd: setup.sourcePath };
    return {
      problem: setup ? setupProblem(`This agent's folder on ${name}`, setup) : `This agent isn't on ${name} yet. Set it up there first.`,
    };
  }
  return { problem: `Only an agent's work runs on ${name}. This chat runs where your Ri runs.` };
}
