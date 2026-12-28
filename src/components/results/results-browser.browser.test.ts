/**
 * Saved handoffs open in place: in a chat's side panel or the Results
 * window, never by leaving the page. Each stays a real link, so ⌘-click and
 * pages without the window still work.
 */
import { afterAll, beforeAll, expect, it } from 'vitest';
import type { Page } from 'playwright-core';
import { browserFixture } from '@/test/fixtures/browser-fixture';
import { testTimeouts } from '@/test/fixtures/browser-timeouts';

let fixture: Awaited<ReturnType<typeof browserFixture>>;
beforeAll(async () => {
  fixture = await browserFixture(`
    import React, { useState } from 'react';
    import { createRoot } from 'react-dom/client';
    import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
    import { TipProvider } from './src/components/ui/tip';
    import { ResultLink, ResultOpenerProvider } from './src/components/results/result-link';
    import { ResultsBrowser } from './src/components/results/results-browser';
    import { ResultsModal } from './src/components/results/results-modal';
    const params = new URLSearchParams(location.search);
    window.__opened = [];
    // The address a click would really go to, so nothing in here navigates.
    document.addEventListener('click', (e) => { const a = e.target.closest?.('a'); if (a && !e.defaultPrevented) { e.preventDefault(); window.__opened.push(a.getAttribute('href')); } });
    function Panel() {
      const [id, setId] = useState(null);
      return <div style={{ height: 400 }}><ResultsBrowser executionId="exec" resultId={id} onSelect={setId} /></div>;
    }
    createRoot(document.getElementById('root')).render(
      <QueryClientProvider client={new QueryClient()}><TipProvider><main className="bg-background p-4 text-foreground">
        <ResultLink resultId="one">A handoff</ResultLink>
        <ResultLink taskId="task-1">A task’s results</ResultLink>
        {params.has('panel') && <ResultOpenerProvider value={(t) => window.__opened.push(['panel', t.resultId])}><ResultLink resultId="two">From the chat</ResultLink></ResultOpenerProvider>}
        {params.has('panel') && <Panel />}
        {!params.has('bare') && <ResultsModal />}
      </main></TipProvider></QueryClientProvider>,
    );
  `, [{
    name: 'results-stubs',
    setup(build) {
      const stubs: Record<string, string> = {
        '@/components/home/home-link': `export const HomeLink = (props) => <a {...props} />;`,
        '@/contexts/dashboard-context': `export const useDashboard = () => ({ activeView: { kind: 'home' } });`,
        '@/hooks/use-results': `
          const at = (m) => new Date(Date.now() - m * 60_000).toISOString();
          const row = (id, title, extra) => ({ id, title, body: title, createdAt: at(5), attachments: [], supersedesId: null, ...extra });
          const rows = [row('one', 'Offline sync keeps every sighting', { supersedesId: 'old' }), row('two', 'Photos upload again', { attachments: [{}, {}] })];
          export const useInfiniteResults = (input) => { window.__input = input; return { data: { pages: [input.includeSuperseded ? [...rows, row('old', 'Sync in order')] : rows] }, isPending: false, error: null }; };
        `,
        '@/components/chat-ui/handoffs/result-renderer': `
          import { ResultLink } from '@/components/results/result-link';
          export const ResultRenderer = ({ resultId }) => <article><h2>Handoff {resultId}</h2><ResultLink resultId="newer">A newer one</ResultLink></article>;
        `,
      };
      for (const [spec, contents] of Object.entries(stubs)) {
        build.onResolve({ filter: new RegExp('^' + spec.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '$') }, () => ({ path: spec, namespace: 'fixture' }));
        build.onLoad({ filter: /.*/, namespace: 'fixture' }, (args) => (args.path === spec ? { contents, loader: 'tsx', resolveDir: process.cwd() } : undefined));
      }
    },
  }], { css: true });
}, 120_000);
afterAll(async () => { await fixture?.close(); });

async function open(query: string): Promise<Page> {
  const page = testTimeouts(await fixture.browser.newPage({ viewport: { width: 1000, height: 700 } }), 8_000);
  await page.goto(`${fixture.url}/?${query}`);
  await page.getByRole('link', { name: 'A handoff', exact: true }).waitFor();
  return page;
}
const opened = (page: Page) => page.evaluate(() => (window as unknown as { __opened: unknown[] }).__opened);

it('reads a handoff and comes back to the same place in the list', async () => {
  const page = await open('panel');
  try {
    await page.locator('[data-result="two"]').click();
    await page.getByRole('heading', { name: 'Handoff two' }).waitFor();
    expect(await page.locator('[data-result="two"]').isVisible()).toBe(false);
    await page.getByRole('link', { name: 'A newer one' }).click();
    await page.getByRole('heading', { name: 'Handoff newer' }).waitFor();
    await page.getByRole('button', { name: 'All results' }).click();
    await page.locator('[data-result="two"]').click();
    const back = page.getByRole('button', { name: 'All results' });
    expect(await back.evaluate((el) => el === document.activeElement)).toBe(true);
    await page.keyboard.press('Enter');
    expect(await page.evaluate(() => document.activeElement?.getAttribute('data-result'))).toBe('two');
    expect(await opened(page)).toEqual([]);
  } finally { await page.close(); }
});

it('lists titles with when they came, and marks the versions a newer one replaced', async () => {
  const page = await open('panel');
  try {
    expect((await page.locator('[data-result="two"]').innerText()).replace(/\s+/g, ' ')).toBe('Photos upload again 5m ago · 2 files');
    expect(await page.getByText('Replaced by a newer one').count()).toBe(0);
    await page.getByRole('button', { name: 'Earlier versions' }).click();
    expect(await page.locator('[data-result="old"]').innerText()).toContain('Replaced by a newer one');
  } finally { await page.close(); }
});

it('opens where the surface says, else the window, else its own address', async () => {
  let page = await open('panel');
  try {
    await page.getByRole('link', { name: 'From the chat' }).click();
    expect(await opened(page)).toEqual([['panel', 'two']]);
    // ⌘-click is a new tab, wherever it is.
    await page.getByRole('link', { name: 'From the chat' }).click({ modifiers: ['Meta'] });
    expect(await opened(page)).toEqual([['panel', 'two'], '/results/two']);
    await page.getByRole('link', { name: 'A handoff', exact: true }).click();
    await page.getByRole('dialog').getByRole('heading', { name: 'Handoff one' }).waitFor();
    await page.keyboard.press('Escape');
    await expect.poll(() => page.getByRole('dialog').count()).toBe(0);
    await page.getByRole('link', { name: 'A task’s results' }).click();
    await page.getByRole('dialog').getByRole('heading', { name: 'Results for this task' }).waitFor();
    expect(await page.evaluate(() => (window as unknown as { __input: { taskId: string } }).__input.taskId)).toBe('task-1');
  } finally { await page.close(); }
  page = await open('bare');
  try {
    await page.getByRole('link', { name: 'A handoff', exact: true }).click();
    expect(await opened(page)).toEqual(['/results/one']);
  } finally { await page.close(); }
});
