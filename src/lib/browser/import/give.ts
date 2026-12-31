/** Puts sign-ins from another browser in one of Ri's, on the Home or in the desktop app. */
import { fromRaw, toRaw, type CookieAccess } from '../sign-ins/jar';
import { cookieKey, isLess, isLikelySignIn, isSignInCookie, signInNames, sitesOf, type JarCookie } from '../sign-ins/model';
import { ImportProblem, unlessStopped } from './read';

/** One a browser won't take makes it refuse the lot it came in. */
const AT_ONCE = 200;
const hostOf = ({ domain }: JarCookie) => domain.replace(/^\./, '');

function bySite(cookies: JarCookie[], siteOf: (host: string) => string): Map<string, JarCookie[]> {
  const sites = new Map<string, JarCookie[]>();
  for (const cookie of cookies) {
    const site = siteOf(hostOf(cookie));
    const some = sites.get(site);
    if (some) some.push(cookie); else sites.set(site, [cookie]);
  }
  return sites;
}

const lasts = ({ expires }: JarCookie) => expires !== null;
const likelyNames = (cookies: JarCookie[]) => new Set(cookies.filter(isLikelySignIn).map(({ name }) => name));

/**
 * Whether a site's sign-in here stays. With everything brought in, it does
 * unless the other browser clearly has one: not when all it has is here too,
 * beside more. A short sign-in, or one that ends with the browser, is only
 * told by that. For a site they asked for by name, the ones that end with the
 * browser don't count, since the other one's file seldom has them.
 */
function staysHere(theirs: JarCookie[], ours: JarCookie[], byName: boolean): boolean {
  if (byName) return isLess(signInNames(theirs.filter(lasts)), signInNames(ours.filter(lasts)));
  const [there, here] = [likelyNames(theirs), likelyNames(ours)];
  return (here.size > there.size && [...there].every(name => here.has(name))) || isLess(signInNames(theirs), signInNames(ours));
}

export interface GiveOptions { browser: string; site?: string; signal?: AbortSignal }

/**
 * A site that's brought in replaces what was here for it, or it would be told
 * about two people at once. One the other browser isn't signed in to stays as
 * it was, and so does every site it doesn't have. So does one where this
 * browser refuses part of the sign-in: half of theirs isn't worth what works
 * here. How many are in place after.
 *
 * Cancelled before the first of it is in, nothing changes. After that it's
 * finished, since half of it would be worse than either.
 */
export async function giveSignIns({ read, write }: CookieAccess, cookies: JarCookie[], { browser, site, signal }: GiveOptions): Promise<number> {
  const had = (await read()).filter(raw => !raw.partitionKeyOpaque).map(fromRaw).filter(cookie => !cookie.partition && isSignInCookie(cookie));
  const siteOf = sitesOf([...had, ...cookies].map(({ domain }) => domain));
  const here = bySite(had, siteOf);
  const coming = [...bySite(cookies, siteOf)].filter(([name, theirs]) => !staysHere(theirs, here.get(name) ?? [], !!site));
  if (site && !coming.length) throw new ImportProblem(`You aren't signed in to ${site} in ${browser}, or only until you close it. Your sign-in here stays as it is.`);
  const given = coming.flatMap(([, theirs]) => theirs);
  const put = async (all: object[]) => {
    for (let from = 0; from < all.length; from += AT_ONCE) {
      const some = all.slice(from, from + AT_ONCE);
      await write(some).catch(async () => { for (const one of some) await write([one]).catch(() => { /* it stays behind */ }); });
    }
  };
  unlessStopped(signal);
  await put(given.map(toRaw));
  const now = new Map((await read()).map(fromRaw).map(cookie => [cookieKey(cookie), cookie.value]));
  const isIn = (cookie: JarCookie) => now.get(cookieKey(cookie)) === cookie.value;
  let count = 0;
  await put(coming.flatMap(([name, theirs]) => {
    const ours = here.get(name) ?? [];
    const keep = ours.some(isLikelySignIn) && !theirs.filter(isLikelySignIn).every(isIn);
    if (!keep) count += theirs.filter(isIn).length;
    const [staying, leaving] = keep ? [ours, theirs] : [theirs, ours];
    const keys = new Set(staying.map(cookieKey));
    // One that ended in the past is how a browser is told to drop it.
    return [...leaving.filter(cookie => !keys.has(cookieKey(cookie))).map(cookie => toRaw({ ...cookie, expires: 1 })), ...(keep ? ours.map(toRaw) : [])];
  }));
  if (given.length && !count) throw new ImportProblem(site ? `Ri's browser couldn't take your sign-in to ${site} from ${browser}. The one here stays as it is.` : `Ri's browser couldn't take your sign-ins from ${browser}. Nothing here changed.`);
  return count;
}
