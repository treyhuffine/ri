/**
 * `<app> pair [options]`
 *
 * Makes a NEW pairing link on every invocation and prints it with its QR
 * code, the same link the web UI's Devices panel makes. It works once, within
 * 30 minutes, and gives the device that opens it a revocable key of its own.
 * `--type service` is for a script or Shortcut, which can't open a link: it
 * prints the key itself.
 *
 * Base URL resolution:
 *   • default  → saved tunnel URL, else LAN, else localhost
 *   • --lan    → force LAN IP
 *   • --local  → force localhost
 *
 * Device metadata can be overridden with `--name` and `--type`; otherwise
 * we pick sensible defaults and the user can rename in the web UI later.
 *
 * Side-effect-only flags (`--set-url`, `--clear-url`) do NOT create a link.
 */

import os from 'node:os';
import pc from 'picocolors';
import { APP_SHORT_ID } from '@/constants/app';
import {
  ensureLocalToken,
  getRemoteBaseUrl,
  setRemoteBaseUrl,
  clearRemoteBaseUrl,
  getLanBaseUrl,
  getLocalBaseUrl,
  getRunningPort,
  setRunningPort,
} from '@/lib/auth/bootstrap';
import { DEVICE_KINDS } from '@/lib/db/schema';
import type { DeviceKind } from '@/db/types';
import { startPairing, takesKeyDirectly } from '@/lib/devices/pairing';
import { pairingLink } from '@/lib/devices/pairing-link';
import { readLiveServerRuntime } from '@/lib/server-runtime/record';
import { probeHealth } from '../lib/server';
import { renderTerminalQr } from '../lib/qr';

/**
 * True when the live instance is the built-in HTTP/2 (HTTPS) gateway, which
 * binds loopback only and whose certificate does not cover a LAN address. LAN
 * pairing must be reported unavailable rather than emitting an unreachable URL.
 */
function isHttp2LoopbackMode(): boolean {
  const rec = readLiveServerRuntime();
  return !!rec && rec.mode === 'https' && rec.http2;
}

const BASE_URL_EXAMPLE = `https://${APP_SHORT_ID}.example.com`;


export interface PairOptions {
  setUrl?: string;
  clearUrl?: boolean;
  lan?: boolean;
  local?: boolean;
  name?: string;
  type?: string;
}

type BaseSource = 'tunnel' | 'lan' | 'local';

interface Chosen {
  label: string;
  base: string;
  source: BaseSource;
}

export async function pairCommand(opts: PairOptions = {}) {
  // Side-effect flags: set/clear, then exit.
  if (opts.clearUrl) {
    clearRemoteBaseUrl();
    console.log(pc.green('Cleared remote base URL.'));
    return;
  }
  if (opts.setUrl) {
    try {
      const saved = setRemoteBaseUrl(opts.setUrl);
      console.log(pc.green(`Saved remote base URL: ${saved}`));
    } catch (err) {
      console.error(pc.red(err instanceof Error ? err.message : String(err)));
      process.exit(1);
    }
    return;
  }

  // Validate --type before doing anything irreversible.
  const kind = resolveDeviceKind(opts.type);
  if (kind === null) {
    console.error(
      pc.red(
        `Invalid --type "${opts.type}". Must be one of: ${DEVICE_KINDS.join(', ')}.`,
      ),
    );
    process.exit(1);
  }

  // The Home's own key, made before any device's. It's never in a pairing link.
  const host = ensureLocalToken();
  if (host.created) console.log(pc.green('Initialized host.'));

  const name = (opts.name ?? '').trim() || defaultDeviceName();
  const description = `Paired via \`${APP_SHORT_ID} pair\` from ${os.hostname()}`;
  if (takesKeyDirectly(kind)) {
    const made = startPairing({ name, kind, description }, null);
    if (made.type !== 'key') throw new Error('Expected a key for a script.');
    console.log();
    console.log(pc.bold(`Key for "${name}"`) + pc.dim(' (shown once):'));
    console.log(`  ${made.key}`);
    console.log();
    console.log(pc.dim('Send it as a bearer token. It works until you remove it in Settings, under Devices.'));
    console.log();
    return;
  }

  // Verify the URL we're about to print. Probe /api/health at the local base
  // URL — under portless that's `https://<name>.localhost`, otherwise it's
  // `http://localhost:<lastPort>`. If the server answers with a different
  // port (only meaningful for direct localhost), refresh our cache.
  //
  // A live discovery record is published only after readiness, so trust it and
  // skip the fetch probe — a plain HTTP/1.1 fetch cannot validate the built-in
  // HTTP/2 mode's self-signed HTTPS listener and would print a false warning.
  const baseUrl = getLocalBaseUrl();
  if (!readLiveServerRuntime()) {
    const probe = await probeHealth(baseUrl);
    if (probe.status === 'ok') {
      const cachedPort = getRunningPort();
      if (probe.info.port !== cachedPort) setRunningPort(probe.info.port);
    } else {
      printProbeWarning(baseUrl, probe);
    }
  }

  const chosen = chooseBase(opts);
  if (!chosen) {
    // Reached when --lan is explicit but no LAN URL can be offered — either no
    // non-loopback interface, or the loopback-only HTTP/2 gateway is active.
    if (opts.lan && isHttp2LoopbackMode()) {
      console.error(
        pc.red(
          'LAN pairing is unavailable in HTTP/2 mode: the built-in gateway is loopback-only and its certificate does not cover a LAN address. Use `--local`, or configure a remote tunnel / LAN frontend with a valid certificate.',
        ),
      );
    } else {
      console.error(
        pc.red(
          `No LAN address available on this machine. Try without \`--lan\`, or pass \`--local\` for localhost.`,
        ),
      );
    }
    process.exit(1);
  }

  const pairing = startPairing({ name, kind, description }, null);
  if (pairing.type !== 'link') throw new Error('Expected a pairing link.');
  const primaryUrl = pairingLink(chosen.base, pairing.code);
  const alternates = gatherAlternates(chosen, pairing.code);
  const until = new Date(pairing.expiresAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

  console.log();
  console.log(pc.bold(`Pairing link for "${name}"`) + pc.dim(` (${kind}). It works once, until ${until}.`));
  console.log();
  console.log(await renderTerminalQr(primaryUrl));

  console.log(pc.bold(`${chosen.label} (primary):`));
  console.log(`  ${primaryUrl}`);

  if (alternates.length > 0) {
    console.log();
    console.log(pc.bold('Also reachable at:'));
    const maxUrlLen = Math.max(...alternates.map((a) => a.url.length));
    for (const alt of alternates) {
      const padded = alt.url.padEnd(maxUrlLen, ' ');
      console.log(`  ${padded}  ${pc.dim(`(${alt.label})`)}`);
    }
  }

  console.log();
  console.log(pc.dim(hintFor(chosen.source, getRemoteBaseUrl())));
  console.log();
  console.log(
    pc.dim(
      `The device appears in Settings, under Devices, once it has signed in. Rename or remove it there anytime.`,
    ),
  );

  console.log();
  console.log(pc.bold('Code') + pc.dim(' (the same one, to paste where Ri asks for it):'));
  console.log(`  ${pairing.code}`);
  console.log();
}

/**
 * The same link at the OTHER reachable base URLs (deduped against the
 * primary), as plain text without a QR code, so the user can grab a LAN or
 * localhost one without making a second link.
 */
function gatherAlternates(
  primary: Chosen,
  code: string,
): Array<{ label: string; url: string }> {
  const normalize = (u: string) => u.replace(/\/+$/, '');
  const seen = new Set<string>([normalize(primary.base)]);

  // The loopback-only HTTP/2 gateway cannot serve a LAN URL, so never offer one.
  const lanBase = isHttp2LoopbackMode() ? null : getLanBaseUrl();
  const all: Array<{ label: string; base: string | null }> = [
    { label: 'Remote', base: getRemoteBaseUrl() },
    { label: 'Same network', base: lanBase },
    { label: 'This machine', base: getLocalBaseUrl() },
  ];

  const out: Array<{ label: string; url: string }> = [];
  for (const entry of all) {
    if (!entry.base) continue;
    const key = normalize(entry.base);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ label: entry.label, url: pairingLink(entry.base, code) });
  }
  return out;
}

function defaultDeviceName(): string {
  const date = new Date().toISOString().slice(0, 10); // YYYY-MM-DD
  return `Paired device (${date})`;
}

/**
 * Returns the device's kind, `'other'` when unspecified, or `null` when the
 * caller passed an unknown string (→ exit with error).
 */
function resolveDeviceKind(raw: string | undefined): DeviceKind | null {
  if (!raw) return 'other';
  const lower = raw.toLowerCase();
  return (DEVICE_KINDS as readonly string[]).includes(lower) ? (lower as DeviceKind) : null;
}

/**
 * Resolve which base URL to print. Explicit flags win; otherwise cascade
 * remote → LAN → localhost. Returns null only when `--lan` is requested
 * on a machine with no non-loopback IPv4 interface.
 */
function chooseBase(opts: PairOptions): Chosen | null {
  if (opts.local) {
    return { label: 'This machine', base: getLocalBaseUrl(), source: 'local' };
  }
  const http2Loopback = isHttp2LoopbackMode();
  if (opts.lan) {
    if (http2Loopback) return null; // caller reports LAN unavailable in HTTP/2 mode
    const lan = getLanBaseUrl();
    if (!lan) return null;
    return { label: 'Same network', base: lan, source: 'lan' };
  }

  const tunnel = getRemoteBaseUrl();
  if (tunnel) {
    return { label: 'Remote', base: tunnel, source: 'tunnel' };
  }

  if (!http2Loopback) {
    const lan = getLanBaseUrl();
    if (lan) {
      return { label: 'Same network', base: lan, source: 'lan' };
    }
  }

  return { label: 'This machine', base: getLocalBaseUrl(), source: 'local' };
}

function hintFor(source: BaseSource, tunnel: string | null): string {
  switch (source) {
    case 'tunnel':
      return `Using saved remote URL. Switch with \`--lan\` / \`--local\`, change with \`--set-url <url>\`, or forget with \`--clear-url\`.`;
    case 'lan':
      if (!tunnel) {
        return `No remote URL saved, using your LAN address. Set one with \`${APP_SHORT_ID} pair --set-url ${BASE_URL_EXAMPLE}\` to pair off-network devices.`;
      }
      return `Using LAN address (overriding saved remote URL). Run without \`--lan\` to use the remote URL.`;
    case 'local':
      if (!tunnel) {
        return `Only localhost is usable from this machine. Set a remote URL with \`${APP_SHORT_ID} pair --set-url ${BASE_URL_EXAMPLE}\` for off-network pairing.`;
      }
      return `Using localhost (overriding saved remote URL). Run without \`--local\` to use the remote URL.`;
  }
}

function printProbeWarning(
  baseUrl: string,
  probe: Exclude<Awaited<ReturnType<typeof probeHealth>>, { status: 'ok' }>,
) {
  switch (probe.status) {
    case 'offline':
      console.log(
        pc.yellow(
          `! Nothing is responding at ${baseUrl}. URL below assumes that target. Start the server or run \`${APP_SHORT_ID} pair\` again afterward.`,
        ),
      );
      return;
    case 'unreachable':
      console.log(
        pc.yellow(
          `! ${baseUrl} is reachable but /api/health didn't respond (${probe.detail}). If the dev server is still compiling, try again in a few seconds.`,
        ),
      );
      return;
    case 'unknown-app':
      console.log(
        pc.yellow(
          `! Something is responding at ${baseUrl} but it doesn't look like ${APP_SHORT_ID} (${probe.detail}).`,
        ),
      );
      return;
  }
}
