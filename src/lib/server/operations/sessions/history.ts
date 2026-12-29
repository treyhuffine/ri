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
 * One page of 200 chats at a time. `nextCursor` is null on the last page. On a
 * team Home a page holds only what the member can read, and so does its cursor.
 */
// Compressed: this route can ship hundreds of KB of JSON, and Next 16
// does not compress route handlers. See lib/api/compression.ts.

const PAGE_SIZE = 200;

export async function GET(rpcInput: rpcZ.infer<typeof GETInput>, request: OperationContext) {
  try {
    const params = searchParams(rpcInput.query);
    const workspaceIds = params.get('workspaceId')?.split(',').filter(Boolean);
    const before = params.get('before');
    let from = before ? parseCursor(before) : undefined;
    if (from === null) return reply({ error: 'before must be the nextCursor of an earlier page' }, { status: 400 });

    const visible = executionCatalogFilter(getRequestKey(request.headers));
    // One chat past the page says whether there's another. Chats a member
    // can't read are dropped before the page is cut, reading on for more when
    // that leaves it short: a page is never empty with older chats behind it,
    // and the cursor never names a chat they can't see. One read everywhere else.
    const found: ReturnType<typeof listHistorySessions> = [];
    while (found.length <= PAGE_SIZE) {
      const rows = listHistorySessions({
        limit: PAGE_SIZE + 1,
        workspaceIds: workspaceIds?.length ? workspaceIds : undefined,
        before: from,
      });
      found.push(...rows.filter(visible));
      if (rows.length <= PAGE_SIZE) break;
      from = placeOf(rows[rows.length - 1]);
    }
    const page = found.slice(0, PAGE_SIZE);
    const next = found.length > PAGE_SIZE ? placeOf(page[PAGE_SIZE - 1]) : null;
    return reply({
      sessions: withStartedChats(conversationViews(getRequestKey(request.headers), page)),
      nextCursor: next && `${next.at},${next.id}`,
    });
  } catch (err) {
    const denied = executionOperationFailure(err);
    if (denied) return denied;
    console.error('[GET /api/sessions/history]', err);
    return reply({ error: String(err) }, { status: 500 });
  }
}

/** Where a chat sits in the feed, for reading on from it. */
function placeOf(chat: { id: string; lastActivityAt: string | null; startedAt: string }): HistoryCursor {
  return { at: chat.lastActivityAt ?? chat.startedAt, id: chat.id };
}

/** `<activity instant>,<chat id>`. Neither holds a comma. Null when it isn't one. */
function parseCursor(value: string): HistoryCursor | null {
  const [at, id, ...rest] = value.split(',');
  return at && id && rest.length === 0 ? { at, id } : null;
}

export const GETInput = rpcZ.object({ query: rpcZ.object({ "workspaceId": rpcZ.string().optional(), "before": rpcZ.string().optional() }).strict().optional() }).strict().default({});
