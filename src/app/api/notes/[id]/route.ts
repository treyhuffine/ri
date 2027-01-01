import { getNote, updateNote, deleteNote, markNoteViewed } from '@/lib/db/queries';
import type { UpdateNoteInput } from '@/db/types';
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
    const row = getNote(id);

    if (!row) {
      return Response.json({ error: 'Note not found' }, { status: 404 });
    }

    markNoteViewed(id);

    return Response.json(row);
  } catch (err) {
    console.error('[GET /api/notes/:id]', err);
    return Response.json({ error: String(err) }, { status: 500 });
  }
}

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const body: UpdateNoteInput = await request.json();

    const row = updateNote(id, body, { source: 'human' });
    if (!row) {
      return Response.json({ error: 'Note not found' }, { status: 404 });
    }

    return Response.json(row);
  } catch (err) {
    console.error('[PATCH /api/notes/:id]', err);
    return Response.json({ error: String(err) }, { status: 400 });
  }
}

export async function DELETE(
  _request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const success = deleteNote(id);

    if (!success) {
      return Response.json({ error: 'Note not found' }, { status: 404 });
    }

    return new Response(null, { status: 204 });
  } catch (err) {
    console.error('[DELETE /api/notes/:id]', err);
    return Response.json({ error: String(err) }, { status: 500 });
  }
}
