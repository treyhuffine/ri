/** The card an agent leaves when it needs the person in its browser: where it opens, and how it ends. */
import { afterAll, beforeAll, expect, it } from 'vitest';
import type { Page } from 'playwright-core';
import { browserFixture } from '@/test/fixtures/browser-fixture';

let fixture: Awaited<ReturnType<typeof browserFixture>>;
beforeAll(async () => {
  fixture = await browserFixture(`
    import React from 'react';import {createRoot} from 'react-dom/client';
    import {QueryClient,QueryClientProvider} from '@tanstack/react-query';
    import {Toaster} from 'sonner';
    import {TipProvider} from './src/components/ui/tip';
    import {usePickedBrowser} from './src/components/browser/show-browser';
    import {useWorkbenchViewRequests} from './src/components/executions/workbench/view-request';
    import {BrowserNotice} from './src/components/browser/browser-notice';
    import {BrowserHandedBack,BrowserRequestCard} from './src/components/chat-ui/approvals/browser-request-card';
    import {BROWSER_HANDED_BACK_EVENT,BROWSER_REQUEST_EVENT} from './src/lib/browser/request-events';
    const params=new URLSearchParams(location.search);
    const workspaceId=params.get('agent'),asked=params.get('asked');
    const request={id:'ask',source:'system',role:'system',content:BROWSER_REQUEST_EVENT,raw:{profile:asked?'ws-'+asked:'agent',workspaceId:asked,reason:'Sign in to Northwind',site:'northwind.example'}};
    window.asked=[];window.opened=[];window.lent=[];
    const client=new QueryClient({defaultOptions:{queries:{retry:false,staleTime:Infinity}}});
    client.setQueryData(['session','chat'],{id:'chat',workspaceId});
    let events=[request];
    client.setQueryData(['session','chat','events'],events);
    window.add=(event)=>{events=[...events,{role:'system',...event}];client.setQueryData(['session','chat','events'],events)};
    window.handBack=(requestId,how)=>window.add({id:'back-'+how,source:'system',content:BROWSER_HANDED_BACK_EVENT,raw:{requestId,how}});
    function Tools({place}){useWorkbenchViewRequests(place,React.useCallback(ask=>{window.opened.push(place+' '+ask.view)},[place]));const [picked]=usePickedBrowser(workspaceId);return picked?<p>Beside: {picked}</p>:null}
    function Chat(){
      return <main style={{maxWidth:620,padding:16}}><BrowserRequestCard event={request} sessionId="chat"/>
        <BrowserHandedBack raw={{requestId:null,how:'done'}}/><BrowserHandedBack raw={{requestId:'ask',how:'done'}}/></main>;
    }
    const asking={page:'ready',dialog:null,control:{state:'asked',name:'Planning',reason:'Sign in to Northwind',requestId:'ask',waiting:true}};
    createRoot(document.getElementById('root')).render(<QueryClientProvider client={client}><TipProvider>
      {params.get('tools')&&<Tools place={params.get('tools')}/>}<Chat/>{params.get('notice')&&<div className="ri-browser-notice-space px-3"><BrowserNotice state={asking} lost={false} nudge={0} run={()=>{}}/></div>}<Toaster/></TipProvider></QueryClientProvider>);
  `, [{ name: 'home', setup(build) {
    // The page itself has its own test, against a real browser. Here it says which browser it shows.
    build.onResolve({ filter: /^@\/(components\/browser\/browser-view|lib\/trpc\/client)$/ }, args => ({ path: args.path, namespace: 'home' }));
    build.onLoad({ filter: /.*/, namespace: 'home' }, args => ({ loader: 'tsx', resolveDir: process.cwd(), contents: args.path.endsWith('browser-view')
      ? 'export const BrowserView=({profile})=><p>Showing {profile}</p>;'
      : `const any=new Proxy(()=>any,{get:()=>any});
         export const trpcClient=any,terminalTRPCClient=any,browserTRPCClient=any;
         export const trpc=new Proxy({browserView:{lendable:{queryOptions:(input,options)=>({queryKey:['lendable',input.eventId],queryFn:async()=>({site:new URLSearchParams(location.search).get('mine')==='1'?'northwind.example':new URLSearchParams(location.search).get('mine')}),...options})},
           lend:{mutationOptions:options=>({mutationFn:async input=>{window.lent.push(input);if(window.fail)throw new Error(window.fail);window.handBack('ask','lent');return{}},...options})},openRequest:{mutationOptions:()=>({mutationFn:async input=>{window.asked.push(input);if(window.fail)throw new Error(window.fail);return{}}})}}},{get:(target,key)=>target[key]??any});` }));
  } }], { css: true });
}, 60_000);
afterAll(async () => { await fixture?.close(); });

async function open(query: string, width = 900): Promise<Page> {
  const page = await fixture.browser.newPage({ viewport: { width, height: 800 } });
  page.setDefaultTimeout(10_000);
  await page.goto(`${fixture.url}/?${query}`);
  await page.getByText('Sign in to Northwind', { exact: true }).waitFor();
  return page;
}
const seen = (page: Page) => page.evaluate(() => { const { asked, opened } = window as unknown as { asked: unknown[]; opened: string[] }; return { asked, opened }; });
const button = (page: Page) => page.getByRole('button', { name: 'Open browser' });

it.each([
  ['the chat\'s tools', 'agent=a1&asked=a1&tools=chat', 'chat browser', 'ws-a1'],
  ['its agent\'s page', 'agent=a1&asked=a1&tools=agent:a1', 'agent:a1 browser', 'ws-a1'],
  ['Home, from the main chat', 'tools=home', 'home browser', 'agent'],
  // Those tools show that one, whichever they were on.
  ['another browser than the chat\'s own', 'agent=a1&tools=chat', 'chat browser', 'agent'],
])('opens the page in %s', async (_where, query, opened, profile) => {
  const page = await open(query);
  try {
    await button(page).click();
    await page.waitForFunction(() => (window as unknown as { opened: string[] }).opened.length);
    expect(await seen(page)).toEqual({ asked: [{ eventId: 'ask' }], opened: [opened] });
    await page.getByText(`Beside: ${profile}`).waitFor();
    expect(await page.getByRole('dialog').count()).toBe(0);
  } finally { await page.close(); }
}, 60_000);

it('opens over the chat where it has no tools beside it', async () => {
  for (const [query, width, profile] of [['agent=a1&asked=a1', 375, 'ws-a1'], ['agent=a1', 900, 'agent'], ['agent=a1&asked=a1&tools=agent:a2', 900, 'ws-a1']] as const) {
    const page = await open(query, width);
    try {
      await button(page).click();
      const over = page.getByRole('dialog', { name: 'Browser' });
      await over.getByText(`Showing ${profile}`).waitFor();
      expect((await seen(page)).opened).toEqual([]);
      const box = (await over.boundingBox())!;
      expect(box.width).toBeLessThanOrEqual(width);
      await page.keyboard.press('Escape');
      await over.waitFor({ state: 'hidden' });
    } finally { await page.close(); }
  }
}, 60_000);

it('says how it ended, and still opens the page without asking again', async () => {
  const page = await open('agent=a1&asked=a1&tools=chat');
  try {
    await page.getByText('On northwind.example. Hand it back when you\'re done.').waitFor();
    // Someone else's hand back changes nothing here, and is its own line only when no card asked.
    expect(await page.getByText('You handed the browser back').count()).toBe(1);
    await page.evaluate(() => (window as unknown as { handBack: (id: string, how: string) => void }).handBack('another', 'done'));
    expect(await page.getByText('You handed it back').count()).toBe(0);

    await page.evaluate(() => (window as unknown as { add: (event: object) => void }).add({ id: 'words', source: 'user', role: 'user', content: 'Skip that one' }));
    await page.getByText('No longer waiting').waitFor();
    await page.evaluate(() => (window as unknown as { handBack: (id: string, how: string) => void }).handBack('ask', 'done'));
    await page.getByText('You handed it back').waitFor();

    await button(page).click();
    await page.waitForFunction(() => (window as unknown as { opened: string[] }).opened.length);
    expect(await seen(page)).toEqual({ asked: [], opened: ['chat browser'] });
  } finally { await page.close(); }
}, 60_000);

it('steps aside when the agent asks again in the same browser', async () => {
  const page = await open('agent=a1&asked=a1');
  const again = (profile: string) => page.evaluate(profile => {
    const { add } = window as unknown as { add: (event: object) => void };
    add({ id: `again-${profile}`, source: 'system', content: 'browser_request', raw: { profile, workspaceId: null, reason: 'Enter the code', site: null } });
  }, profile);
  try {
    await again('agent');
    expect(await page.getByText('No longer waiting').count()).toBe(0);
    await again('ws-a1');
    await page.getByText('No longer waiting').waitFor();
  } finally { await page.close(); }
}, 60_000);

it('says why the page could not open, and opens nothing', async () => {
  const page = await open('agent=a1&asked=a1&tools=chat');
  try {
    await page.evaluate(() => { (window as unknown as { fail: string }).fail = 'The browser is off in Settings.'; });
    await button(page).click();
    await page.getByText('The browser is off in Settings.').waitFor();
    expect((await seen(page)).opened).toEqual([]);
    expect(await button(page).isEnabled()).toBe(true);
  } finally { await page.close(); }
}, 60_000);

it('offers the sign-in they already have, and is done with one press', async () => {
  const page = await open('agent=a1&asked=a1&tools=chat&mine=1');
  const lent = () => page.evaluate(() => (window as unknown as { lent: unknown[] }).lent);
  const mine = page.getByRole('button', { name: 'Use my northwind.example sign-in' });
  try {
    await page.evaluate(() => { (window as unknown as { fail?: string }).fail = 'You aren\'t signed in there any more.'; });
    await mine.click();
    await page.getByText('You aren\'t signed in there any more.').waitFor();
    expect(await mine.isEnabled()).toBe(true);
    await page.evaluate(() => { delete (window as unknown as { fail?: string }).fail; });
    await mine.click();
    await page.getByText('You let it use your sign-in').waitFor();
    expect(await mine.count()).toBe(0);
    expect(await lent()).toEqual([{ eventId: 'ask', site: 'northwind.example' }, { eventId: 'ask', site: 'northwind.example' }]);
    expect((await seen(page)).opened).toEqual([]);
  } finally { await page.close(); }
}, 60_000);

it('keeps to its one button where they aren\'t signed in themselves', async () => {
  const page = await open('agent=a1&asked=a1&tools=chat');
  try {
    await page.waitForTimeout(200);
    expect(await page.getByRole('button').allTextContents()).toEqual(['Open browser']);
  } finally { await page.close(); }
}, 60_000);

it('keeps its words and both buttons whole on a phone, in the chat and over the page', async () => {
  for (const [width, mine] of [[375, '1'], [320, '1'], [375, 'a-long-company-name.example'], [320, 'sign-in.a-company-with-an-even-longer-name.example'], [900, '1']] as const) {
    const page = await open(`agent=a1&asked=a1&notice=1&mine=${mine}`, width);
    try {
      expect(await page.getByRole('button', { name: /^Use my / }).count()).toBe(2);
      const [reason, needs, whole, wide] = await page.evaluate(() => {
        const width = (selector: string, words: string) => [...document.querySelectorAll(selector)].find(element => element.textContent!.includes(words))!.getBoundingClientRect().width;
        const labels = [...document.querySelectorAll('button span')].filter(span => span.textContent!.startsWith('Use my'));
        return [width('p', 'Sign in to Northwind'), width('.ri-browser-notice > .line-clamp-2', 'Planning needs you'), labels.every(label => {
          const [button, box] = [label.closest('button')!, label.closest('.ri-browser-notice, main > div')!].map(element => element.getBoundingClientRect());
          return label.scrollWidth <= label.clientWidth && button.left >= box.left && button.right <= box.right;
        }), document.documentElement.scrollWidth];
      });
      expect(Math.min(reason, needs)).toBeGreaterThan(200);
      expect(whole).toBe(true);
      expect(wide).toBeLessThanOrEqual(width);
    } finally { await page.close(); }
  }
}, 60_000);
