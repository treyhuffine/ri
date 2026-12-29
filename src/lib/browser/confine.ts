/**
 * Where an agent's browser may go.
 *
 * Security is the login scope the user curates, not a cage on the agent (see
 * the proposal, section 6). It opens what runs on this computer and network,
 * since that's where the app it's building runs, and an agent with a shell
 * reaches those anyway. Two places stay shut: a cloud's metadata endpoint,
 * which hands out the machine's own keys, and Ri itself, where an agent would
 * be answering its own questions as the person.
 *
 * A script an agent runs on a public page can't reach into the local network.
 * That page's owner wrote part of what the script sees.
 */

import { ActionError } from '@/lib/actions/types';

const METADATA_HOSTS = new Set(['metadata.google.internal', 'metadata.goog']);

function ipv4Parts(host: string): number[] | null {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!m) return null;
  const parts = m.slice(1).map(Number);
  if (parts.some((p) => p > 255)) return null;
  return parts;
}

function isPrivateIp(host: string): boolean {
  // IPv6 (only a literal has a colon, so a hostname like fda.gov never matches):
  // unspecified, loopback, link-local, unique-local (fc00::/7), and an IPv4
  // address mapped into IPv6, judged as that IPv4 address.
  if (host.includes(':')) {
    if (host === '::' || host === '::1') return true;
    if (/^fe[89ab][0-9a-f]:/.test(host)) return true;
    if (/^f[cd][0-9a-f]{2}:/.test(host)) return true;
    const dotted = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(host);
    if (dotted) return isPrivateIp(dotted[1]);
    // The URL parser normalizes ::ffff:127.0.0.1 to ::ffff:7f00:1.
    const hex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(host);
    if (hex) {
      const hi = parseInt(hex[1], 16);
      const lo = parseInt(hex[2], 16);
      return isPrivateIp(`${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`);
    }
    return false;
  }
  const parts = ipv4Parts(host);
  if (!parts) return false;
  const [a, b] = parts;
  if (a === 127) return true; // loopback
  if (a === 10) return true; // private
  if (a === 172 && b >= 16 && b <= 31) return true; // private
  if (a === 192 && b === 168) return true; // private
  if (a === 169 && b === 254) return true; // link-local + cloud metadata (169.254.169.254)
  if (a === 0) return true;
  return false;
}

/** `printer.local`, and the addresses a private network hands out (100.64 to 100.127). */
const NEARBY = /\.(local|localdomain|lan|internal|home|home\.arpa)$|^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d+\.\d+$/;

const bare = (hostname: string) => hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');

/** Whether it's on this computer, or an address only the network it's on can have. Those are plain http when nobody says. */
export function isLocalHost(hostname: string): boolean {
  const host = bare(hostname);
  // Chrome resolves every *.localhost name to loopback (Ri's own portless URL is one).
  return host === 'localhost' || host.endsWith('.localhost') || METADATA_HOSTS.has(host) || isPrivateIp(host);
}

/** The same, and the names such a network gives out: `printer.local`, or a lone word like `nas`. */
export const isNearby = (hostname: string): boolean => isLocalHost(hostname) || NEARBY.test(bare(hostname)) || !/[.:]/.test(bare(hostname));

/** Only this computer: `localhost`, a name under it, or a loopback address. */
function isLoopback(host: string): boolean {
  if (host === 'localhost' || host.endsWith('.localhost') || host === '::1' || host === '::' || host === '0.0.0.0') return true;
  return /^127\./.test(host) || /^::ffff:(127\.|7f)/.test(host);
}

/** Link-local, where clouds answer with the machine's keys, and the names for it. */
function isMetadata(host: string): boolean {
  return METADATA_HOSTS.has(host) || /^169\.254\./.test(host) || /^::ffff:(169\.254\.|a9fe:)/.test(host);
}

const portOf = (url: URL) => url.port || (url.protocol === 'https:' || url.protocol === 'wss:' ? '443' : '80');

/**
 * Ri itself: `own` holds the addresses it answers at, which can be a name the
 * person's other devices use. On this computer it has more names than those,
 * and there the port decides. A name like `ri.localhost` can share its port
 * with other apps, so that one only counts as itself.
 */
function isRi(url: URL, own: readonly string[]): boolean {
  const host = bare(url.hostname);
  return own.some((address) => {
    const ri = new URL(address);
    const name = bare(ri.hostname);
    return portOf(ri) === portOf(url) && (name === host || (isLoopback(name) && isLoopback(host) && !name.endsWith('.localhost')));
  });
}

/**
 * Whether a request may leave for this URL while an agent's script runs (see
 * evaluate.ts). `page` is the address of the page it runs on. A local page may
 * call its own server. Non-network schemes (data:, blob:) never reach a host,
 * so they pass.
 */
export function isRequestAllowed(rawUrl: string, page: string | null, own: readonly string[]): boolean {
  let u: URL;
  try {
    u = new URL(rawUrl);
  } catch {
    return false;
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:' && u.protocol !== 'ws:' && u.protocol !== 'wss:') return true;
  if (isMetadata(bare(u.hostname)) || isRi(u, own)) return false;
  return !isNearby(u.hostname) || (!!page && URL.canParse(page) && isNearby(new URL(page).hostname));
}

const RI_ITSELF = 'Use Ri\'s actions for its tasks, notes and chats.';

const noMetadata = (host: string) => new ActionError('unsupported', `Refusing to open a metadata address (${host}).`);

/** Throw if a link or a redirect led to a page that an agent may not open. */
export function assertMayShow(address: string, own: readonly string[]): void {
  if (!URL.canParse(address)) return;
  const url = new URL(address);
  if (isMetadata(bare(url.hostname))) throw noMetadata(bare(url.hostname));
  if (isRi(url, own)) throw new ActionError('unsupported', 'This page is Ri itself, which is the person\'s to use.', `${RI_ITSELF} Open another address to go on.`);
}

/** Throw if an agent may not open this address. */
export function assertNavigable(rawUrl: string, own: readonly string[]): void {
  let u: URL;
  try {
    u = new URL(rawUrl);
  } catch {
    throw new ActionError('invalid_params', `Invalid URL: ${rawUrl}`);
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') {
    throw new ActionError('unsupported', `Only http and https are allowed, not ${u.protocol}`, 'Write a local address in full, like http://localhost:3000.');
  }
  if (isMetadata(bare(u.hostname))) throw noMetadata(bare(u.hostname));
  if (isRi(u, own)) throw new ActionError('unsupported', 'That address is Ri itself, which is the person\'s to use.', RI_ITSELF);
}
