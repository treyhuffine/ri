import { getTaskStatusCounts } from '@/lib/db/queries';

/** Count of tasks by canonical status (optionally within `?areaId=`), for the
 * lane count badges. */
export async function GET(request: Request) {
  try {
    const areaId = new URL(request.url).searchParams.get('areaId');
    return Response.json(getTaskStatusCounts({ areaId: areaId || undefined }));
  } catch (err) {
    console.error('[GET /api/tasks/counts]', err);
    return Response.json({ error: String(err) }, { status: 500 });
  }
}
