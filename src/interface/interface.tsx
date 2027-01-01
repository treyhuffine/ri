/** The interface itself: the app's shell around the page its address shows. */
import { Suspense, useCallback, useEffect, type ComponentType } from 'react';
import { toast } from 'sonner';
import { AppShell } from '@/components/app/app-shell';
import { HomeLoading } from '@/components/home/home-loading';
import { NavigationProvider } from '@/lib/navigation';
import { FAILED_ATTRIBUTE, START_HELP_ID, STARTED_ATTRIBUTE, type PageContext } from './page-context';
import { routeFor, type PageModule } from './routes';

/** Each page's own file. */
export const PAGES: Record<PageModule, () => Promise<{ default: ComponentType }>> = {
  dashboard: () => import('./pages/dashboard'),
  team: () => import('./pages/team'),
  space: () => import('./pages/space'),
  'team-note': () => import('./pages/team-note'),
  'team-task': () => import('./pages/team-task'),
  results: () => import('./pages/results'),
  result: () => import('./pages/result'),
  runs: () => import('./pages/runs'),
  run: () => import('./pages/run'),
  triggers: () => import('./pages/triggers'),
  'new-trigger': () => import('./pages/new-trigger'),
  trigger: () => import('./pages/trigger'),
  pair: () => import('./pages/pair'),
  join: () => import('./pages/join'),
  connect: () => import('./pages/connect'),
  authorize: () => import('./pages/authorize'),
  gallery: () => import('./pages/gallery'),
  playground: () => import('./pages/playground'),
  'integrations-test': () => import('./pages/integrations-test'),
  'speech-test': () => import('./pages/speech-test'),
  'execution-chat': () => import('./pages/execution-chat'),
};

interface InterfaceProps {
  context: PageContext;
  /** What to draw for each page. */
  pages: Partial<Record<PageModule, ComponentType>>;
  /** The address to draw where there's no address bar, for an outline. */
  at?: string;
}

function Page({ path, context, pages }: InterfaceProps & { path: string }) {
  const route = routeFor(path, context.team);
  const page = route && 'page' in route ? route.page : null;
  useEffect(() => { if (!page) window.location.reload(); }, [page]);
  const Content = page && pages[page];
  if (!Content) return null;
  return <Suspense fallback={page === 'dashboard' ? <HomeLoading /> : null}><Content key={path} /></Suspense>;
}

export function Interface(props: InterfaceProps) {
  const { context, at } = props;
  const params = useCallback((path: string) => {
    const route = routeFor(path, context.team);
    return route && 'page' in route ? route.params : {};
  }, [context.team]);
  useEffect(() => {
    const page = document.documentElement;
    page.setAttribute(STARTED_ATTRIBUTE, '');
    // It can have shown while a slow connection was still loading this.
    if (!page.hasAttribute(FAILED_ATTRIBUTE)) document.getElementById(START_HELP_ID)?.setAttribute('hidden', '');
    if (context.notice) toast(context.notice, { id: 'interface-notice', duration: 10_000, action: { label: 'Choose', onClick: () => window.location.assign('/interface') } });
  }, [context.notice]);
  return <NavigationProvider params={params} at={at}>
    {path => <AppShell team={context.team} space={context.space} initialHomeContext={context.initialHomeContext}><Page {...props} path={path} /></AppShell>}
  </NavigationProvider>;
}
