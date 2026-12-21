import { afterAll, beforeAll, expect, it } from 'vitest';
import type { Page } from 'playwright-core';
import { browserFixture } from '@/test/fixtures/browser-fixture';
import { testTimeouts } from '@/test/fixtures/browser-timeouts';

let fixture: Awaited<ReturnType<typeof browserFixture>>;
beforeAll(async () => {
  fixture = await browserFixture(`
    import React from 'react';
    import {createRoot} from 'react-dom/client';
    import {QueryClient,QueryClientProvider} from '@tanstack/react-query';
    import {PrSuggestionRows} from '@/components/executions/pr-suggestion';
    import {usePrSuggestions} from '@/hooks/use-pr-suggestions';
    const params=new URLSearchParams(location.search);
    window.lookups=[];window.links=[];window.fail=false;
    window.events=[{role:'user',source:'user',content:params.get('text')||'Review pr #123'}];
    window.lookup=async input=>{
      window.lookups.push(input);
      return {pr:(input.number===123 || (params.has('multi') && input.number===124)) && (!input.repo||input.repo==='owner/repo') ? {number:input.number,title:'Fix offline sync after reconnect',url:'https://github.com/owner/repo/pull/'+input.number} : null};
    };
    function App(){
      const state=usePrSuggestions({id:params.get('chat')||'chat',executionId:'execution',status:'active',prNumber:params.has('linked')?77:null},true);
      return <main style={{display:'flex',justifyContent:'flex-end',padding:12,paddingTop:400}}><PrSuggestionRows prs={state.prs} onLink={state.link} onDismiss={state.dismiss} pending={state.pending} error={state.error}/></main>;
    }
    createRoot(document.getElementById('root')).render(<QueryClientProvider client={new QueryClient()}><App/></QueryClientProvider>);
  `, [{ name: 'pr-suggestion-context', setup(api) {
    const stubs: Record<string, string> = {
      '@/components/home/home-context': `export const useHomeStorageScope=()=>null;`,
      '@/hooks/use-execution-actions': `export const useOpenablePr=()=>null;`,
      '@/hooks/use-execution': `
        import {useMutation} from '@tanstack/react-query';
        export const useSessionEvents=id=>({data:id?window.events:[]});
        export const useUpdateSession=()=>useMutation({mutationFn:async input=>{
          if(window.fail)throw new Error('offline');
          window.links.push(input);return input;
        }});
      `,
      '@/lib/trpc/client': `export const trpc={sessions:{prSuggestionGet:{queryOptions:input=>({queryKey:['suggestion',input],queryFn:()=>window.lookup(input)})}}};export const trpcClient={};`,
    };
    for (const [path, contents] of Object.entries(stubs)) {
      api.onResolve({ filter: new RegExp('^' + path.replace(/[.*+?^\u0024{}()|[\]\\]/g, '\\$&') + '$') }, () => ({ path, namespace: 'fixture' }));
      api.onLoad({ filter: /.*/, namespace: 'fixture' }, args => args.path === path ? { contents, loader: 'tsx', resolveDir: process.cwd() } : undefined);
    }
  } }], { css: true });
}, 60_000);
afterAll(async () => { await fixture?.close(); });

async function page(width = 1440, query = ''): Promise<Page> {
  const p = await fixture.browser.newPage({ viewport: { width, height: 700 } });
  testTimeouts(p, 10_000);
  await p.goto(`${fixture.url}/?${query}`);
  return p;
}

it.each([1440, 390])('shows a quiet suggestion and requires confirmation at width %s', async width => {
  const p = await page(width);
  try {
    const trigger = p.getByRole('button', { name: 'Link PR #123', exact: true });
    await trigger.waitFor();
    expect(await p.evaluate(() => (window as unknown as { links: unknown[] }).links)).toEqual([]);
    await p.getByText('Fix offline sync after reconnect').waitFor();
    expect(await p.getByRole('link').getAttribute('href')).toBe('https://github.com/owner/repo/pull/123');
    const bounds = await p.getByLabel('PRs mentioned in this chat').boundingBox();
    expect(bounds!.x).toBeGreaterThanOrEqual(0);
    expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(width);
    await p.getByLabel('PRs mentioned in this chat').getByRole('button', { name: 'Link PR #123', exact: true }).click();
    await expect.poll(() => p.evaluate(() => (window as unknown as { links: unknown[] }).links)).toEqual([{ id: 'chat', prNumber: 123 }]);
    await expect.poll(() => trigger.count()).toBe(0);
  } finally { await p.close(); }
});

it('keeps dismissals on reload and across sibling chats, without writing a PR link', async () => {
  const p = await page();
  try {
    await p.getByRole('button', { name: 'Dismiss PR #123', exact: true }).click();
    await p.reload();
    await p.goto(`${fixture.url}/?chat=sibling`);
    await p.waitForFunction(() => document.querySelector('main'));
    expect(await p.getByRole('button', { name: 'Link PR #123', exact: true }).count()).toBe(0);
    expect(await p.evaluate(() => (window as unknown as { links: unknown[] }).links)).toEqual([]);
  } finally { await p.close(); }
});

it('preserves a failed confirmation for retry', async () => {
  const p = await page();
  try {
    await p.evaluate(() => { (window as unknown as { fail: boolean }).fail = true; });
    await p.getByLabel('PRs mentioned in this chat').getByRole('button', { name: 'Link PR #123', exact: true }).click();
    await p.getByRole('alert').waitFor();
    expect(await p.getByLabel('PRs mentioned in this chat').getByRole('button', { name: 'Link PR #123', exact: true }).isEnabled()).toBe(true);
    await p.evaluate(() => { (window as unknown as { fail: boolean }).fail = false; });
    await p.getByLabel('PRs mentioned in this chat').getByRole('button', { name: 'Link PR #123', exact: true }).click();
    await expect.poll(() => p.getByRole('button', { name: 'Link PR #123', exact: true }).count()).toBe(0);
  } finally { await p.close(); }
});

it.each(['linked=1', 'text=%23124', 'text=https://github.com/foreign/repo/pull/123', 'text=plain%20text'])('does not suggest an existing link or an unverified reference: %s', async query => {
  const p = await page(1440, query);
  try {
    await p.waitForFunction(() => document.querySelector('main'));
    // Let the deterministic mocked query settle, then inspect the mounted UI.
    await p.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    expect(await p.getByRole('button').count()).toBe(0);
    if (query === 'linked=1') expect(await p.evaluate(() => (window as unknown as { lookups: unknown[] }).lookups)).toEqual([]);
  } finally { await p.close(); }
});

it('lets the person choose between several verified PRs', async () => {
  const p = await page(1440, 'text=%23123%20%23124&multi=1');
  try {
    await p.getByRole('button', { name: 'Dismiss PR #124', exact: true }).click();
    await p.getByLabel('PRs mentioned in this chat').getByRole('button', { name: 'Link PR #123', exact: true }).click();
    await expect.poll(() => p.evaluate(() => (window as unknown as { links: unknown[] }).links)).toEqual([{ id: 'chat', prNumber: 123 }]);
  } finally { await p.close(); }
});
