/**
 * Writes `src/service/api-routes.ts`, the list of the API's addresses and the
 * file that answers each, from the folders under `src/app`. `pnpm dev` keeps it
 * up to date, and `src/service/api.test.ts` fails while it's stale.
 *
 *   pnpm api:routes
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const API_ROUTES_FILE = path.join(ROOT, 'src/service/api-routes.ts');

/** A name before `[id]`, which matches any one, before `[...path]`, which matches several. */
const rank = (segment: string) => (segment.startsWith('[[...') ? 3 : segment.startsWith('[...') ? 2 : segment.startsWith('[') ? 1 : 0);

export function byPrecedence(a: string, b: string): number {
  const [left, right] = [a.split('/'), b.split('/')];
  for (let index = 0; index < Math.min(left.length, right.length); index++) {
    const order = rank(left[index]) - rank(right[index]) || (left[index] < right[index] ? -1 : left[index] > right[index] ? 1 : 0);
    if (order) return order;
  }
  return left.length - right.length;
}

export function apiRoutesSource(app = path.join(ROOT, 'src/app')): string {
  const addresses = fs.readdirSync(app, { recursive: true, withFileTypes: true })
    .filter(entry => entry.isFile() && entry.name === 'route.ts')
    .map(entry => `/${path.relative(app, entry.parentPath).split(path.sep).join('/')}`)
    .sort(byPrecedence);
  return `/** Written by \`pnpm api:routes\` from the folders in \`src/app\`. Don't edit it. The first match answers. */
import type { RouteModule } from './api';

export const API_ROUTES: ReadonlyArray<readonly [address: string, load: () => Promise<RouteModule>]> = [
${addresses.map(address => `  ['${address}', () => import('@/app${address}/route')],`).join('\n')}
];
`;
}

export function writeApiRoutes(): void {
  const source = apiRoutesSource();
  if (fs.readFileSync(API_ROUTES_FILE, { encoding: 'utf8', flag: 'a+' }) !== source) fs.writeFileSync(API_ROUTES_FILE, source);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) writeApiRoutes();
