/** Puts sign-ins from another browser in one of Ri's, on the Home or in the desktop app. */
import { fromRaw, toRaw, type CookieAccess } from '../sign-ins/jar';
import { cookieKey, isSignInCookie, type JarCookie } from '../sign-ins/model';

/** One a browser won't take makes it refuse the lot it came in. */
const AT_ONCE = 200;
const hostOf = ({ domain }: JarCookie) => domain.replace(/^\./, '');

/**
 * What was here for the same sites goes, or a site would be told about two
 * people at once. Other sites stay as they were. How many are in place after.
 */
export async function giveSignIns({ read, write }: CookieAccess, cookies: JarCookie[]): Promise<number> {
  const hosts = new Set(cookies.map(hostOf));
  const coming = new Set(cookies.map(cookieKey));
  const had = (await read()).filter(raw => !raw.partitionKeyOpaque).map(fromRaw);
  const old = had.filter(cookie => !cookie.partition && hosts.has(hostOf(cookie)) && isSignInCookie(cookie) && !coming.has(cookieKey(cookie)));
  // One that ended in the past is how a browser is told to drop it.
  const all = [...old.map(cookie => toRaw({ ...cookie, expires: 1 })), ...cookies.map(toRaw)];
  for (let from = 0; from < all.length; from += AT_ONCE) {
    const some = all.slice(from, from + AT_ONCE);
    await write(some).catch(async () => { for (const one of some) await write([one]).catch(() => { /* it stays behind */ }); });
  }
  const now = new Map((await read()).map(fromRaw).map(cookie => [cookieKey(cookie), cookie.value]));
  return cookies.filter(cookie => now.get(cookieKey(cookie)) === cookie.value).length;
}
