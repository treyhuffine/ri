/**
 * Connecting this device to an existing home (docs/homes-spec.md §3.1).
 *
 * The person gets a pairing link from their home the way they pair a phone
 * (Settings, Devices: the QR code or its link, `<address>/pair#pair=...`).
 * Connecting checks that the address answers as a Ri home that knows the
 * link, learns the home's stable id, name and device, exchanges the link's
 * code for this device's key, and saves the connection. The code works once,
 * so it's exchanged last, when nothing else can refuse. A link that carries
 * a key itself (`<address>/#token=...`, from an older home) is used as it is.
 * The home's address is only where to find it: the id is what later checks
 * compare. No new account, identity service, or tunnel is involved.
 *
 * Remote homes must use HTTPS. Plain HTTP is accepted only for this
 * device's own loopback address, or when the person explicitly allows it
 * for a trusted home network.
 */

import { PAIRING_TOKEN_FRAGMENT_KEY } from '@/constants/app';
import { PAIR_PREVIEW_PATH, PAIR_REDEEM_PATH, pairingFromFragment, type PairingSecret } from '@/lib/devices/pairing-link';
import type { PairingPreview } from '@/lib/devices/pairing';
import { normalizeHomeUrl, writeConnection, type ConnectionConfig } from './config';
import { homeFetch, HomeRequestError, type HomeSummary } from './home-client';

export class ConnectError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConnectError';
  }
}

export type ParsedPairingLink = { homeUrl: string } & PairingSecret;

/** Read a pairing link: the address, and the code or key in its fragment. */
export function parsePairingLink(raw: string): ParsedPairingLink {
  const text = raw.trim();
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    throw new ConnectError("That isn't a link. Paste the whole pairing link from Devices settings in your Ri.");
  }
  const inQuery = url.searchParams.get(PAIRING_TOKEN_FRAGMENT_KEY);
  const secret = pairingFromFragment(url.hash) ?? (inQuery ? { token: inQuery } : null);
  if (!secret) {
    throw new ConnectError(
      "That link has no pairing code. Use the pairing link from Devices settings in your Ri, the one its QR code opens.",
    );
  }
  return { homeUrl: normalizeHomeUrl(`${url.protocol}//${url.host}`), ...secret };
}

function isLoopback(hostname: string): boolean {
  return hostname === 'localhost' || hostname === '::1' || hostname === '[::1]' || /^127\./.test(hostname);
}

export function assertSecureAddress(homeUrl: string, opts: { allowInsecureHttp?: boolean } = {}): void {
  const url = new URL(homeUrl);
  if (url.protocol === 'https:' || isLoopback(url.hostname) || opts.allowInsecureHttp) return;
  throw new ConnectError(
    `${homeUrl} isn't HTTPS, so the key and everything you send would cross the network unencrypted. ` +
      "Use the HTTPS address of your Ri (its Beamd address, for example). On a home network you trust, pass --insecure-http.",
  );
}

export interface ConnectResult {
  connection: ConnectionConfig;
  home: HomeSummary;
}

/** Said in this device's own words: an address that isn't a Ri can answer with anything. */
const LINK_REFUSALS: Record<string, string> = {
  invalid: "That pairing link isn't valid. Make a new one in Devices settings in your Ri.",
  used: 'That pairing link was already used. Each link works once, so make a new one in Devices settings in your Ri.',
  expired: 'That pairing link has expired. Make a new one in Devices settings in your Ri.',
};
const ANSWER_LIMIT = 64 * 1024;

/** Call one of the two routes a pairing link's code reaches before this device has a key. */
async function askWithCode<T extends object>(link: { homeUrl: string; code: string }, path: string): Promise<Partial<T>> {
  const probe = { homeUrl: link.homeUrl, credential: null, homeName: 'your Ri', homeHostName: null };
  let res: Response;
  try {
    res = await homeFetch(probe, path, { method: 'POST', body: JSON.stringify({ code: link.code }), redirect: 'error' });
  } catch (err) {
    if (!(err instanceof HomeRequestError)) throw err;
    // A home that makes these links never asks for a key here.
    throw new ConnectError(err.problem === 'unauthorized' ? `${link.homeUrl} didn't accept that pairing link. Make a new one in Devices settings in your Ri and try again.` : err.message);
  }
  const text = await res.text();
  let body: unknown = null;
  try {
    if (text.length <= ANSWER_LIMIT) body = JSON.parse(text);
  } catch {
    // Not a Ri's answer: said below.
  }
  if (!res.ok) throw new ConnectError(LINK_REFUSALS[(body as { error?: string } | null)?.error ?? ''] ?? `${link.homeUrl} answered with HTTP ${res.status}.`);
  if (!body || typeof body !== 'object') throw new ConnectError(`${link.homeUrl} didn't answer like a Ri.`);
  return body as Partial<T>;
}

/** What a pairing link leads to, without using it. */
export async function previewPairingLink(link: { homeUrl: string; code: string }): Promise<PairingPreview> {
  const { home, device, activeDeviceIds } = await askWithCode<PairingPreview>(link, PAIR_PREVIEW_PATH);
  if (!home?.id || !device || !Array.isArray(activeDeviceIds)) throw new ConnectError(`${link.homeUrl} didn't answer like a Ri.`);
  return { home, device, activeDeviceIds };
}

/** This device's own key: exchanged for a link's code, which can't be used again, or the one the link carries. */
export async function keyFromPairingLink(link: ParsedPairingLink): Promise<string> {
  if ('token' in link) return link.token;
  const { token } = await askWithCode<{ token: string }>(link, PAIR_REDEEM_PATH);
  if (!token) throw new ConnectError(`${link.homeUrl} didn't answer like a Ri.`);
  return token;
}

/**
 * Check the home answers as a Ri home and accepts this link, and that the
 * link wasn't made for another device, without using it. Saves nothing, so
 * callers can check before changing anything on this device.
 */
export async function verifyPairingLink(link: ParsedPairingLink, opts: { allowInsecureHttp?: boolean } = {}): Promise<HomeSummary> {
  assertSecureAddress(link.homeUrl, opts);
  if ('code' in link) {
    const { home, device } = await previewPairingLink(link);
    if (device.id === home.host.id) {
      throw new ConnectError(`That link is for ${home.host.name}, the computer running your Ri. Make one for this computer in Devices settings in your Ri.`);
    }
    if (device.kind === 'phone' || device.kind === 'tablet') {
      throw new ConnectError(`That link is for a ${device.kind}, ${device.name}. It still works there. Make one for this computer in Devices settings in your Ri.`);
    }
    return home;
  }
  const probe = { homeUrl: link.homeUrl, credential: link.token, homeName: 'your Ri', homeHostName: null };
  let res: Response;
  try {
    res = await homeFetch(probe, '/api/home');
  } catch (err) {
    if (err instanceof HomeRequestError) {
      throw new ConnectError(
        err.problem === 'unauthorized'
          ? `${link.homeUrl} didn't accept that pairing key. Make a new link in Devices settings in your Ri and try again.`
          : err.message,
      );
    }
    throw err;
  }
  if (res.status === 404) {
    throw new ConnectError(`${link.homeUrl} runs an older version of Ri that can't accept connected devices. Update it first.`);
  }
  if (!res.ok) throw new ConnectError(`${link.homeUrl} answered with HTTP ${res.status}.`);
  const home = (await res.json().catch(() => null)) as HomeSummary | null;
  if (!home?.id) throw new ConnectError(`${link.homeUrl} didn't answer like a Ri.`);
  return home;
}

/** The Home's key for sign-ins, when the link says which it is. */
export const fingerprintOfLink = (link: ParsedPairingLink): string | null => ('code' in link && link.fingerprint) || null;

/** Save a connection to a home `verifyPairingLink` confirmed, with the key from `keyFromPairingLink`. */
export function saveConnection(link: ParsedPairingLink, credential: string, home: HomeSummary): ConnectionConfig {
  return writeConnection({
    homeId: home.id,
    homeName: home.name,
    homeUrl: link.homeUrl,
    homeHostName: home.host?.name ?? null,
    credential,
    connectedAt: new Date().toISOString(),
    deviceId: null,
    fingerprint: fingerprintOfLink(link),
  });
}

/** Check the home accepts this link, get this device's key, then save the connection. Nothing is saved when either fails. */
export async function connectToHome(link: ParsedPairingLink, opts: { allowInsecureHttp?: boolean } = {}): Promise<ConnectResult> {
  const home = await verifyPairingLink(link, opts);
  return { connection: saveConnection(link, await keyFromPairingLink(link), home), home };
}

/**
 * The home answers at a new address now (docs/homes-spec.md §10.3: "guide
 * clients and workers through address replacement without changing their
 * work identity"): re-point this device, with its key and its identity as
 * they are, once the new address answers as the same home and accepts the key.
 */
export async function changeHomeAddress(
  current: ConnectionConfig,
  rawUrl: string,
  opts: { allowInsecureHttp?: boolean } = {},
): Promise<ConnectionConfig> {
  let homeUrl: string;
  try {
    const url = new URL(rawUrl.trim());
    homeUrl = normalizeHomeUrl(`${url.protocol}//${url.host}`);
  } catch {
    throw new ConnectError(`${rawUrl} isn't an address. Give it like https://ri-you.beamd.run.`);
  }
  assertSecureAddress(homeUrl, opts);
  let res: Response;
  try {
    res = await homeFetch({ ...current, homeUrl }, '/api/home');
  } catch (err) {
    if (err instanceof HomeRequestError) {
      throw new ConnectError(
        err.problem === 'unauthorized'
          ? `${homeUrl} didn't accept this device's key, so it isn't ${current.homeName} as this device knows it.`
          : err.message,
      );
    }
    throw err;
  }
  if (!res.ok) throw new ConnectError(`${homeUrl} answered with HTTP ${res.status}.`);
  const home = (await res.json().catch(() => null)) as HomeSummary | null;
  if (!home?.id) throw new ConnectError(`${homeUrl} didn't answer like a Ri.`);
  if (home.id !== current.homeId) {
    throw new ConnectError(`${homeUrl} is a different Ri (${home.name}), not ${current.homeName}. Nothing was changed.`);
  }
  return writeConnection({ ...current, homeUrl, homeName: home.name, homeHostName: home.host?.name ?? current.homeHostName });
}
