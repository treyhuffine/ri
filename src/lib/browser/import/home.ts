/** Bringing sign-ins into a browser on the Home, from another browser on the same computer. */
import { ActionError } from '@/lib/actions/types';
import { INCOGNITO } from '../agent-profile';
import { getHeadlessDefault, requireBrowser } from '../config';
import { browserOf } from '../profiles';
import { getSession } from '../runtime';
import { withCookies } from '../session';
import { signInsChanged } from '../sign-ins/home';
import { giveSignIns } from './give';
import { ImportProblem, readSignIns, type ReadOptions } from './read';
import { findSources, type FoundSource } from './sources';

async function bringIn(profile: string, source: FoundSource, options: ReadOptions): Promise<number> {
  const browser = browserOf(profile);
  if (browser === INCOGNITO) throw new ActionError('unsupported', 'Incognito starts signed out, so there\'s nothing to import into.');
  try {
    // They can be looking for their password for a while, so the browser comes after.
    const cookies = await readSignIns(source, options);
    // Joined even when it's open already. Until it's in step with the desktop app, what's put in it counts as old.
    await getSession({ profile, headless: getHeadlessDefault() });
    const imported = await withCookies(browser, access => giveSignIns(access, cookies, { browser: source.browser, site: options.site }));
    await signInsChanged(browser);
    return imported;
  } catch (error) {
    throw error instanceof ImportProblem ? new ActionError('unsupported', error.message) : error;
  }
}

/** Asked for in the Browser or in Settings. */
export async function importSignIns({ profile, source, ...options }: ReadOptions & { profile: string; source: string }): Promise<{ imported: number }> {
  requireBrowser();
  const found = findSources(options.computer).find(({ id }) => id === source);
  if (!found) throw new ActionError('not_found', 'That browser isn\'t on this computer any more.');
  return { imported: await bringIn(profile, found, options) };
}

/** `https://github.com/login` and `github.com` both mean github.com. */
function siteIn(address: string): string {
  try { return new URL(address.includes('://') ? address : `https://${address}`).hostname.replace(/^www\./, ''); }
  catch { throw new ActionError('invalid_params', `"${address}" isn't a site's address. It looks like github.com.`); }
}

/** Asked for by a command on this computer. */
export async function importCookies({ domain, source = 'chrome', from, profile, ...options }: ReadOptions & { domain: string; source?: string; from?: string; profile: string }): Promise<{ imported: number; domain: string; source: string }> {
  const site = siteIn(domain);
  const places = findSources(options.computer).filter(({ kind }) => kind === source);
  const wanted = from?.toLowerCase();
  const found = wanted ? places.find(({ folder, profile: name }) => folder.toLowerCase() === wanted || name?.toLowerCase() === wanted) : places.find(({ folder }) => folder === 'Default') ?? places[0];
  if (!found) {
    throw new ActionError('not_found', places.length ? `${places[0].browser} has no profile called "${from}".` : `There are no ${source} sign-ins on this computer.`,
      places.length ? `It has ${places.map(({ folder, profile: name }) => (name && name !== folder ? `"${folder}" (${name})` : `"${folder}"`)).join(', ')}.` : undefined);
  }
  return { imported: await bringIn(profile, found, { ...options, site }), domain: site, source };
}
