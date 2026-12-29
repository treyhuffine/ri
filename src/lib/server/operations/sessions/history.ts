import { conversationViews } from '@/lib/sessions/view-state';
import { listHistorySessions, type HistoryCursor } from '@/lib/db/queries';
import { reply, searchParams, type OperationContext } from '@/lib/server/operation';
import { z as rpcZ } from 'zod/v4';
import { getRequestKey } from '@/lib/auth/request-key';
import { executionCatalogFilter, executionOperationFailure } from '@/lib/workspaces/access';
import { withStartedChats } from '@/lib/sessions/started-chats';

/**
 * Execution history feed for the rail's Recent tab. Returns every
 * execution session in chronological order — active AND archived — so
 * the user can scroll back through past work. Distinct from
 * `/sessions/rail`, which filters to active sessions in active workspaces
 * to feed the by-workspace and by-status surfaces.
 *
 * Query params:
 *   workspaceId  scope to these agents, by comma-separated id (Recent's agent
 *                pills, chat search's agent filter). Omit for every agent.
 *   before       the last page's `nextCursor`, for the page after it.
 *
 * One page of 200 rows at a time. `nextCursor` is null on the last page.
 */
// Compressed: this route can ship hundreds of KB of JSON, and Next 16
// does not compress route handlers. See lib/api/compression.ts.

const PAGE_SIZE = 200;

export async function GET(rpcInput: rpcZ.infer<typeof GETInput>, request: OperationContext) {
  try {
    const params = searchParams(rpcInput.query);
    const workspaceIds = params.get('workspaceId')?.split(',').filter(Boolean);
    const before = params.get('before');
    const cursor = before ? parseCursor(before) : undefined;
    if (cursor === null) return reply({ error: 'before must be the nextCursor of an earlier page' }, { status: 400 });

    const visible = executionCatalogFilter(getRequestKey(request.headers));
    // One row past the page says whether there's another. The cursor comes
    // from the rows as read, so chats a member can't see still move it on.
    const rows = listHistorySessions({
      limit: PAGE_SIZE + 1,
      workspaceIds: workspaceIds?.length ? workspaceIds : undefined,
      before: cursor,
    });
    const page = rows.slice(0, PAGE_SIZE);
    const last = rows.length > PAGE_SIZE ? page[page.length - 1] : null;
    return reply({
      sessions: withStartedChats(conversationViews(getRequestKey(request.headers), page.filter(visible))),
      nextCursor: last ? `${last.lastActivityAt ?? last.startedAt},${last.id}` : null,
    });
  } catch (err) {
    const denied = executionOperationFailure(err);
    if (denied) return denied;
    console.error('[GET /api/sessions/history]', err);
    return reply({ error: String(err) }, { status: 500 });
  }
}

/** `<activity instant>,<chat id>`. Neither holds a comma. Null when it isn't one. */
function parseCursor(value: string): HistoryCursor | null {
  const [at, id, ...rest] = value.split(',');
  return at && id && rest.length === 0 ? { at, id } : null;
}

export const GETInput = rpcZ.object({ query: rpcZ.object({ "workspaceId": rpcZ.string().optional(), "before": rpcZ.string().optional() }).strict().optional() }).strict().default({});
