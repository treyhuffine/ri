import { getArea, updateArea } from '@/lib/db/queries';
import type { UpdateAreaInput } from '@/db/types';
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
    const row = getArea(id);

    if (!row) {
      return Response.json({ error: 'Area not found' }, { status: 404 });
    }

    return Response.json(row);
  } catch (err) {
    console.error('[GET /api/areas/:id]', err);
    return Response.json({ error: String(err) }, { status: 500 });
  }
}

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const body: UpdateAreaInput = await request.json();

    const row = updateArea(id, body);
    if (!row) {
      return Response.json({ error: 'Area not found' }, { status: 404 });
    }

    return Response.json(row);
  } catch (err) {
    console.error('[PATCH /api/areas/:id]', err);
    return Response.json({ error: String(err) }, { status: 400 });
  }
}
