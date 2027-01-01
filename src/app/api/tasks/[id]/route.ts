import { getTask, updateTask, deleteTask, markTaskViewed } from '@/lib/db/queries';
import type { UpdateTaskInput } from '@/db/types';
import { isTaskLifecycleError, LIFECYCLE_ERROR_HTTP_STATUS } from '@/lib/tasks/lifecycle';
import { withCompression } from '@/lib/api/compression';

// Compressed when the body is JSON and over ~1KiB; a streamed or
// non-JSON response passes through untouched. See lib/api/compression.ts.
export const GET = withCompression(handleGET);

async function handleGET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const row = getTask(id);

    if (!row) {
      return Response.json({ error: 'Task not found' }, { status: 404 });
    }

    markTaskViewed(id);

    return Response.json(row);
  } catch (err) {
    console.error('[GET /api/tasks/:id]', err);
    return Response.json({ error: String(err) }, { status: 500 });
  }
}

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const body: UpdateTaskInput = await request.json();

    // Generic PATCH updates content/metadata only. Lifecycle status changes go
    // through POST /api/tasks/:id/transition (or /complete) so history,
    // idempotency, and invariants hold. Reject a status here rather than
    // silently dropping it, so a mis-wired caller finds out.
    if ('status' in (body as Record<string, unknown>)) {
      return Response.json(
        {
          error: 'status is not editable via PATCH. Use POST /api/tasks/:id/transition or /complete.',
          code: 'invalid_transition',
        },
        { status: 422 },
      );
    }

    const row = updateTask(id, body, { source: 'human' });
    if (!row) {
      return Response.json({ error: 'Task not found' }, { status: 404 });
    }

    return Response.json(row);
  } catch (err) {
    // A Consider task rejecting a commitment-bearing field (deadline/recurrence/
    // reminder) is a lifecycle precondition, not a server fault — map it to its
    // stable code + status instead of a bare 400.
    if (isTaskLifecycleError(err)) {
      return Response.json(
        { error: err.message, code: err.code, details: err.details },
        { status: LIFECYCLE_ERROR_HTTP_STATUS[err.code] },
      );
    }
    console.error('[PATCH /api/tasks/:id]', err);
    return Response.json({ error: String(err) }, { status: 400 });
  }
}

export async function DELETE(
  _request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const success = deleteTask(id);

    if (!success) {
      return Response.json({ error: 'Task not found' }, { status: 404 });
    }

    return new Response(null, { status: 204 });
  } catch (err) {
    console.error('[DELETE /api/tasks/:id]', err);
    return Response.json({ error: String(err) }, { status: 500 });
  }
}
