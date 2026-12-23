import { actorFromRequest } from '@/lib/auth/actor';
import { executionOperationFailure } from '@/lib/workspaces/access';
import { getChatSessionWithExecution } from '@/lib/db/queries';
import { reply, searchParams, type OperationContext } from '@/lib/server/operation';
import { refusedChange } from '@/lib/transfer/moving';
import { archiveExecutionSession, RemoteDirtyWorktreeError } from '@/lib/sessions/dispatch';
import { archiveFinishedStartedChats, NO_STARTED_OUTCOME } from '@/lib/sessions/started-chats-archive';
import { uncommittedFilesOf, type DirtyWorktreeBody } from '@/lib/workspaces/uncommitted-files';
import { z as rpcZ } from 'zod/v4';

/**
 * Archive an execution session, including its worktree on disk for git
 * workspaces.
 *
 * Two-step UX:
 *   1. Client POSTs without `force`. A clean worktree is archived on the
 *      spot (commits that aren't pushed count as clean: the branch keeps
 *      them). If it has untracked or changed files, `@agentex/workspace`
 *      throws DirtyWorktreeError and we return 409 with
 *      `code: 'dirty_worktree'` and the files that would be lost.
 *   2. The client shows those files. If the person goes ahead, it POSTs
 *      again with `?force=true` (or body `{force:true}`) and the worktree
 *      is force-removed, files and all.
 */
export async function POST(rpcInput: rpcZ.infer<typeof POSTInput>, request: OperationContext) {
  const { id } = rpcInput.params;
  try {
    const queryForce = searchParams(rpcInput.query).get('force') === 'true';
    const body = rpcInput.body as { force?: boolean; alsoArchiving?: string[] };
    const force = queryForce || body.force === true;

    const actor = actorFromRequest(request.headers);
    const row = await archiveExecutionSession({ sessionId: id, force, actor });
    if (!row) return reply({ error: 'Session not found' }, { status: 404 });
    // Its finished started chats go with it, the way each would archive on
    // its own (docs/started-chats.md). Ones still working, or with files
    // that aren't committed, stay, and the reply names them.
    // The chat itself is archived by now, so a failure here only leaves them open.
    const startedChats = row.status === 'archived' && row.executionId
      ? await archiveFinishedStartedChats({ executionId: row.executionId }, actor, { skip: new Set(body.alsoArchiving ?? []) }).catch((error) => {
        console.warn('[archive] could not archive its started chats', error);
        return NO_STARTED_OUTCOME;
      })
      : NO_STARTED_OUTCOME;
    return reply({ ...row, startedChats });
  } catch (err) {
    const denied = executionOperationFailure(err);
    if (denied) return denied;
    if (err instanceof Error && err.name === 'DeviceUnavailableForDispatch') return reply({ error: 'worker_unavailable', message: err.message }, { status: 503 });
    const refused = refusedChange(err);
    if (refused) return reply(refused, { status: 409 });
    if (err instanceof Error && err.name === 'DirtyWorktreeError') {
      const session = getChatSessionWithExecution(id);
      const list = err instanceof RemoteDirtyWorktreeError ? err.list : uncommittedFilesOf(err);
      const dirty: DirtyWorktreeBody = {
        error: 'DirtyWorktreeError',
        code: 'dirty_worktree',
        message: err.message,
        label: session?.execution?.label ?? session?.label ?? null,
        files: list?.files ?? null,
        omitted: list?.omitted ?? 0,
      };
      return reply(dirty, { status: 409 });
    }
    console.error('[POST /api/sessions/:id/archive]', err);
    const name = err instanceof Error ? err.name : 'Error';
    const message = err instanceof Error ? err.message : String(err);
    return reply({ error: name, message }, { status: 500 });
  }
}

export const POSTInput = rpcZ.object({ params: rpcZ.object({ "id": rpcZ.string().min(1) }).strict(), query: rpcZ.object({ "force": rpcZ.string().optional() }).strict().optional(), body: rpcZ.object({ "force": rpcZ.boolean().optional(), "alsoArchiving": rpcZ.array(rpcZ.string().min(1).max(128)).max(1000).optional() }).strict().default({}) }).strict();
