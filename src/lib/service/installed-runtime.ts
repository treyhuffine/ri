/**
 * Which release a Home runs, and where its files are. Reading only, so the
 * desktop window can use it: the window's bundle has no native packages, and
 * `store.ts` and `runtime.ts` lock with better-sqlite3.
 */
import fs from 'node:fs';
import path from 'node:path';
import { getRuntimeBaseDir, getRuntimeInstallDir } from './paths';

export const RELEASE_ID = /^[a-f0-9]{64}$/;

export function storeDirectory(base = getRuntimeBaseDir()) {
  return path.join(/* turbopackIgnore: true */ base, 'releases');
}

/** Where a release's files are. The shared store first, then the folder of a
 * Home that staged it before the store existed. */
export function releaseDirectory(id: string, homeDirectory?: string, base = getRuntimeBaseDir()) {
  if (!RELEASE_ID.test(id)) throw new Error('Invalid release id');
  const shared = path.join(/* turbopackIgnore: true */ storeDirectory(base), id);
  if (!homeDirectory || fs.existsSync(/* turbopackIgnore: true */ shared)) return shared;
  const legacy = path.join(/* turbopackIgnore: true */ homeDirectory, 'releases', id);
  return fs.existsSync(/* turbopackIgnore: true */ legacy) ? legacy : shared;
}

export function installedRuntime(install = getRuntimeInstallDir()) {
  const active = path.join(/* turbopackIgnore: true */ install, 'active-release');
  if (!fs.existsSync(/* turbopackIgnore: true */ active)) return null;
  const id = fs.readFileSync(/* turbopackIgnore: true */ active, 'utf8').trim();
  if (!RELEASE_ID.test(id)) throw new Error('Invalid active runtime selection');
  const directory = releaseDirectory(id, install);
  return { id, directory, repo: path.join(/* turbopackIgnore: true */ directory, 'server'), node: path.join(/* turbopackIgnore: true */ directory, 'node/bin/node'), launcher: path.join(/* turbopackIgnore: true */ install, 'launch') };
}
