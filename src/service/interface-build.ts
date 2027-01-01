/** The Vite interface's files on disk, as `scripts/build-interface.mjs` leaves them. */
import fs from 'node:fs';
import path from 'node:path';
import type { PageModule } from '@/interface/routes';

interface Files { js: string[]; css: string[] }

/** `build.json` in a build's folder: what a page has to load, so the Home can name it all at once. */
export interface InterfaceBuild extends Files {
  entry: string;
  /** What each page loads beyond the entry. */
  pages: Partial<Record<PageModule, Files>>;
  /** The dashboard's loading frame, on screen before any script has run. */
  loading: string;
}

export const BUILD_ID = /^[a-f0-9]{16}$/;

export const interfaceFolder = (repo: string) => path.join(/* turbopackIgnore: true */ repo, 'dist/interface');

/** The build this installation serves, or null when it has none. */
export function readInterfaceBuild(repo: string): (InterfaceBuild & { id: string }) | null {
  const folder = interfaceFolder(repo);
  try {
    const id = fs.readFileSync(path.join(/* turbopackIgnore: true */ folder, 'current'), 'utf8').trim();
    if (!BUILD_ID.test(id)) return null;
    return { id, ...JSON.parse(fs.readFileSync(path.join(/* turbopackIgnore: true */ folder, id, 'build.json'), 'utf8')) as InterfaceBuild };
  } catch {
    return null;
  }
}
