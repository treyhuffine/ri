/** The Vite interface's files on disk, as `scripts/build-interface.mjs` leaves them. */
import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import type { PageModule } from '@/interface/routes';

/** Files sit side by side in a build's folder, so a name is never a path. */
export const FILE_NAME = /^[\w-][\w.-]*$/;
export const BUILD_ID = /^[a-f0-9]{16}$/;

const names = z.array(z.string().regex(FILE_NAME));
const files = z.object({ js: names, css: names });
/** `build.json` in a build's folder: what a page has to load, so the Home can name it all at once. */
const buildSchema = files.extend({
  /** The Ri it was made for (`src/interface/contract.ts`). */
  contract: z.number(),
  entry: z.string().regex(FILE_NAME),
  /** What each page loads beyond the entry. */
  pages: z.record(z.string(), files),
});
export type InterfaceBuild = Omit<z.infer<typeof buildSchema>, 'pages'> & { pages: Partial<Record<PageModule, z.infer<typeof files>>> };

export const interfaceFolder = (repo: string) => path.join(/* turbopackIgnore: true */ repo, 'dist/interface');

/** What a page shows before any script has run (`src/interface/outlines.ts`). Empty when the build has none for it. */
export function readOutline(repo: string, id: string, name: string): string {
  try { return fs.readFileSync(path.join(/* turbopackIgnore: true */ interfaceFolder(repo), id, `${name}.html`), 'utf8'); } catch { return ''; }
}

/** The newest build in a checkout, or null when it has none. */
export function readInterfaceBuild(repo: string): (InterfaceBuild & { id: string }) | null {
  const folder = interfaceFolder(repo);
  try {
    const id = fs.readFileSync(path.join(/* turbopackIgnore: true */ folder, 'current'), 'utf8').trim();
    if (!BUILD_ID.test(id)) return null;
    return { id, ...buildSchema.parse(JSON.parse(fs.readFileSync(path.join(/* turbopackIgnore: true */ folder, id, 'build.json'), 'utf8'))) };
  } catch {
    return null;
  }
}
