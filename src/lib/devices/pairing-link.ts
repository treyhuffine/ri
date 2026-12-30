/**
 * The link that signs a device in (docs/homes-build.md, "Pairing links work
 * once"). Client-safe: Settings and `ri pair` write it, and the pair page,
 * the sign-in page, `ri connect` and the desktop app read it.
 *
 * It opens the pair page rather than the app, because the code has to be
 * exchanged for a key before anything can load: the app's own first requests
 * would be refused, and a refusal signs the browser out.
 */
import { PAIRING_CODE_FRAGMENT_KEY, PAIRING_TOKEN_FRAGMENT_KEY } from '@/constants/app';

export const PAIR_PATH = '/pair';

/** Where a link's code is exchanged for a key, and where it's read without using it. */
export const PAIR_REDEEM_PATH = '/api/devices/pair';
export const PAIR_PREVIEW_PATH = '/api/devices/pair/preview';
/** Both take the code as their only credential, so the proxy lets them through without a key. */
export const PAIRING_PUBLIC_PATHS: ReadonlySet<string> = new Set([PAIR_REDEEM_PATH, PAIR_PREVIEW_PATH]);

/**
 * A computer's link also says which key the Home's sign-ins are locked with
 * (docs/shared-home-browser.md, "Between two computers"), after a dot. It's
 * part of the code because an older app takes a link with one thing in it and
 * sends that back whole, and the Home drops what's after the dot.
 */
export const withFingerprint = (code: string, fingerprint: string): string => `${code}.${fingerprint}`;
export const codeAlone = (code: string): string => code.split('.', 1)[0];
/** `fingerprintOf` in browser/sign-ins/lock.ts makes them. */
const FINGERPRINT = /^[\w-]{22}$/;

/** `<home>/pair#pair=<code>`. The code is in the fragment, which browsers never send to a server. */
export function pairingLink(baseUrl: string, code: string): string {
  return `${baseUrl.replace(/\/+$/, '')}${PAIR_PATH}#${PAIRING_CODE_FRAGMENT_KEY}=${code}`;
}

/** What signs a device in: a link's one-time code, with the fingerprint of the Home's key when it has one, or a key it can use as it is. */
export type PairingSecret = { code: string; fingerprint?: string } | { token: string };

/** The code or key in a link's fragment (`#pair=<code>`, `#token=<key>`), or null. */
export function pairingFromFragment(hash: string): PairingSecret | null {
  const fragment = new URLSearchParams(hash.replace(/^#/, ''));
  const code = fragment.get(PAIRING_CODE_FRAGMENT_KEY);
  if (code) {
    const alone = codeAlone(code);
    const fingerprint = code.slice(alone.length + 1);
    return { code: alone, ...(FINGERPRINT.test(fingerprint) ? { fingerprint } : {}) };
  }
  const token = fragment.get(PAIRING_TOKEN_FRAGMENT_KEY);
  return token ? { token } : null;
}

/** Read what a person pasted or scanned: a link, or a key on its own. Null when it's neither. */
export function readPairing(raw: string): PairingSecret | null {
  const text = raw.trim();
  if (/^https?:\/\//i.test(text)) {
    try {
      return pairingFromFragment(new URL(text).hash);
    } catch {
      return null;
    }
  }
  // `<app>_<env>_<random>`
  return /^[a-z]+_[a-z]+_[A-Za-z0-9]+$/.test(text) ? { token: text } : null;
}
