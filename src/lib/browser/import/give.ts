/** Puts sign-ins from another browser in one of Ri's, on the Home or in the desktop app. */
import { fromRaw, toRaw, type CookieAccess } from '../sign-ins/jar';
import { cookieKey, isLikelySignIn, isSignInCookie, sitesOf, type JarCookie } from '../sign-ins/model';
import { ImportProblem } from './read';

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

/**
 * Whether the other browser only looked around where someone is signed in here.
 * A site gives everyone some of what it gives someone who signs in, so then it
 * has part of what's here and nothing more.
 */
function isLess(theirs: JarCookie[], ours: JarCookie[]): boolean {
  const names = (cookies: JarCookie[]) => new Set(cookies.filter(isLikelySignIn).map(({ name }) => name));
  const [coming, here] = [names(theirs), names(ours)];
  return coming.size < here.size && [...coming].every(name => here.has(name));
}

/**
 * A site that's brought in replaces what was here for it, or it would be told
 * about two people at once. One the other browser isn't signed in to stays as
 * it was, and so does every site it doesn't have. How many are in place after.
 */
export async function giveSignIns({ read, write }: CookieAccess, cookies: JarCookie[], { browser, site }: { browser: string; site?: string }): Promise<number> {
  const had = (await read()).filter(raw => !raw.partitionKeyOpaque).map(fromRaw).filter(cookie => !cookie.partition && isSignInCookie(cookie));
  const siteOf = sitesOf([...had, ...cookies].map(({ domain }) => domain));
  const here = bySite(had, siteOf);
  const coming = [...bySite(cookies, siteOf)].filter(([name, theirs]) => !isLess(theirs, here.get(name) ?? []));
  if (site && !coming.length) throw new ImportProblem(`You aren't signed in to ${site} in ${browser}, or only until you close it. Your sign-in here stays as it is.`);
  const given = coming.flatMap(([, theirs]) => theirs);
  const keys = new Set(given.map(cookieKey));
  const old = coming.flatMap(([name]) => here.get(name) ?? []).filter(cookie => !keys.has(cookieKey(cookie)));
  // One that ended in the past is how a browser is told to drop it.
  const all = [...old.map(cookie => toRaw({ ...cookie, expires: 1 })), ...given.map(toRaw)];
  for (let from = 0; from < all.length; from += AT_ONCE) {
    const some = all.slice(from, from + AT_ONCE);
    await write(some).catch(async () => { for (const one of some) await write([one]).catch(() => { /* it stays behind */ }); });
  }
  const now = new Map((await read()).map(fromRaw).map(cookie => [cookieKey(cookie), cookie.value]));
  return given.filter(cookie => now.get(cookieKey(cookie)) === cookie.value).length;
}
