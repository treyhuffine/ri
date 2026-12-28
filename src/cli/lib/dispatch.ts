/**
 * Run a Ri action from the CLI wherever this device's data is
 * (docs/homes-spec.md §5.3).
 *
 * - On a home: in this process, as the trusted local CLI.
 * - On a connected device: on the home, through
 *   `POST /api/home/actions/:name`, with this device's key and the
 *   calling harness session's signed credential when there is one. The home
 *   runs it as a remote call. If the home can't be reached the action fails
 *   and says so. Nothing is written locally.
 *
 * Either way the result is the same envelope, so commands print it the same
 * way.
 */

import { runAction, type DispatchEnvelope } from '@/lib/actions/dispatch';
import {
  SESSION_CREDENTIAL_ENV,
  SESSION_CREDENTIAL_HEADER,
  actorFromSessionCredential,
} from '@/lib/actions/session-credential';
import { getInstallationRole } from '@/lib/config/role';
import { readConnection } from '@/lib/connection/config';
import { homeFetch, HomeRequestError } from '@/lib/connection/home-client';
import { fetchHomeApi } from '@/lib/coordinator/legacy-names';
import { dispatchBrowserAtHome } from './browser-dispatch';

export async function dispatchAction(name: string, input: unknown): Promise<DispatchEnvelope> {
  const sessionHome = process.env.RI_HOME_TOOLS_URL;
  const sessionCredential = process.env[SESSION_CREDENTIAL_ENV];
  if (sessionHome && sessionCredential) {
    try {
      const response = await fetchHomeApi(`/api/home/actions/${encodeURIComponent(name)}`, (path) => fetch(new URL(path, sessionHome), {
        method: 'POST', headers: { 'content-type': 'application/json', Authorization: `Bearer ${sessionCredential}`, [SESSION_CREDENTIAL_HEADER]: sessionCredential }, body: JSON.stringify(input ?? {}),
      }));
      const body = await response.json().catch(() => null) as DispatchEnvelope | { error?: string; message?: string } | null;
      if (body && 'ok' in body) return body;
      const unauthorized = response.status === 401 || response.status === 403;
      return { ok: false, action: name, error: { code: unauthorized ? 'unsupported' : body?.error ?? 'invalid_params', message: unauthorized ? 'The team no longer authorizes this session action.' : body?.message ?? `The team server returned HTTP ${response.status}.` } };
    } catch (error) { return { ok: false, action: name, error: { code: 'unreachable', message: error instanceof Error ? error.message : 'The team server is unavailable.' } }; }
  }
  if (getInstallationRole() === 'connected') return runActionAtHome(name, input);
  const browser = await dispatchBrowserAtHome(name, input, sessionCredential);
  if (browser) return browser;
  // From a harness session's shell, its signed credential names the chat that
  // is calling. A human at a terminal has none, and runs with no actor.
  const actor = actorFromSessionCredential(process.env[SESSION_CREDENTIAL_ENV], { allowMissing: ['report_result', 'report_result_review'].includes(name) });
  return runAction(name, input, { remote: false, actor, caller: { location: 'home' } });
}

export async function runActionAtHome(name: string, input: unknown): Promise<DispatchEnvelope> {
  const connection = readConnection();
  if (!connection) {
    return { ok: false, action: name, error: { code: 'not_connected', message: 'This device is not connected to a Ri.' } };
  }
  const credential = process.env[SESSION_CREDENTIAL_ENV];
  try {
    const res = await fetchHomeApi(`/api/home/actions/${encodeURIComponent(name)}`, (path) => homeFetch(connection, path, {
      method: 'POST',
      body: JSON.stringify(input ?? {}),
      headers: credential ? { [SESSION_CREDENTIAL_HEADER]: credential } : {},
    }));
    if (res.status === 404) {
      return {
        ok: false,
        action: name,
        error: {
          code: 'unsupported',
          message: `${connection.homeName} runs an older version of Ri that can't take actions from connected devices. Update it, then try again.`,
        },
      };
    }
    const body = (await res.json().catch(() => null)) as DispatchEnvelope | { error?: string; message?: string } | null;
    if (body && 'ok' in body) return body;
    return {
      ok: false,
      action: name,
      error: { code: body?.error ?? 'error', message: body?.message ?? `${connection.homeName} returned HTTP ${res.status}.` },
    };
  } catch (err) {
    if (err instanceof HomeRequestError) {
      return { ok: false, action: name, error: { code: err.problem, message: err.message } };
    }
    throw err;
  }
}
