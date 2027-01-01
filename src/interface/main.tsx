/** The Vite interface: today's components, drawn without Next (docs/vite-interface.md). */
import '@/app/globals.css';
import { lazy, Suspense, useCallback, useEffect, type ComponentType } from 'react';
import { createRoot } from 'react-dom/client';
import { toast } from 'sonner';
import { AppShell } from '@/components/app/app-shell';
import { HomeLoading } from '@/components/home/home-loading';
import { currentSpaceId } from '@/lib/spaces/document';
import { NavigationProvider, startNavigation } from '@/lib/navigation/browser';
import { FAILED_ATTRIBUTE, readPageContext, START_HELP_ID, STARTED_ATTRIBUTE } from './page-context';
import { routeFor, type PageModule } from './routes';

let drewOne = false;

/**
 * A page of its own file. A tab from before an update asks for a file the new
 * version doesn't have. The address is right by then, so loading it again gets
 * the new page. When not even the first page loads, that wouldn't help.
 */
function page(load: () => Promise<{ default: ComponentType }>): ComponentType {
  return lazy(async () => {
    try {
      const loaded = await load();
      drewOne = true;
      return loaded;
    } catch (error) {
      if (!drewOne) throw error;
      window.location.reload();
      return new Promise<never>(() => {});
    }
  });
}

const PAGES: Record<PageModule, ComponentType> = {
  dashboard: page(() => import('./pages/dashboard')),
  team: page(() => import('./pages/team')),
  space: page(() => import('./pages/space')),
  'team-note': page(() => import('./pages/team-note')),
  'team-task': page(() => import('./pages/team-task')),
  results: page(() => import('./pages/results')),
  result: page(() => import('./pages/result')),
  runs: page(() => import('./pages/runs')),
  run: page(() => import('./pages/run')),
  triggers: page(() => import('./pages/triggers')),
  'new-trigger': page(() => import('./pages/new-trigger')),
  trigger: page(() => import('./pages/trigger')),
  pair: page(() => import('./pages/pair')),
  join: page(() => import('./pages/join')),
  gallery: page(() => import('./pages/gallery')),
  playground: page(() => import('./pages/playground')),
  'integrations-test': page(() => import('./pages/integrations-test')),
  'speech-test': page(() => import('./pages/speech-test')),
  'execution-chat': page(() => import('./pages/execution-chat')),
};

const context = readPageContext();

/** A team's space is a document of its own (src/lib/spaces/document.ts), so moving in or out of one loads it. */
startNavigation(url => {
  const route = routeFor(url.pathname, context.team);
  if (!route) return null;
  if ('redirect' in route) return route.redirect;
  return route.space === currentSpaceId() ? url.pathname + url.search + url.hash : null;
});

function Page({ path }: { path: string }) {
  const route = routeFor(path, context.team);
  const page = route && 'page' in route ? route.page : null;
  useEffect(() => { if (!page) window.location.reload(); }, [page]);
  if (!page) return null;
  const Content = PAGES[page];
  // The Home sends the dashboard's loading frame with the page. Keep it until the dashboard draws.
  return <Suspense fallback={page === 'dashboard' ? <HomeLoading /> : null}><Content key={path} /></Suspense>;
}

function Interface() {
  const params = useCallback((path: string) => {
    const route = routeFor(path, context.team);
    return route && 'page' in route ? route.params : {};
  }, []);
  useEffect(() => {
    const page = document.documentElement;
    page.setAttribute(STARTED_ATTRIBUTE, '');
    // It can have shown while a slow connection was still loading this.
    if (!page.hasAttribute(FAILED_ATTRIBUTE)) document.getElementById(START_HELP_ID)?.setAttribute('hidden', '');
    if (context.notice) toast(context.notice, { id: 'interface-notice', duration: Infinity, action: { label: 'Choose', onClick: () => window.location.assign('/interface') } });
  }, []);
  return <NavigationProvider params={params}>
    {path => <AppShell team={context.team} space={context.space} initialHomeContext={context.initialHomeContext}><Page path={path} /></AppShell>}
  </NavigationProvider>;
}

createRoot(document.getElementById('root')!, {
  // React takes everything off the screen here. The page still has its own way back.
  onUncaughtError(error) {
    console.error(error);
    document.getElementById(START_HELP_ID)?.removeAttribute('hidden');
  },
}).render(<Interface />);
