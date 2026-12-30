import { registerActionTool } from '@/lib/actions/mcp-registration';
/**
 * Browser-only MCP server.
 *
 * A narrow slice of the home MCP that exposes ONLY the `browser_*`
 * actions, for execution (workspace) sessions that opted into the browser. It
 * runs the same gated `runAction` as the full home MCP route, so nothing
 * new bypasses the action layer.
 *
 * An optional `?profile=<name>` keeps every call to one profile, so an agent's
 * chats stay in their own tabs. They can go to another of the person's browser
 * profiles by its name, for when they're asked to. Built per-request.
 *
 * Bearer auth is enforced globally by the proxy (this path is not public). The
 * session's signed credential names the calling chat, so the audit trail says
 * which chat drove the browser (mcp-caller.ts).
 *
 * URL: POST /api/home/browser/mcp[?profile=<name>]
 */

import { APP_NAME } from '@/constants/app';
import { browserActions } from '@/lib/actions/browser-actions';
import { BROWSER_CONNECTION_INSTRUCTIONS } from '@/lib/browser/instructions';
import { getDefaultProfile } from '@/lib/browser/config';
import { profileInReach, YOUR_BROWSER } from '@/lib/browser/profiles';
import { runAction, type DispatchEnvelope } from '@/lib/actions/dispatch';
import { mcpCallContext } from '@/lib/actions/mcp-caller';
import { ActionError, type Action } from '@/lib/actions/types';
import { isMcpTransport, mcpNotFound, riMcpHandler } from '@/lib/mcp/http-server';

const SERVER_INSTRUCTIONS = `${APP_NAME} browser: typed tools to read and act on web pages through the agent browser. Read a page (browser_read), then act on the refs it returns (browser_act). If a result carries a "blocked" login or challenge signal, see the notes on signing in below.`;

/** The person's own goes by the name nobody else's can have: they can call another profile what Ri calls it. */
function profileFor(own: string, name: unknown): string {
  const profile = profileInReach(own, name);
  return profile === getDefaultProfile() ? YOUR_BROWSER : profile;
}

function buildHandler(ownProfile: string | null) {
  return riMcpHandler(
    (server) => {
      for (const action of browserActions as unknown as Action[]) {
        registerActionTool(
          server, action,
          async (input, { headers, signal }) => {
            // The calling chat (from the session credential), for the audit trail.
            const run = async () => runAction(action.name, ownProfile ? { ...input, profile: profileFor(ownProfile, input.profile) } : input, { ...mcpCallContext(headers), signal });
            const envelope = await run().catch((error: unknown): DispatchEnvelope => {
              if (!(error instanceof ActionError)) throw error;
              return { ok: false, action: action.name, error: { code: error.code, message: error.message, suggestion: error.suggestion } };
            });
            return {
              content: [{ type: 'text' as const, text: JSON.stringify(envelope, null, 2) }],
              isError: !envelope.ok,
            };
          },
        );
      }
    },
    {
      name: `${APP_NAME.toLowerCase()}-browser`,
      version: '0.1.0',
      instructions: `${SERVER_INSTRUCTIONS} ${BROWSER_CONNECTION_INSTRUCTIONS}${ownProfile ? ` Your own tabs are in profile ${JSON.stringify(ownProfile)}, which every call uses. A profile argument changes that only when it names another of the person's browser profiles.` : ''}`,
    },
  );
}

function handle(req: Request): Promise<Response> {
  if (!isMcpTransport(new URL(req.url).pathname.split('/').pop())) return Promise.resolve(mcpNotFound());
  const profile = new URL(req.url).searchParams.get('profile');
  return buildHandler(profile)(req);
}

export const GET = handle;
export const POST = handle;
export const DELETE = handle;
