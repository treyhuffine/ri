/** Bringing sign-ins into a browser on the Home, from another browser on the same computer. */
import { ActionError } from '@/lib/actions/types';
import { processState } from '@/lib/process-state';
import { INCOGNITO } from '../agent-profile';
import { getHeadlessDefault, requireBrowser } from '../config';
import { browserOf } from '../profiles';
import { getSession } from '../runtime';
import { withCookies } from '../session';
import { signInsChanged } from '../sign-ins/home';
import type { JarCookie } from '../sign-ins/model';
import { giveSignIns } from './give';
import { ImportProblem, readPicked, readProfiles, readSignIns, unlessStopped, type ReadOptions } from './read';
import { SOURCE_KINDS, type FoundSource, type ImportAnswer } from './sources';
import { createImports } from './under-way';

const imports = processState('browser-imports', createImports);

/** The browser they come into. */
function into(profile: string): string {
  const browser = browserOf(profile);
  if (browser === INCOGNITO) throw new ActionError('unsupported', 'Incognito starts signed out, so there\'s nothing to import into.');
  return browser;
}

async function give(profile: string, { source, cookies }: { source: FoundSource; cookies: JarCookie[] }, site?: string, signal?: AbortSignal): Promise<{ imported: number }> {
  const browser = into(profile);
  // Joined even when it's open already. Until it's in step with the desktop app, what's put in it counts as old.
  await getSession({ profile, headless: getHeadlessDefault() });
  unlessStopped(signal);
  const imported = await withCookies(browser, access => giveSignIns(access, cookies, { browser: source.browser, site }));
  await signInsChanged(browser);
  return { imported };
}

async function told<T>(work: () => Promise<T>): Promise<T> {
  try { return await work(); }
  catch (error) { throw error instanceof ImportProblem ? new ActionError('unsupported', error.message) : error; }
}

/** Asked for in the Browser or in Settings. They can be looking for their password for a while, so the browser comes after. */
export async function importSignIns({ profile, source, ...options }: ReadOptions & { profile: string; source: string }): Promise<ImportAnswer> {
  requireBrowser();
  return told(() => imports.run(into(profile), async signal => {
    const picked = await readPicked(source, { ...options, signal });
    return 'cookies' in picked ? give(profile, picked, options.site, signal) : picked;
  }));
}

/** They cancelled while it waited for an answer. */
export const stopImport = (profile: string): void => imports.stop(into(profile));

/** `https://github.com/login` and `github.com` both mean github.com. */
function siteIn(address: string): string {
  try { return new URL(address.includes('://') ? address : `https://${address}`).hostname.replace(/^www\./, ''); }
  catch { throw new ActionError('invalid_params', `"${address}" isn't a site's address. It looks like github.com.`); }
}

/** Asked for by a command on this computer. */
export async function importCookies({ domain, source: kind = 'chrome', from, profile, ...options }: ReadOptions & { domain: string; source?: string; from?: string; profile: string }): Promise<{ imported: number; domain: string; source: string }> {
  const site = siteIn(domain);
  const source = SOURCE_KINDS.find(each => each === kind);
  if (!source) throw new ActionError('invalid_params', `Ri can't import from "${kind}". It can from ${SOURCE_KINDS.join(', ')}.`);
  into(profile);
  const places = await told(() => readProfiles(source, options));
  const wanted = from?.toLowerCase();
  const found = wanted ? places.find(({ folder, profile: name }) => folder.toLowerCase() === wanted || name?.toLowerCase() === wanted) : places.find(({ folder }) => folder === 'Default') ?? places[0];
  if (!found) {
    throw new ActionError('not_found', places.length ? `${places[0].browser} has no profile called "${from}".` : `There are no ${source} sign-ins on this computer.`,
      places.length ? `It has ${places.map(({ folder, profile: name }) => (name && name !== folder ? `"${folder}" (${name})` : `"${folder}"`)).join(', ')}.` : undefined);
  }
  const { imported } = await told(async () => give(profile, { source: found, cookies: await readSignIns(found, { ...options, site }) }, site));
  return { imported, domain: site, source };
}
