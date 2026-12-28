import { registerActionTool } from '@/lib/actions/mcp-registration';
import { isMcpTransport, mcpNotFound, riMcpHandler } from '@/lib/mcp/http-server';
import { discoverableResultActions, resultActions, handleUndiscoveredResultCall } from '@/lib/actions/result-actions';
import { runAction } from '@/lib/actions/dispatch';
import { mcpCallContext } from '@/lib/actions/mcp-caller';
import { getChatSession, getWorkResultAiReviewForSession } from '@/lib/db/queries';

async function handle(request: Request) {
  if (!isMcpTransport(new URL(request.url).pathname.split('/').pop())) return mcpNotFound();
  const staleCall = await handleUndiscoveredResultCall(request);
  if (staleCall) return staleCall;
  const actor = mcpCallContext(request.headers).actor;
  const session = actor?.sessionId ? getChatSession(actor.sessionId) : null;
  const assigned = session?.surfaceKind === 'result_review' ? getWorkResultAiReviewForSession(session.id) : null;
  // An admitted reviewer keeps the finishing action after disable. Admission itself
  // is still guarded in the query layer against the exact running request.
  const available = assigned
    ? resultActions.filter((action) => ['get_result', 'report_result_review'].includes(action.name))
    : discoverableResultActions();
  const handler = riMcpHandler((server) => {
    for (const action of available) registerActionTool(server, action, async (input) => {
      const envelope = await runAction(action.name, input, mcpCallContext(request.headers, { allowMissing: ['report_result', 'report_result_review'].includes(action.name) }));
      return { content: [{ type: 'text' as const, text: JSON.stringify(envelope) }], isError: !envelope.ok };
    });
  }, {
    name: 'ri-results',
    version: '0.1.0',
    instructions: assigned ? 'Inspect only your assigned exact result. Save your findings with report_result_review and the assigned review_id. Do not edit, accept, complete, merge, or publish work.' : 'When you finish work the person will check, use or decide on, call get_handoff_context, then hand it off with report_result: where to open it, screenshots, the calls you made without asking, checks only they can make, and your next step or a decision. Your final message still says everything that matters. Ordinary questions, progress and confirmations stay in chat. Independent review is requested explicitly by the user or scheduled by Ri settings. Use a stable request_id for retries.',
  });
  return handler(request);
}

export const GET = handle;
export const POST = handle;
export const DELETE = handle;
