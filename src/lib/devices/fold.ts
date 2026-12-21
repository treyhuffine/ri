/**
 * "Same computer as…" (docs/multi-device-spec.md, item 2): fold an entry
 * nothing signs in with any more into the computer it is. An import of a
 * computer's earlier Ri, or a pairing that made a new entry, can leave one
 * computer filed under two: its agents and chats on the old one, its live
 * worker on the new one.
 *
 * The old entry's queue is settled first, in the same transaction: what was
 * waiting for it is cancelled, and what it was sent and never acknowledged
 * becomes uncertain. None of it is ever sent to the computer it folds into.
 * An entry left alone for months can hold old git and shutdown commands for
 * chats archived since, and delivering them later would act on real folders.
 * Then its records move (`foldDeviceRecords`) and it's retired. The live
 * computer's own identity, keys and journals don't change.
 */

import {
  deliveredSendsWithOpenRuns,
  deviceFoldProblem,
  deviceHoldings,
  DeviceFoldError,
  foldDeviceRecords,
  getDevice,
  listWorkspaceSetups,
  retireDeviceCommands,
  type DeviceFoldResult,
  type DeviceHoldings,
} from '@/lib/db/queries';
import { inTransaction } from '@/lib/effects/after-commit';
import { clearDeviceMirror } from '@/lib/executor/remote-live';
import { settleTurn } from '@/lib/executor/turns';
import { publishDeviceUpdated } from '@/lib/realtime/bus';
import { finishRunInTransaction } from '@/lib/runs/finish';
import { announceFolders, checkDeviceFolders } from '@/lib/setups/folders';
import { settleUndelivered } from '@/lib/workers/undelivered';

export { DeviceFoldError };

export interface DeviceFoldPreview {
  /** Why it can't be done, or null. */
  problem: string | null;
  from: { id: string; name: string; lastSeenAt: string | null };
  into: { id: string; name: string };
  /** What moves to `into`. */
  holdings: DeviceHoldings;
  /** Agents both have a folder for: the live computer's is kept. */
  bothHave: number;
}

export function previewDeviceFold(fromId: string, intoId: string): DeviceFoldPreview {
  const from = getDevice(fromId);
  const into = getDevice(intoId);
  if (!from || !into) throw new DeviceFoldError('That computer is no longer here.');
  const live = new Set(listWorkspaceSetups({ deviceId: intoId }).map((s) => s.workspaceId));
  return {
    problem: deviceFoldProblem(fromId, intoId),
    from: { id: from.id, name: from.name, lastSeenAt: from.lastSeenAt },
    into: { id: into.id, name: into.name },
    holdings: deviceHoldings(fromId),
    bothHave: listWorkspaceSetups({ deviceId: fromId }).filter((s) => live.has(s.workspaceId)).length,
  };
}

export interface DeviceFoldOutcome extends DeviceFoldResult {
  /** Instructions that were waiting for the old entry: never sent anywhere. */
  cancelled: number;
  /** Instructions it was sent and never confirmed: they may have run. */
  unconfirmed: number;
}

export function foldDevice(fromId: string, intoId: string): DeviceFoldOutcome {
  const problem = deviceFoldProblem(fromId, intoId);
  if (problem) throw new DeviceFoldError(problem);
  const fromName = getDevice(fromId)!.name;
  const intoName = getDevice(intoId)!.name;
  const reasons = {
    cancelled: `${fromName} is the same computer as ${intoName}. This was never sent there.`,
    uncertain: `${fromName} was sent this and never confirmed it, so it may have run. Check before doing it again.`,
    unreported: `${fromName} started this and never reported how it ended. Check before doing it again.`,
  };
  const result = inTransaction((after) => {
    const settled = retireDeviceCommands(fromId, reasons);
    for (const command of settled) settleUndelivered(command, after);
    // Turns it was running when it stopped answering: nothing will report them.
    for (const send of deliveredSendsWithOpenRuns(fromId)) {
      const { runId, turnId } = (send.payload ?? {}) as { runId?: string | null; turnId?: string };
      if (runId) finishRunInTransaction(runId, { ok: false, errorCode: 'device_turned_off', errorMessage: reasons.unreported }, after);
      if (turnId) after.tasks.push(() => settleTurn(turnId, reasons.unreported));
    }
    const moved = foldDeviceRecords(fromId, intoId, `Same computer as ${intoName}`);
    const cancelled = settled.filter((c) => c.state === 'cancelled').length;
    return { ...moved, cancelled, unconfirmed: settled.length - cancelled };
  });
  clearDeviceMirror(fromId);
  publishDeviceUpdated(fromId);
  publishDeviceUpdated(intoId);
  // The live computer learns its new folders, and checks they're there.
  announceFolders(intoId);
  void checkDeviceFolders(intoId).catch(() => {});
  return result;
}
