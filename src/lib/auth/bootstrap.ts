/**
 * Idempotent local-host bootstrap.
 *
 * On first run (or after a reset):
 *   1. Create an api_keys row for the host machine, on the home's device.
 *   2. Persist the plaintext token to ~/<APP_SHORT_ID>/config.json, so this
 *      computer's own window and CLI can sign in. Other devices get a key of
 *      their own from a pairing link.
 *
 * On subsequent runs: if the config file's token matches an existing DB row,
 * do nothing. Otherwise rotate (create a new row + overwrite the config).
 */

import os from 'node:os';
import { PAIRING_TOKEN_FRAGMENT_KEY } from '@/constants/app';
import { readAuthConfig, writeAuthConfig } from '@/lib/auth/config-file';
import { hashToken } from '@/lib/auth/tokens';
import { createApiKey, findApiKeyByHash, getHome } from '@/lib/db/queries';
import { getRunningPort, setRunningPort } from '@/lib/auth/port';
import { PUBLIC_BASE_URL_ENV, readLiveServerRuntime } from '@/lib/server-runtime/record';

// Re-exported so existing importers (`@/lib/auth/bootstrap`) keep working.
export { getRunningPort, setRunningPort };

export interface LocalTokenInfo {
  plaintext: string;
  pairingUrl: string;
  created: boolean;
}

/**
 * Stable local hostname fronting the dev server (e.g. `https://ri.localhost`
 * via portless). Persisted in config.json by `start --portless` so out-of-process
 * commands like `pair` reconstruct the same URL.
 */
export function getStaticUrl(): string | null {
  return readAuthConfig()?.staticUrl ?? null;
}

export function setStaticUrl(url: string | null): void {
  writeAuthConfig({ staticUrl: url });
}

/**
 * The canonical public base URL for this instance, with no trailing slash.
 *
 * Resolution order (see docs/optional-http2.md §5). Next overwrites
 * `process.env.PORT` with its private listening port, so port-derived URLs are
 * wrong under a fronting gateway — the launcher-set override and the managed
 * record carry the true public origin:
 *   1. `RI_PUBLIC_BASE_URL` — launcher override for the current process.
 *   2. A live managed-instance record (HTTP/2 or plain HTTP launches publish it).
 *   3. Legacy `staticUrl` (portless), retained as a configured fallback only.
 *   4. `http://localhost:<runningPort>` — the original direct-Next default.
 *
 * A dead-instance record is ignored so an old HTTPS run cannot force a later
 * direct `pnpm dev` launch to advertise HTTPS.
 */
export function getLocalBaseUrl(): string {
  const override = process.env[PUBLIC_BASE_URL_ENV]?.trim();
  if (override) return override.replace(/\/+$/, '');

  const record = readLiveServerRuntime();
  if (record) return record.publicBaseUrl;

  return getStaticUrl() ?? `http://localhost:${getRunningPort()}`;
}

/**
 * This Home's server over plain HTTP on loopback, for every client on this
 * computer except the desktop window: Ri's own calls to itself, its chats' MCP
 * and outside agents (docs/external-ai.md, Address).
 *
 * When Ri serves HTTPS on this computer (the always-on service, `--http2`),
 * the certificate comes from Ri's own local authority. Only the desktop app
 * trusts it, so any other client here refuses the connection. Loopback never
 * leaves the computer, so TLS there protects nothing. The server behind the
 * HTTPS gateway answers the same routes with the same keys, and the service
 * keeps its port across restarts.
 *   - In the server process under a gateway, `PORT` is that server's own port.
 *   - Out of process (`ri agent`, `ri mcp`), the live runtime record names it.
 *   - Served directly over HTTP, it's the local address as it is.
 */
export function getLoopbackBaseUrl(): string {
  const envPort = Number(process.env.PORT);
  const gatewayInProcess = process.env[PUBLIC_BASE_URL_ENV]?.startsWith('https:');
  if (gatewayInProcess && Number.isInteger(envPort) && envPort > 0) return `http://127.0.0.1:${envPort}`;
  // Only a LIVE record: one left by a crashed HTTPS run must not send
  // anything to a dead port after a switch back to HTTP.
  const record = readLiveServerRuntime();
  if (record?.mode === 'https') return record.privateUpstreams.next;
  return getLocalBaseUrl();
}

/**
 * First non-loopback IPv4 address of this machine, or null if none. Used to
 * build a pair URL that same-network devices (phones on WiFi, etc.) can
 * actually reach — `localhost` in a QR is useless because the scanning
 * device hits its own loopback.
 */
export function getLanIp(): string | null {
  const nets = os.networkInterfaces();
  for (const name of Object.keys(nets)) {
    for (const net of nets[name] ?? []) {
      if (net.family === 'IPv4' && !net.internal) return net.address;
    }
  }
  return null;
}

export function getLanBaseUrl(): string | null {
  // The built-in HTTP/2 gateway binds loopback only and its certificate does not
  // cover a LAN address, so there is no reachable LAN URL in that mode. Report
  // none rather than emit an unreachable link (also avoids leaking the private
  // Next port that `getRunningPort()` returns inside the gateway'd server).
  const record = readLiveServerRuntime();
  if (record?.mode === 'https' && record.http2) return null;
  const ip = getLanIp();
  return ip ? `http://${ip}:${getRunningPort()}` : null;
}

export function buildPairingUrl(token: string, baseUrl = getLocalBaseUrl()): string {
  return `${baseUrl}/#${PAIRING_TOKEN_FRAGMENT_KEY}=${token}`;
}

/**
 * Remote base URL ("tunnel URL") — the hostname external devices hit to reach
 * this host. Stored in ~/<APP_SHORT_ID>/config.json. Optional: when unset,
 * remote pairing has to fall back to localhost + manual token entry.
 */
export function getRemoteBaseUrl(): string | null {
  return readAuthConfig()?.tunnelUrl ?? null;
}

export function setRemoteBaseUrl(raw: string): string {
  const normalized = normalizeBaseUrl(raw);
  writeAuthConfig({ tunnelUrl: normalized });
  return normalized;
}

export function clearRemoteBaseUrl(): void {
  // writeAuthConfig ignores undefined; set explicitly to null.
  writeAuthConfig({ tunnelUrl: null });
}

/**
 * Whether the app should auto-open (and keep alive) its beamd tunnel at boot
 * so this machine stays reachable across restarts. Opt-in; null = off.
 */
export function getAutoTunnel(): boolean {
  return readAuthConfig()?.autoTunnel ?? false;
}

export function setAutoTunnel(enabled: boolean): void {
  writeAuthConfig({ autoTunnel: enabled });
}

/**
 * Machine-local override for the app's beamd tunnel name (a single DNS label).
 * Null = fall back to the name derived from the app short id. Resolution and
 * validation live in `src/lib/auth/beamd-base-url.ts`.
 */
export function getTunnelName(): string | null {
  const stored = readAuthConfig()?.tunnelName;
  return stored?.trim() ? stored.trim() : null;
}

export function setTunnelName(name: string | null): void {
  writeAuthConfig({ tunnelName: name?.trim() ? name.trim() : null });
}

function normalizeBaseUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, '');
  if (!trimmed) throw new Error('Base URL cannot be empty');
  const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  // Validate.
  const parsed = new URL(withScheme);
  return `${parsed.protocol}//${parsed.host}`;
}

export function ensureLocalToken(): LocalTokenInfo {
  const existing = readAuthConfig();
  if (existing?.localToken) {
    const row = findApiKeyByHash(hashToken(existing.localToken));
    if (row && !row.revokedAt) {
      return {
        plaintext: existing.localToken,
        pairingUrl: buildPairingUrl(existing.localToken),
        created: false,
      };
    }
  }

  // The home's own device, once it has one. At first start it doesn't yet,
  // and the home's identity gives the key its device (`giveHostItsKeys`).
  const { token } = createApiKey({
    name: `${os.hostname()} (host)`,
    description: 'Auto-generated local host token',
    deviceId: getHome()?.hostDeviceId ?? null,
    role: 'sign_in',
  });

  writeAuthConfig({ localToken: token.plaintext });

  return {
    plaintext: token.plaintext,
    pairingUrl: buildPairingUrl(token.plaintext),
    created: true,
  };
}
