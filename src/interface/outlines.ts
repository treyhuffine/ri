/**
 * What a page looks like before any script has run: its outline, with the real
 * labels and nothing of anyone's. The build draws each one once
 * (`draw-outlines.tsx`), and the Home sends it inside the page
 * (docs/vite-interface.md, "The first half second").
 */
import { viewFromSearchParams } from '@/lib/client/active-view';
import type { PageModule } from './routes';

/**
 * An address that looks like each one. A page that isn't here starts empty:
 * a team's own, which waits for its sign-in, and a new schedule, whose next
 * runs would be the ones from the day of the build.
 */
export const OUTLINES: Record<string, string> = {
  // The dashboard's views.
  home: '/', documents: '/notes', note: '/note/x', task: '/task/x', agent: '/?agent=x', execution: '/?session=x', skill: '/?skill=x',
  apps: '/apps', app: '/apps/~connected/x', 'app-build': '/apps/build/x',
  // The other pages, by module.
  results: '/results', result: '/results/x', runs: '/runs', run: '/runs/x', triggers: '/triggers', trigger: '/triggers/x', pair: '/pair',
  // Any page that waits to hear who is looking.
  loading: '/',
};
const WAIT_FOR_VIEWER = new Set<PageModule>(['dashboard', 'space', 'results', 'result']);

/** The one a page opens with. `known` is whether the Home already said who is looking. */
export function outlineFor(page: PageModule, address: URL, known: boolean): string {
  if (!known && WAIT_FOR_VIEWER.has(page)) return 'loading';
  if (page !== 'dashboard') return page;
  const view = viewFromSearchParams(address.searchParams, address.pathname);
  if (view.kind === 'documents') return view.doc?.type ?? 'documents';
  if (view.kind !== 'apps') return view.kind;
  const [place] = view.route.split('/');
  return place === '~connected' ? 'app' : place === 'build' ? 'app-build' : 'apps';
}
