import { withStartedChats } from '@/lib/sessions/started-chats';
import { conversationViews } from '@/lib/sessions/view-state';
import { getRequestKey } from '@/lib/auth/request-key';
import { workspaceAuthority, executionOperationFailure } from '@/lib/workspaces/access';
import type { EffortLevel, PermissionMode } from '@/db/types';
import { ActionError } from '@/lib/actions/types';
import { actorFromRequest } from '@/lib/auth/actor';
import { getWorkspace, listWorkspaceExecutions } from '@/lib/db/queries';
import { UnsupportedPermissionModeError } from '@/lib/executor/permission-map';
import { HarnessDisabledError, isKnownHarnessId, KNOWN_HARNESS_IDS } from '@/lib/harness/registry';
import { PERMISSION_MODES } from '@/lib/permissions/modes';
import { reply, searchParams, type OperationContext } from '@/lib/server/operation';
import {
  DeviceUnavailableForDispatch,
  dispatchExecutionSession,
  TaskNotStartableForDispatch,
  WorkspaceNotFoundForDispatch,
} from '@/lib/sessions/dispatch';
import { z as rpcZ } from 'zod/v4';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Compressed when the body is JSON and over ~1KiB; a streamed or
// non-JSON response passes through untouched. See lib/api/compression.ts.

export async function GET(rpcInput: rpcZ.infer<typeof GETInput>, request: OperationContext) {
  try {
    const { id } = rpcInput.params;
    workspaceAuthority(getRequestKey(request.headers), id, 'read');
    // One row per execution (its primary chat), not per chat — the tree
    // collapses an execution's sibling chats into a single named row.
    // `includeArchived` is the launcher's "Show archived" digging deeper into
    // finished work; the rail never asks for it.
    const includeArchived = searchParams(rpcInput.query).get('includeArchived') === 'true';
    const rows = listWorkspaceExecutions(id, { includeArchived });
    return reply(withStartedChats(conversationViews(getRequestKey(request.headers), rows)));
  } catch (err) {
    const denied = executionOperationFailure(err);
    if (denied) return denied;
    console.error('[GET /api/workspaces/:id/sessions]', err);
    return reply({ error: String(err) }, { status: 500 });
  }
}

export async function POST(rpcInput: rpcZ.infer<typeof POSTInput>, request: OperationContext) {
  try {
    const { id } = rpcInput.params;
    workspaceAuthority(getRequestKey(request.headers), id, 'start');
    const body: {
      sessionId?: string;
      label?: string;
      harness?: string;
      model?: string | null;
      modelVariant?: string | null;
      effort?: EffortLevel | null;
      serviceTier?: string | null;
      ultracode?: boolean;
      permissionMode?: PermissionMode;
      baseBranch?: string;
      prNumber?: number | null;
      liveMode?: boolean;
      taskId?: string | null;
      /** Run on this device. Omitted: the agent's default (P3.1). */
      deviceId?: string | null;
    } = rpcInput.body;
    if (!getWorkspace(id)) {
      return reply({ error: 'Workspace not found' }, { status: 404 });
    }
    // Label is optional. Empty/missing → null on the row; the first user
    // message will derive a real label (see /api/sessions/[id]/messages).
    // baseBranch overrides the workspace default — set by the launcher's
    // `base` chip when it came from a branch pick.
    // prNumber wins over baseBranch — set by a PR pick. Server resolves
    // the head via `refs/pull/<N>/head`, which works for forks and PRs
    // the user has never checked out locally.
    // liveMode skips worktree creation entirely — agent runs in the
    // workspace's actual folder on whatever branch is checked out.
    // harness/model/variant/effort come from the launcher's model
    // control; omitted, they fall back to the saved global default.
    // A supplied id becomes a branch name and a worktree path, so it has to
    // be exactly a UUID and nothing else. Reject rather than quietly minting a
    // replacement: the caller sends this precisely because it has already
    // navigated to that id, and a silent substitution would strand it there.
    if (body.sessionId !== undefined && !UUID_RE.test(body.sessionId ?? '')) {
      return reply({ error: 'sessionId must be a UUID' }, { status: 400 });
    }
    if (body.harness !== undefined && !isKnownHarnessId(body.harness)) {
      return reply(
        { error: `Unknown harness: ${String(body.harness)}. Use one of ${KNOWN_HARNESS_IDS.join(', ')}.` },
        { status: 400 },
      );
    }
    if (body.permissionMode !== undefined && !PERMISSION_MODES.includes(body.permissionMode)) {
      return reply({ error: `Invalid permissionMode. Expected one of ${PERMISSION_MODES.join(', ')}.` }, { status: 400 });
    }
    const row = await dispatchExecutionSession({
      workspaceId: id,
      sessionId: typeof body.sessionId === 'string' ? body.sessionId : null,
      label: body.label?.trim() || null,
      harness: body.harness,
      model: body.model ?? null,
      modelVariant: body.modelVariant ?? null,
      effort: body.effort ?? null,
      serviceTier: body.serviceTier ?? null,
      ultracode: body.ultracode,
      permissionMode: body.permissionMode,
      baseBranch: body.baseBranch?.trim() || null,
      prNumber: typeof body.prNumber === 'number' ? body.prNumber : null,
      liveMode: !!body.liveMode,
      taskId: typeof body.taskId === 'string' ? body.taskId : null,
      deviceId: typeof body.deviceId === 'string' ? body.deviceId : null,
      actor: actorFromRequest(request.headers),
    });
    return reply(row, { status: 201 });
  } catch (err) {
    const denied = executionOperationFailure(err);
    if (denied) return denied;
    if (err instanceof ActionError) return reply({ error: err.code, message: err.message }, { status: err.code === 'not_found' ? 404 : err.code === 'invalid_params' ? 400 : 409 });
    if (err instanceof HarnessDisabledError) {
      return reply({ error: err.message }, { status: 409 });
    }
    if (err instanceof UnsupportedPermissionModeError) {
      return reply({ error: err.message }, { status: 400 });
    }
    if (err instanceof WorkspaceNotFoundForDispatch) {
      return reply({ error: 'Workspace not found' }, { status: 404 });
    }
    if (err instanceof DeviceUnavailableForDispatch) {
      return reply({ error: err.name, message: err.message }, { status: 409 });
    }
    if (err instanceof TaskNotStartableForDispatch) {
      return reply(
        { error: err.name, message: err.message },
        { status: err.taskStatus === 'not_found' ? 404 : 409 },
      );
    }
    // Surface library error names so the client can branch on them.
    const name = err instanceof Error ? err.name : 'Error';
    const message = err instanceof Error ? err.message : String(err);
    console.error('[POST /api/workspaces/:id/sessions]', err);
    return reply({ error: name, message }, { status: 500 });
  }
}

export const GETInput = rpcZ.object({ params: rpcZ.object({ "id": rpcZ.string().min(1) }).strict(), query: rpcZ.object({ "includeArchived": rpcZ.string().optional() }).strict().optional() }).strict();
export const POSTInput = rpcZ.object({ params: rpcZ.object({ "id": rpcZ.string().min(1) }).strict(), body: rpcZ.object({ "sessionId": rpcZ.string().optional(), "label": rpcZ.string().optional(), "harness": rpcZ.string().optional(), "model": rpcZ.union([rpcZ.null(), rpcZ.string()]).optional(), "modelVariant": rpcZ.union([rpcZ.null(), rpcZ.string()]).optional(), "serviceTier": rpcZ.string().trim().min(1).nullable().optional(), "ultracode": rpcZ.boolean().optional(), "effort": rpcZ.union([rpcZ.null(), rpcZ.literal("none"), rpcZ.literal("minimal"), rpcZ.literal("low"), rpcZ.literal("medium"), rpcZ.literal("high"), rpcZ.literal("xhigh"), rpcZ.literal("max"), rpcZ.literal("ultra")]).optional(), "permissionMode": rpcZ.enum(["auto_all", "auto_edits", "ask", "plan"]).optional(), "baseBranch": rpcZ.string().optional(), "prNumber": rpcZ.union([rpcZ.null(), rpcZ.number().finite()]).optional(), "liveMode": rpcZ.boolean().optional(), "taskId": rpcZ.union([rpcZ.null(), rpcZ.string()]).optional(), "deviceId": rpcZ.union([rpcZ.null(), rpcZ.string()]).optional() }).strict().default({}) }).strict();
