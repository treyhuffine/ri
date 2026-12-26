/**
 * The runner for a chat that runs on a connected device
 * (docs/homes-build.md, P2.4). Each call becomes a durable command for that
 * device's worker, stamped with the chat's placement generation, and
 * returns once it's saved: the worker delivers it when it has it (at once
 * when connected), and what happens comes back through its event journal.
 * So a send is `queued`, not `delivered`, and a stop is `queued`, not yet
 * closed. A message to a device that's asleep waits, saved.
 */

import type { UserInputResponse } from '@agentex/agent';
import type { WorkerCommandActor, WorkerCommandKind } from '@/db/types';
import { chatPlacement, queueWorkerCommand } from '@/lib/db/queries';
import { answerRefusal } from '@/lib/runner/pending';
import { ExecutorError } from '@/lib/runner/errors';
import { parseSkillReferences } from '@/lib/agent-skills/parse-invocation';
import type { ExecutionRunner, PermissionApprovalOptions } from '@/lib/runner/types';
import { deviceSupportsCapability, isDeviceConnected, wakeDevice } from '@/lib/workers/hub';
import type { SendPayload } from '@/lib/workers/protocol';
import { listForSession } from './live-state';

/** A device whose Ri can be given a goal (docs/goals.md). */
export const GOALS_CAPABILITY = 'goals.v1';
export const GOALS_NEED_UPDATE = 'Update Ri on the connected device before giving a chat there a goal.';

const SYSTEM: WorkerCommandActor = { source: 'system' };

export function remoteRunnerFor(deviceId: string): ExecutionRunner {
  const queue = (
    chatSessionId: string,
    kind: WorkerCommandKind,
    payload: unknown,
    extra: { actor?: WorkerCommandActor; sourceEventId?: string | null } = {},
  ) => {
    const placement = chatPlacement(chatSessionId);
    if (!placement || placement.deviceId !== deviceId) {
      throw new Error(`That chat doesn't run on this device any more.`);
    }
    const command = queueWorkerCommand({
      deviceId,
      kind,
      payload,
      actor: extra.actor ?? SYSTEM,
      chatSessionId,
      executionId: placement.executionId,
      generation: placement.generation,
      sourceEventId: extra.sourceEventId ?? null,
    });
    wakeDevice(deviceId);
    return command;
  };

  return {
    async generateTitle(chatSessionId, request) { queue(chatSessionId, 'generate_title', request); },
    async setTitle(chatSessionId, title, revision) { queue(chatSessionId, 'set_title', { title, revision }); },
    async recycle(chatSessionId) { queue(chatSessionId, 'recycle', null); },
    async send(req) {
      // A device elsewhere may have no session for the chat yet, or a
      // stale one: it always gets the spec.
      if (!req.spec) return { status: 'needs_spec' };
      const selectedCount = req.selectedSkillNames?.length ?? parseSkillReferences(req.message).length;
      if (selectedCount > 0 && isDeviceConnected(deviceId) && !deviceSupportsCapability(deviceId, 'skills.selection.v1')) {
        throw new ExecutorError('unsupported', 'Update Ri on the connected device before using selected skills.');
      }
      if (req.goal && isDeviceConnected(deviceId) && !deviceSupportsCapability(deviceId, GOALS_CAPABILITY)) {
        throw new ExecutorError('unsupported', GOALS_NEED_UPDATE);
      }
      const payload: SendPayload = {
        spec: req.spec,
        message: req.message,
        selectedSkillNames: req.selectedSkillNames,
        turnId: req.turnId,
        runId: req.runId,
        attachments: req.files ?? [],
        goal: req.goal, goalStatus: req.goalStatus,
        coordinationAdmission: req.coordinationAdmission, coordinationDeliveryIds: req.coordinationDeliveryIds, sourceEventId: req.sourceEventId,
      };
      const command = queue(req.chatSessionId, 'send', payload, { actor: req.actor, sourceEventId: req.sourceEventId });
      return { status: 'queued', commandId: command.id };
    },
    async interrupt(chatSessionId, actor) {
      queue(chatSessionId, 'interrupt', null, { actor });
    },
    async stopTask(chatSessionId, taskId, actor) {
      queue(chatSessionId, 'stop_task', { taskId }, { actor });
      return { stopped: false, queued: true };
    },
    async clearGoal(chatSessionId, actor) {
      // An older one never had the goal, and would refuse the command.
      if (isDeviceConnected(deviceId) && !deviceSupportsCapability(deviceId, GOALS_CAPABILITY)) return;
      queue(chatSessionId, 'clear_goal', null, { actor });
    },
    async stop(chatSessionId, actor) {
      queue(chatSessionId, 'stop', null, { actor });
      return { closed: false, queued: true };
    },
    answerPendingInput(chatSessionId: string, requestId: string, response: UserInputResponse, actor: WorkerCommandActor, options?: PermissionApprovalOptions) {
      // Only a prompt this chat raised, as its device last reported, and
      // only an answer this actor may give. The worker checks both again.
      const pending = listForSession(chatSessionId).find((p) => p.requestId === requestId);
      if (!pending) return { ok: false };
      const refused = answerRefusal(pending, response, actor);
      if (refused) return { ok: false, refused };
      if (options?.enableAutoMode && (actor.source !== 'human' || pending.kind !== 'permission' || !response.allow)) {
        return { ok: false, refused: 'Only a person approving a tool can turn on Auto mode.' };
      }
      if (options?.enableAutoMode && !deviceSupportsCapability(deviceId, 'permissions.auto.v1')) {
        return { ok: false, refused: 'Update Ri on the connected device before turning on Auto from this card. Allow once is still available.' };
      }
      queue(chatSessionId, 'answer_pending_input', { requestId, response, ...(options ? { options } : {}) }, { actor });
      return { ok: true, pending };
    },
  };
}
