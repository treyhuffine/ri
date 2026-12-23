import { APP_SHORT_ID } from '@/constants/app';
import { readAuthConfig } from '@/lib/auth/config-file';
import { getLoopbackBaseUrl } from '@/lib/auth/bootstrap';
import { readLiveServerRuntime } from '@/lib/server-runtime/record';
import { SESSION_CREDENTIAL_HEADER } from '@/lib/actions/session-credential';
import type { DispatchEnvelope } from '@/lib/actions/dispatch';

/** The running Home owns the active tab as well as the control lease. A local
 * browser action must join that authority rather than attach a second client
 * whose default tab selection differs. Trusted cookie import remains local
 * and uses the same cross-process control guard. */
export async function dispatchBrowserAtHome(name: string, input: unknown, sessionCredential?: string): Promise<DispatchEnvelope | null> {
  if (!name.startsWith('browser_') || name === 'browser_import_cookies') return null;
  const token = readAuthConfig()?.localToken;
  if (!token) return null;
  const base = getLoopbackBaseUrl();
  const running = readLiveServerRuntime();
  let health: { app?: string; ok?: boolean } | null;
  try {
    const response = await fetch(new URL('/api/health', base), { signal: AbortSignal.timeout(1500) });
    health = await response.json().catch(() => null);
    if (health?.app !== APP_SHORT_ID) return null;
    if (!response.ok || !health.ok) return { ok: false, action: name, error: { code: 'unreachable', message: 'Your Home browser is still starting. Try again shortly.' } };
  } catch {
    if (!running) return null;
    return { ok: false, action: name, error: { code: 'unreachable', message: 'The running Home cannot be reached. Browser actions were not run in a separate process.' } };
  }
  try {
    const response = await fetch(new URL(`/api/home/actions/${encodeURIComponent(name)}`, base), {
      method: 'POST', headers: { 'content-type': 'application/json', Authorization: `Bearer ${token}`, ...(sessionCredential ? { [SESSION_CREDENTIAL_HEADER]: sessionCredential } : {}) },
      body: JSON.stringify(input ?? {}), signal: AbortSignal.timeout(120_000),
    });
    const body = await response.json().catch(() => null) as DispatchEnvelope | null;
    if (body && typeof body === 'object' && typeof body.ok === 'boolean') return body;
    return { ok: false, action: name, error: { code: 'unreachable', message: `The Home could not confirm this browser action (HTTP ${response.status}). Check the page before retrying.` } };
  } catch {
    // The Home may already have applied the action. Never repeat it locally.
    return { ok: false, action: name, error: { code: 'unreachable', message: 'The Home did not confirm this browser action. Check the page before retrying.' } };
  }
}
