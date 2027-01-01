/**
 * Which page an address shows. The Home reads it to answer a page request, and
 * the browser to follow a link, so both agree. An address that isn't here has
 * no page. No imports beyond the space's own address rules.
 */
import { spaceIdFromPath } from '@/lib/spaces/document';

/** The modules in `src/interface/pages/`, one per page. */
export const PAGE_MODULES = [
  'dashboard', 'team', 'space', 'team-note', 'team-task', 'results', 'result', 'runs', 'run',
  'triggers', 'new-trigger', 'trigger', 'pair', 'join', 'connect', 'authorize',
  'gallery', 'playground', 'integrations-test', 'speech-test', 'execution-chat',
] as const;
export type PageModule = (typeof PAGE_MODULES)[number];

/** A page to draw, or the address to go to instead. */
type Destination = PageModule | { to: string };

interface Row {
  personal: Destination;
  /** In a team's own Home, when it differs. Null where a team has no such page. */
  team?: Destination | null;
}

/** Fixed addresses come before the ones with a name in brackets, which match anything. */
export const INTERFACE_PAGES: Record<string, Row> = {
  '/': { personal: 'dashboard', team: 'team' },
  '/apps/[[...path]]': { personal: 'dashboard' },
  '/notes': { personal: 'dashboard', team: { to: '/?view=notes' } },
  '/note/[id]': { personal: 'dashboard', team: 'team-note' },
  '/task/[id]': { personal: 'dashboard', team: 'team-task' },
  '/results': { personal: 'results' },
  '/results/[id]': { personal: 'result' },
  '/runs': { personal: 'runs' },
  '/runs/[id]': { personal: 'run' },
  '/triggers': { personal: 'triggers' },
  '/triggers/new': { personal: 'new-trigger' },
  '/triggers/[id]': { personal: 'trigger' },
  '/space/[teamId]': { personal: 'space', team: null },
  '/space/[teamId]/results': { personal: 'results', team: null },
  '/space/[teamId]/results/[id]': { personal: 'result', team: null },
  '/pair': { personal: 'pair' },
  '/join': { personal: { to: '/' }, team: 'join' },
  '/welcome': { personal: { to: '/' } },
  // Where an agent sends someone to connect an account, and where another app's Connect lands.
  '/connect': { personal: 'connect' },
  '/oauth/authorize': { personal: 'authorize' },
  // Ri's own workbench pages.
  '/gallery': { personal: 'gallery' },
  '/playground': { personal: 'playground' },
  '/static-design': { personal: 'dashboard' },
  '/integrations-test': { personal: 'integrations-test' },
  '/test/stt': { personal: 'speech-test' },
  '/dev/execution-chat': { personal: 'execution-chat' },
};

/** Pages the Home fills in for each request (`PageContext.data`), so a link to one always asks it. */
export const LOADED_PAGES = new Set<PageModule>(['connect', 'authorize']);

export type PageParams = Record<string, string | string[]>;
export type Route = { page: PageModule; params: PageParams; space: string | null } | { redirect: string };

/** The parameters in a path, as they stand in the address, or null when it isn't this page. */
function match(pattern: string, segments: string[]): PageParams | null {
  const parts = pattern.split('/').filter(Boolean);
  const params: PageParams = {};
  for (const [index, part] of parts.entries()) {
    const rest = /^\[\[\.\.\.(.+)\]\]$/.exec(part);
    if (rest) {
      if (segments.length > index) params[rest[1]] = segments.slice(index);
      return params;
    }
    const segment = segments[index];
    if (segment === undefined) return null;
    const name = /^\[(.+)\]$/.exec(part)?.[1];
    if (name) params[name] = segment;
    else if (part !== segment) return null;
  }
  return segments.length === parts.length ? params : null;
}

export function routeFor(pathname: string, team: boolean): Route | null {
  // The Home sends `/runs/` to `/runs`, so an address only counts once it's in that form.
  if (!pathname.startsWith('/') || (pathname !== '/' && pathname.endsWith('/')) || pathname.includes('//')) return null;
  const segments = pathname.split('/').filter(Boolean);
  for (const [pattern, row] of Object.entries(INTERFACE_PAGES)) {
    const params = match(pattern, segments);
    if (!params) continue;
    const destination = team && row.team !== undefined ? row.team : row.personal;
    if (destination === null) return null;
    if (typeof destination === 'object') return { redirect: destination.to };
    if (!('teamId' in params)) return { page: destination, params, space: null };
    const space = readSpace(pathname);
    return space ? { page: destination, params, space } : null;
  }
  return null;
}

function readSpace(pathname: string): string | null {
  try { return spaceIdFromPath(pathname); } catch { return null; }
}
