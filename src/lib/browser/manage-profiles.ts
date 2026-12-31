/** Making, naming and deleting the person's browser profiles (docs/shared-home-browser.md, "Profiles"). */
import fs from 'node:fs';
import { ActionError } from '@/lib/actions/types';
import { getBrowserProfileDir } from '@/lib/config/paths';
import { createNamedBrowserProfile, deleteNamedBrowserProfile, getNamedBrowserProfile, listNamedBrowserProfiles, renameNamedBrowserProfile } from '@/lib/db/browser-profile-queries';
import { forgetBrowserHistory } from './history';
import { browserIdentity, INCOGNITO_NAME, YOUR_BROWSER, type BrowserIdentity } from './profiles';
import { stopBrowser } from './runtime';
import { forgetSignIns } from './sign-ins/home';

/** A name no other profile has, since the name is how they tell them apart. */
function nameFor(raw: string, id?: string): string {
  const name = raw.trim().replace(/\s+/g, ' ');
  if (!name) throw new ActionError('invalid_params', 'Give the profile a name.');
  const taken = [YOUR_BROWSER, INCOGNITO_NAME, ...listNamedBrowserProfiles().filter(known => known.id !== id).map(known => known.name)];
  if (taken.some(known => known.toLowerCase() === name.toLowerCase())) throw new ActionError('conflict', `You already have a profile called ${name}.`);
  return name;
}

const gone = () => new ActionError('not_found', 'That profile was deleted.');

export function createProfile(name: string): BrowserIdentity {
  return browserIdentity(createNamedBrowserProfile({ name: nameFor(name) }).id);
}

export function renameProfile(id: string, name: string): BrowserIdentity {
  if (!renameNamedBrowserProfile(id, nameFor(name, id))) throw gone();
  return browserIdentity(id);
}

/** Its agents go back to the person's own first, so nothing opens it again while it goes. */
export async function deleteProfile(id: string): Promise<{ agents: string[] }> {
  if (!getNamedBrowserProfile(id)) throw gone();
  const agents = deleteNamedBrowserProfile(id);
  await stopBrowser(id, { whole: true });
  forgetBrowserHistory(id);
  await forgetSignIns(id);
  await fs.promises.rm(/* turbopackIgnore: true */ getBrowserProfileDir(id), { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  return { agents };
}
