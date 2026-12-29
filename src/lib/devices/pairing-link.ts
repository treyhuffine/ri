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

/** `<home>/pair#pair=<code>`. The code is in the fragment, which browsers never send to a server. */
export function pairingLink(baseUrl: string, code: string): string {
  return `${baseUrl.replace(/\/+$/, '')}${PAIR_PATH}#${PAIRING_CODE_FRAGMENT_KEY}=${code}`;
}

/** What signs a device in: a link's one-time code, or a key it can use as it is. */
export type PairingSecret = { code: string } | { token: string };

/** The code or key in a link's fragment (`#pair=<code>`, `#token=<key>`), or null. */
export function pairingFromFragment(hash: string): PairingSecret | null {
  const fragment = new URLSearchParams(hash.replace(/^#/, ''));
  const code = fragment.get(PAIRING_CODE_FRAGMENT_KEY);
  if (code) return { code };
  const token = fragment.get(PAIRING_TOKEN_FRAGMENT_KEY);
  return token ? { token } : null;
}

/** Read what a person pasted or scanned: a whole link, the code alone, or a key. Null when it's none of them. */
export function readPairing(raw: string): PairingSecret | null {
  const text = raw.trim();
  if (/^https?:\/\//i.test(text)) {
    try {
      return pairingFromFragment(new URL(text).hash);
    } catch {
      return null;
    }
  }
  if (/^rg_[\w-]+$/.test(text)) return { code: text };
  // `<app>_<env>_<random>`
  return /^[a-z]+_[a-z]+_[A-Za-z0-9]+$/.test(text) ? { token: text } : null;
}
