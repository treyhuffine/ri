/** Bringing sign-ins into a browser on the Home, from another browser on the same computer. */
import { ActionError } from '@/lib/actions/types';
import { INCOGNITO } from '../agent-profile';
import { getHeadlessDefault, requireBrowser } from '../config';
import { browserOf } from '../profiles';
import { getSession } from '../runtime';
import { isBrowserOpen, withCookies } from '../session';
import { signInsChanged } from '../sign-ins/home';
import { giveSignIns } from './give';
import { ImportProblem, readSignIns, type ReadOptions } from './read';
import { findSources, type FoundSource } from './sources';

/** What the person or a command asked for, once it's known which place that is. */
async function bringIn(profile: string, source: FoundSource, options: ReadOptions, open?: () => Promise<unknown>): Promise<number> {
  const browser = browserOf(profile);
  if (browser === INCOGNITO) throw new ActionError('unsupported', 'Incognito starts signed out, so there\'s nothing to import into.');
  // They can be looking for their password for a while, so the browser comes after.
  const cookies = await readSignIns(source, options).catch((error: unknown) => {
    throw error instanceof ImportProblem ? new ActionError('unsupported', error.message) : error;
  });
  if (!(await isBrowserOpen(browser))) await open?.();
  const imported = await withCookies(browser, access => giveSignIns(access, cookies));
  signInsChanged(browser);
  return imported;
}

/** Asked for in the Browser or in Settings. */
export async function importSignIns({ profile, source, ...options }: ReadOptions & { profile: string; source: string }): Promise<{ imported: number }> {
  requireBrowser();
  const found = findSources(options.computer).find(({ id }) => id === source);
  if (!found) throw new ActionError('not_found', 'That browser isn\'t on this computer any more.');
  // Opened as anyone looking at it would, so it closes again when nobody is.
  return { imported: await bringIn(profile, found, options, () => getSession({ profile, headless: getHeadlessDefault() })) };
}

/** Asked for by a command on this computer, which may not be where Ri runs. So it opens nobody's tabs. */
export async function importCookies({ domain, source = 'chrome', from, profile, ...options }: ReadOptions & { domain: string; source?: string; from?: string; profile: string }): Promise<{ imported: number; domain: string; source: string }> {
  const places = findSources(options.computer).filter(({ kind }) => kind === source);
  const wanted = from?.toLowerCase();
  const found = wanted ? places.find(({ folder, profile: name }) => folder.toLowerCase() === wanted || name?.toLowerCase() === wanted) : places.find(({ folder }) => folder === 'Default') ?? places[0];
  if (!found) {
    throw new ActionError('not_found', places.length ? `${places[0].browser} has no profile called "${from}".` : `There are no ${source} sign-ins on this computer.`,
      places.length ? `It has ${places.map(({ folder, profile: name }) => (name && name !== folder ? `"${folder}" (${name})` : `"${folder}"`)).join(', ')}.` : undefined);
  }
  return { imported: await bringIn(profile, found, { ...options, site: domain }), domain, source };
}
