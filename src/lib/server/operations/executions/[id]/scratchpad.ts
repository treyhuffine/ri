import { getRequestKey } from '@/lib/auth/request-key';
import { executionAuthority, executionOperationFailure } from '@/lib/workspaces/access';
import { reply, type OperationContext } from '@/lib/server/operation';
import { SCRATCHPAD_BASE_MAX_LENGTH, SCRATCHPAD_MAX_LENGTH, ScratchpadTooLongError } from '@/lib/scratchpad/merge';
import { z as rpcZ } from 'zod/v4';
/**
 * A workstream's scratchpad: one Markdown page per execution, shared by every
 * chat tab in it (`execution_scratchpads`, and docs/scratchpad.md, "A
 * workstream's pad").
 *
 * GET returns the stored text and when it last changed, or null before
 * anything was written. PUT saves like the personal pad: `base` is the text
 * the editor last had from here, and when the stored text moved on since,
 * the server merges the two (`saveExecutionScratchpad`), so a second tab,
 * device or team member never erases a line. The agent reads the text only
 * when a message mentions it (expandEntityMarkers).
 */
import { getExecution, getExecutionScratchpad, saveExecutionScratchpad } from '@/lib/db/queries';

const shown = (record: { body: string; updatedAt: string }) => ({ body: record.body, updatedAt: record.updatedAt });

export async function GET(rpcInput: rpcZ.infer<typeof GETInput>, request: OperationContext) {
  try {
    const { id } = rpcInput.params;
    executionAuthority(getRequestKey(request.headers), id, 'read');
    if (!getExecution(id)) return reply({ error: 'Execution not found' }, { status: 404 });
    const record = getExecutionScratchpad(id);
    return reply(record ? shown(record) : null);
  } catch (err) {
    const denied = executionOperationFailure(err);
    if (denied) return denied;
    console.error('[GET /api/executions/:id/scratchpad]', err);
    return reply({ error: String(err) }, { status: 500 });
  }
}

export async function PUT(rpcInput: rpcZ.infer<typeof PUTInput>, request: OperationContext) {
  try {
    const { id } = rpcInput.params;
    executionAuthority(getRequestKey(request.headers), id, 'editChat');
    if (!getExecution(id)) return reply({ error: 'Execution not found' }, { status: 404 });
    const { record, merged } = saveExecutionScratchpad(id, rpcInput.body.body, rpcInput.body.base);
    return reply({ record: shown(record), merged });
  } catch (err) {
    // Refused, not failed: the editor keeps its typing and says why, without retrying.
    if (err instanceof ScratchpadTooLongError) return reply({ error: err.message }, { status: 409 });
    const denied = executionOperationFailure(err);
    if (denied) return denied;
    console.error('[PUT /api/executions/:id/scratchpad]', err);
    return reply({ error: String(err) }, { status: 500 });
  }
}

export const GETInput = rpcZ.object({ params: rpcZ.object({ "id": rpcZ.string().min(1) }).strict() }).strict();
export const PUTInput = rpcZ.object({ params: rpcZ.object({ "id": rpcZ.string().min(1) }).strict(), body: rpcZ.object({ "body": rpcZ.string().max(SCRATCHPAD_MAX_LENGTH), "base": rpcZ.string().max(SCRATCHPAD_BASE_MAX_LENGTH) }).strict() }).strict();
