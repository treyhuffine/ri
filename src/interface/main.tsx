/** Starts the Vite interface in a browser (docs/vite-interface.md). */
import '@/app/globals.css';
import { lazy, type ComponentType } from 'react';
import { createRoot } from 'react-dom/client';
import { startNavigation } from '@/lib/navigation';
import { currentSpaceId } from '@/lib/spaces/document';
import { Interface, PAGES } from './interface';
import { readPageContext, START_HELP_ID } from './page-context';
import { LOADED_PAGES, PAGE_MODULES, routeFor, type PageModule } from './routes';

const context = readPageContext();
let drewOne = false;

/**
 * A page of its own file. A tab from before an update asks for a file the new
 * version doesn't have. The address is right by then, so loading it again gets
 * the new page. When not even the first page loads, that wouldn't help.
 */
async function load(page: PageModule) {
  try {
    const file = await PAGES[page]();
    drewOne = true;
    return file;
  } catch (error) {
    if (!drewOne) throw error;
    window.location.reload();
    return new Promise<never>(() => {});
  }
}
const pages: Partial<Record<PageModule, ComponentType>> = {};
for (const page of PAGE_MODULES) pages[page] = lazy(() => load(page));

/**
 * A team's space is a document of its own (src/lib/spaces/document.ts), so moving in or out of one
 * loads it. So does a page the Home fills in.
 */
startNavigation(url => {
  const route = routeFor(url.pathname, context.team);
  if (!route) return null;
  if ('redirect' in route) return route.redirect;
  if (LOADED_PAGES.has(route.page)) return null;
  return route.space === currentSpaceId() ? url.pathname + url.search + url.hash : null;
});

const start = () => createRoot(document.getElementById('root')!, {
  // React takes everything off the screen here. The page still has its own way back.
  onUncaughtError(error) {
    console.error(error);
    document.getElementById(START_HELP_ID)?.removeAttribute('hidden');
  },
}).render(<Interface context={context} pages={pages} />);

// The Home sent the first page's outline, which stays until the page can take its place.
// So its file comes first, and it's never the lazy one, which would show as loading again.
const first = routeFor(window.location.pathname, context.team);
if (first && 'page' in first) void load(first.page).then(file => { pages[first.page] = file.default; }, () => {}).then(start);
else start();
