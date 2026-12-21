import { homeSettingsAdmission } from '@/lib/home/settings-authority';
import {
  getClaudeAuthStatus,
  startClaudeLogin,
  waitForClaudeLogin,
} from '@/lib/auth/claude';
import { isDesktopRequest } from '@/lib/integrations/desktop-oauth';
import { reply, type OperationContext } from '@/lib/server/operation';
import { z as rpcZ } from 'zod/v4';

/**
 * POST /api/claude-auth/login
 *
 * Drives the in-chat "Log in to Claude" button. Three phases collapsed
 * into one request so the client only awaits one promise:
 *
 *   1. Fast-path: if `claude auth status` already reports `loggedIn:
 *      true` (the user re-authed from a terminal in another window),
 *      skip straight to phase 3.
 *   2. Spawn `claude auth login --claudeai` detached; it opens the
 *      user's browser for the Claude.ai OAuth flow.
 *   3. Poll `claude auth status` until `loggedIn: true` or timeout.
 *
 * No session bookkeeping or DB writes here — the `auth_required`
 * chat_event already in the transcript stays as historical record, and
 * the renderer decides whether to show the button by checking the live
 * auth status (via `useClaudeAuthStatus`). Claude Code re-reads
 * credentials per-request, so the user just re-sends their failed
 * message and it goes through.
 */
export async function POST(rpcInput: rpcZ.infer<typeof POSTInput>, request: OperationContext) {
  const denied = homeSettingsAdmission(request.headers, 'manageSignIns');
  if (denied) return denied;
  try {
    const initial = await getClaudeAuthStatus({ fresh: true });
    if (!initial.loggedIn) {
      if (!isDesktopRequest(request)) return reply({ ok: false, error: 'Sign in on the device running Ri: run claude auth login --claudeai in its terminal or SSH session, follow the sign-in link, then retry here.' }, { status: 409 });
      startClaudeLogin();
    }
    const status = initial.loggedIn ? initial : await waitForClaudeLogin();
    return reply({ ok: true, status });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return reply({ ok: false, error: message }, { status: 500 });
  }
}

export const POSTInput = rpcZ.object({ body: rpcZ.object({}).strict().default({}) }).strict();
