/**
 * Two browsers that have both been used meet for the first time, such as a
 * laptop's and the Home's (docs/shared-home-browser.md, "Two used browsers").
 *
 * A site goes as a whole. Some of one sign-in beside some of another would
 * tell it about two people at once, and it would sign out both. Where they both
 * have something the Home's stays, since agents may be working with it, unless
 * the Home only looked around where this one is signed in.
 */
import { hostOfKey, isCookieKey, isLess, isLikelySignIn, readCookie, readSiteKey, sitesOf, type SignInKey } from './model';

/** What says who is signed in, by name. */
function signInNames(entries: Map<SignInKey, string>): Set<string> {
  return new Set([...entries].flatMap(([key, value]) => {
    const site = readSiteKey(key);
    if (site) return [site.name];
    const cookie = readCookie(key, value);
    return cookie && isLikelySignIn(cookie) ? [cookie.name] : [];
  }));
}

function bySite(entries: Map<SignInKey, string>, siteOf: (host: string) => string): Map<string, Map<SignInKey, string>> {
  const sites = new Map<string, Map<SignInKey, string>>();
  for (const [key, value] of entries) {
    const site = siteOf(hostOfKey(key));
    const some = sites.get(site);
    if (some) some.set(key, value); else sites.set(site, new Map([[key, value]]));
  }
  return sites;
}

export interface Meeting {
  /** What the Home should have from here. Null for something of its own that goes. */
  tell: Map<SignInKey, string | null>;
  /** What this browser should have from there, the same way. */
  take: Map<SignInKey, string | null>;
}

export function meet(ours: Map<SignInKey, string>, theirs: Map<SignInKey, string>): Meeting {
  const domains = [...ours, ...theirs].flatMap(([key, value]) => (isCookieKey(key) ? readCookie(key, value)?.domain ?? [] : []));
  const siteOf = sitesOf(domains);
  const [here, there] = [bySite(ours, siteOf), bySite(theirs, siteOf)];
  const meeting: Meeting = { tell: new Map(), take: new Map() };
  for (const site of new Set([...here.keys(), ...there.keys()])) {
    const [mine, other] = [here.get(site) ?? new Map<SignInKey, string>(), there.get(site) ?? new Map<SignInKey, string>()];
    const minesStays = !other.size || isLess(signInNames(other), signInNames(mine));
    const [staying, leaving, to] = minesStays ? [mine, other, meeting.tell] : [other, mine, meeting.take];
    for (const [key, value] of staying) to.set(key, value);
    for (const key of leaving.keys()) if (!staying.has(key)) to.set(key, null);
  }
  return meeting;
}
