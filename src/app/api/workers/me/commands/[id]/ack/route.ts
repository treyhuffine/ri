/**
 * A worker's acknowledgement of a command (docs/homes-build.md, P2 protocol
 * and P2.3): delivered, failed, stale or uncertain. Sent only after the
 * worker journaled the command's outcome, and resent until the home confirms
 * it, so this is idempotent and answers with the state the home holds.
 *
 * A send that didn't reach its harness (failed, stale, or uncertain) never
 * produces a turn result, so its run is finished here, in the same
 * transaction as the acknowledgement (P2.4). A prepared execution records
 * its worktree on its placement and, when its agent has a setup script,
 * queues it as its own command. A setup script's outcome is recorded on the
 * execution.
 */

import { z } from 'zod';
import {
  ackWorkerCommand,
  getWorkerCommand,
  markPlacementPrepared,
  queueWorkerCommand,
  recordExecutionSetupError,
  setExecutionSetupScript,
} from '@/lib/db/queries';
import type { WorkerCommandRecord } from '@/db/types';
import { wakeDevice } from '@/lib/workers/hub';
import type { PreparePayload, PrepareResult, SetupScriptPayload } from '@/lib/worker/handlers';
import { inTransaction } from '@/lib/effects/after-commit';
import { readWorkerBody, requireWorker } from '@/lib/workers/route-auth';
import { settleUndelivered } from '@/lib/workers/undelivered';
import { announceDelivery } from '@/lib/workers/delivery';

const body = z.object({
  state: z.enum(['delivered', 'failed', 'stale', 'uncertain']),
  result: z.unknown().optional(),
  error: z.string().max(4000).nullable().optional(),
});

function recordPrepared(command: WorkerCommandRecord, after: { tasks: Array<() => void> }): void {
  if (!command.executionId || command.generation === null) return;
  // A transfer's preparation is the transfer's to act on (P4.2), not the
  // execution's: it still runs where it did until ownership changes.
  if ((command.payload as PreparePayload).transfer) return;
  if (command.state !== 'delivered') {
    recordExecutionSetupError(command.executionId, command.error ?? 'The device could not prepare this execution.');
    return;
  }
  const prepared = command.result as PrepareResult;
  const placement = markPlacementPrepared(command.executionId, command.generation, prepared);
  const { workspace, live } = command.payload as PreparePayload;
  // The setup script is for a fresh worktree. Decided by how the execution
  // was prepared, never by comparing this home's paths with the device's:
  // live mode and a plain folder work in the agent's own folder there.
  const isolated = prepared.isolated === true && !live && workspace.isGit;
  if (!placement || !workspace.setupCommand?.trim() || !isolated) return;
  const script: SetupScriptPayload = {
    script: 'setup',
    workspaceId: workspace.id,
    command: workspace.setupCommand,
    worktreePath: prepared.worktreePath,
    branchName: prepared.branchName,
  };
  queueWorkerCommand({
    deviceId: command.deviceId,
    kind: 'run_script',
    payload: script,
    actor: { source: 'system' },
    executionId: command.executionId,
    chatSessionId: command.chatSessionId,
    generation: command.generation,
  });
  setExecutionSetupScript(command.executionId, 'running', null);
  after.tasks.push(() => wakeDevice(command.deviceId));
}

function recordSetupScript(command: WorkerCommandRecord): void {
  if (!command.executionId || (command.payload as { script?: string } | null)?.script !== 'setup') return;
  if ((command.payload as { transferId?: string }).transferId) return;
  if (command.state === 'delivered') {
    const outcome = command.result as { ok: boolean; output: string };
    setExecutionSetupScript(command.executionId, outcome.ok ? 'done' : 'failed', outcome.ok ? null : outcome.output);
  } else {
    setExecutionSetupScript(command.executionId, 'failed', command.error ?? 'The setup script did not run.');
  }
}

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const read = await readWorkerBody(request);
  if (read instanceof Response) return read;
  // After the last await, and nothing awaits from here to the writes.
  const worker = requireWorker(request.headers);
  if (worker instanceof Response) return worker;
  const parsed = body.safeParse(read.json);
  if (!parsed.success) {
    return Response.json({ error: 'invalid_params', message: parsed.error.issues[0]?.message }, { status: 400 });
  }
  const ack = parsed.data;
  const command = inTransaction((after) => {
    const before = getWorkerCommand(id);
    const recorded = ackWorkerCommand(worker.device.id, id, ack);
    if (!recorded || !before || before.state === recorded.state) return recorded;
    settleUndelivered(recorded, after);
    if (recorded.kind === 'prepare') recordPrepared(recorded, after);
    if (recorded.kind === 'run_script') recordSetupScript(recorded);
    return recorded;
  });
  if (!command) return Response.json({ error: 'not_found', message: 'This device has no such command.' }, { status: 404 });
  // A send's message shows as delivered (P3.2).
  announceDelivery(command);
  return Response.json({ state: command.state });
}
