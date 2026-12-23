/** The record starts with whatever the person was already signed in to here. */
import fs from 'node:fs';
import { getBrowserProfileDir } from '@/lib/config/paths';
import { getDefaultProfile } from '../config';
import { getSession } from '../runtime';
import { signInStore } from './store';

/** Opens the person's browser unseen the first time, since only the browser can read them. */
export async function ensureRecord(): Promise<void> {
  const profile = getDefaultProfile();
  const store = signInStore(profile);
  if (store.replicas[profile]?.store === store.id || !fs.existsSync(/* turbopackIgnore: true */ getBrowserProfileDir(profile))) return;
  await getSession({ profile, headless: true }).catch(error => console.warn('[browser] Sign-ins could not be read:', error instanceof Error ? error.message : error));
}
