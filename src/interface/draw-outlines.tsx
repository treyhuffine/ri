/** Draws the outlines. Only the build runs this, on the computer it builds on (`scripts/build-interface.mjs`). */
import { prerender } from 'react-dom/static';
import type { HomeContext } from '@/lib/home/context';
import { teamCapabilities } from '@/lib/team/capabilities';
import { Interface, PAGES } from './interface';
import { OUTLINES } from './outlines';
import { routeFor } from './routes';

export { INTERFACE_CONTRACT as contract } from './contract';

/** Someone signed in to their own Home, as `resolveHomeContext` describes them. */
const SOMEONE: HomeContext = {
  home: { id: 'home', kind: 'personal', name: '' },
  viewer: { id: 'local', name: '', role: 'personal' },
  executionChoices: [],
  capabilities: { ...teamCapabilities({ role: 'owner', status: 'active' }), administerMembers: false, privatePlanning: true, personalServices: true },
};

async function draw(name: string, address: string): Promise<string> {
  const route = routeFor(new URL(address, 'http://ri').pathname, false);
  if (!route || !('page' in route)) throw new Error(`${address} has no page.`);
  const file = await PAGES[route.page]();
  const context = { team: false, space: null, initialHomeContext: name === 'loading' ? undefined : SOMEONE };
  const problems: unknown[] = [];
  const { prelude } = await prerender(<Interface context={context} at={address} pages={{ [route.page]: file.default }} />, {
    // One piece, with no script in it to put late parts in place.
    progressiveChunkSize: Infinity,
    onError: problem => { problems.push(problem); },
  });
  const html = await new Response(prelude).text();
  if (problems.length) throw problems[0];
  return html;
}

/** Each outline's HTML, and what went wrong with the ones that couldn't be drawn. Their pages start empty. */
export async function drawOutlines(): Promise<{ drawn: Record<string, string>; failed: string[] }> {
  const drawn: Record<string, string> = {};
  const failed: string[] = [];
  for (const [name, address] of Object.entries(OUTLINES)) {
    try { drawn[name] = await draw(name, address); }
    catch (error) { failed.push(`${name}: ${error instanceof Error ? error.message : String(error)}`); }
  }
  return { drawn, failed };
}
