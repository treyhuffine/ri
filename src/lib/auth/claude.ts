/** Claude chat recovery uses the same ordered auth authority as Models and the top bar. */
import { spawn } from 'node:child_process';
import { untraced } from '@/lib/utils/untraced';
import { readHarnessAuthentication, type HarnessAuthentication } from '@/lib/harness/authentication';

export interface ClaudeAuthStatus {
  loggedIn?: boolean;
  authMethod?: string;
  apiProvider?: string;
  email?: string;
  orgId?: string;
  orgName?: string;
  subscriptionType?: string;
  authentication?: HarnessAuthentication;
}

export async function getClaudeAuthStatus(options: { fresh?: boolean } = {}): Promise<ClaudeAuthStatus> {
  const authentication = await readHarnessAuthentication('claude', { ...options, recheckDisconnected: true });
  return { ...authentication.identity,
    loggedIn: authentication.authState === 'unknown' ? undefined : authentication.authState === 'connected', authentication };
}

interface LoginWatcher {
  promise: Promise<ClaudeAuthStatus>;
  startedAt: number;
}

const WATCHER_KEY = Symbol.for('@ri/claude-login-watcher');
const globalRef = globalThis as unknown as { [WATCHER_KEY]?: LoginWatcher };

/**
 * Spawn `claude auth login --claudeai` detached from this process. Claude
 * opens the user's browser for the OAuth flow. We don't await the child —
 * the login can take several minutes if the user gets distracted, and we
 * want the originating HTTP request to return fast. Recovery happens via
 * `waitForClaudeLogin` polling the status file the child writes on
 * success.
 *
 * Sets the child's `detached: true` so it survives if the Node parent
 * restarts (e.g. HMR) — Claude's OAuth callback still completes and
 * writes credentials to `~/.claude/.credentials.json` either way.
 */
export function startClaudeLogin(): void {
  // `claude auth login` already validates auth state and short-circuits if
  // already logged in, so no need to gate it from here. The spawned
  // process opens the browser via the OS's default handler.
  const proc = spawn(untraced(process.env.CLAUDE_COMMAND || 'claude'), ['auth', 'login', '--claudeai'], {
    stdio: 'ignore',
    detached: true,
  });
  // Allow the parent Node process to exit even if the child is still
  // running. Without this, a graceful shutdown would hang.
  proc.unref();
  proc.on('error', () => { /* swallowed — wait loop reports failures */ });
}

/**
 * Poll `getClaudeAuthStatus` until `loggedIn: true` or timeout. Concurrent
 * calls (multiple browser tabs hitting the login button) share one
 * underlying watcher — the first call starts the poll loop and subsequent
 * calls await the same promise.
 *
 * Default 5-minute timeout matches Claude's OAuth flow ceiling; the user
 * can always retry if they were AFK longer.
 */
export async function waitForClaudeLogin(opts?: {
  timeoutMs?: number;
  intervalMs?: number;
}): Promise<ClaudeAuthStatus> {
  const existing = globalRef[WATCHER_KEY];
  if (existing) return existing.promise;

  const timeoutMs = opts?.timeoutMs ?? 5 * 60_000;
  const intervalMs = opts?.intervalMs ?? 750;
  const deadline = Date.now() + timeoutMs;

  const promise = (async () => {
    try {
      // Fast path: maybe the user just logged in in another tab.
      const initial = await getClaudeAuthStatus({ fresh: true });
      if (initial.loggedIn) return initial;

      while (Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, intervalMs));
        const status = await getClaudeAuthStatus({ fresh: true });
        if (status.loggedIn) return status;
      }
      throw new Error('Timed out waiting for Claude login');
    } finally {
      // Clear the watcher slot so the next call can start fresh — even
      // on success: a future expiry needs to be able to spin up its own
      // login flow.
      delete globalRef[WATCHER_KEY];
    }
  })();

  globalRef[WATCHER_KEY] = { promise, startedAt: Date.now() };
  return promise;
}
