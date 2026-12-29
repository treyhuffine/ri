/**
 * Recent at the size of a home in daily use (docs/rail.md): the real list and
 * the real paging, archiving and cache code, over a sessions API stubbed to
 * hold 1,700 chats and hand them out 200 at a time like the server.
 *
 * Checks that Show goes back to the very first chat, that nothing older loads
 * until it's asked for, that an agent's pill reads that agent's own history,
 * that a page that fails can be tried again, and that a chat still open down
 * there archives in one click and stays put.
 */
import type { Page } from 'playwright-core';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { browserFixture } from '@/test/fixtures/browser-fixture';
import { BROWSER_SETUP_MS, PAGE_LOAD_MS, testTimeouts } from '@/test/fixtures/browser-timeouts';

vi.setConfig({ testTimeout: PAGE_LOAD_MS + 120_000 });

interface FixtureWindow extends Window {
  asked: { agents: string; before: string | null }[];
  archived: string[];
  failing: boolean;
}

let fixture: Awaited<ReturnType<typeof browserFixture>>;

beforeAll(async () => {
  fixture = await browserFixture(`
    import React from 'react';
    import {createRoot} from 'react-dom/client';
    import {QueryClient,QueryClientProvider} from '@tanstack/react-query';
    import {trpc} from '@/lib/trpc/client';
    import {TooltipProvider} from '@/components/ui/tooltip';
    import {ConfirmProvider} from '@/components/ui/confirm-dialog';
    import {WorkContext} from '@/contexts/work-context';
    import {SessionHoverProvider} from '@/components/workspaces/session-hover-context';
    import {HistoryView} from '@/components/workspaces/history-view';
    window.asked=[];window.archived=[];window.failing=false;
    const client=new QueryClient({defaultOptions:{queries:{retry:false},mutations:{retry:false}}});
    client.setQueryDefaults(trpc.userState.list.queryKey({}),{staleTime:Infinity});
    client.setQueryData(trpc.userState.list.queryKey({}),{coordinatorName:'Rye',executionInactiveAfterDays:new URLSearchParams(location.search).has('never')?0:7});
    const noop=()=>{};
    const none=new Set();
    createRoot(document.getElementById('root')).render(<QueryClientProvider client={client}><TooltipProvider><ConfirmProvider>
      <WorkContext navigation={{openAgent:noop,openExecution:noop,goHome:noop,openTask:noop,openNote:noop}}
        activity={{activeSessionId:null,activeExecutionId:null,streamingSessionIds:none,pendingInputSessionIds:none,backgroundSessionIds:none,setActiveExecutionId:noop,setSessionStreaming:noop}}>
        <SessionHoverProvider disabled><aside className="bg-background pb-4" style={{width:280,height:'100vh',overflowY:'auto'}}><HistoryView/></aside></SessionHoverProvider>
      </WorkContext></ConfirmProvider></TooltipProvider></QueryClientProvider>);
  `, [{
    name: 'long-history',
    setup(api) {
      api.onResolve({ filter: /^@\/contexts\/dashboard-context$/ }, () => ({ path: 'dashboard', namespace: 'fixture' }));
      api.onResolve({ filter: /^@\/lib\/api\/sessions$/ }, () => ({ path: 'sessions', namespace: 'fixture' }));
      api.onResolve({ filter: /^next\/navigation$/ }, () => ({ path: 'navigation', namespace: 'fixture' }));
      api.onLoad({ filter: /.*/, namespace: 'fixture' }, ({ path }) => ({ loader: 'tsx', resolveDir: process.cwd(), contents: path === 'dashboard' ? `
        import {useWorkActivity,useWorkNavigation} from '@/contexts/work-context';
        export function useDashboard(){return {...useWorkActivity(),...useWorkNavigation(),activeView:{kind:'home'},setActiveView(){}};}
        export const useOptionalDashboard=useDashboard;
      ` : path === 'sessions' ? `
        const now=Date.now();
        // 15 a day, newest first. Every tenth one is still open, and Research's six are all past the first page.
        const all=Array.from({length:1700},(_,i)=>{
          const at=new Date(now-(i/15)*86400000-60000).toISOString();
          const agent=i>0&&i<=1500&&i%250===0?{id:'research',name:'Research'}:i%2?{id:'site',name:'Website'}:{id:'fin',name:'Finances'};
          return {id:'chat-'+i,label:'Chat number '+i,status:i%10===0?'active':'archived',executionId:'chat-'+i,execution:{label:'Chat number '+i,pinnedAt:null},
            workspaceId:agent.id,workspaceName:agent.name,workspaceAttachments:[],workspaceEmoji:null,workspaceIsGit:false,location:null,startedBy:null,
            startedAt:at,lastActivityAt:at,lastViewedAt:at,lastOutcomeEventAt:null,unreadMarkerAt:null,turnStatus:null};
        });
        const wait=(ms)=>new Promise(resolve=>setTimeout(resolve,ms));
        export const sessionsApi={
          async history({workspaceIds=[],before=null}={}){
            window.asked.push({agents:workspaceIds.join(','),before});
            await wait(20);
            if((before||workspaceIds.length)&&window.failing)throw new Error('offline');
            const rows=all.filter(s=>!workspaceIds.length||workspaceIds.includes(s.workspaceId));
            const from=before?rows.findIndex(s=>s.id===before)+1:0;
            const page=rows.slice(from,from+200);
            return {sessions:page.map(s=>({...s})),nextCursor:rows.length>from+200?page.at(-1).id:null};
          },
          async rail(){return {sessions:all.filter(s=>s.status==='active').map(s=>({...s})),mainChats:[],homeChat:null,pendingSessionIds:[],runningSessionIds:[],backgroundSessionIds:[],backgroundChats:[],resultReviewAttention:[]}},
          async needsReview(){return []},
          async archive(id){await wait(20);window.archived.push(id);all.find(s=>s.id===id).status='archived';return {startedChats:null}},
        };
      ` : 'export const usePathname=()=>"/";export const useSearchParams=()=>new URLSearchParams(location.search);export const useRouter=()=>({push(){},replace(){},prefetch(){}});' }));
    },
  }], { css: true });
}, BROWSER_SETUP_MS);

afterAll(async () => { await fixture?.close(); });

async function open(query = '') {
  const page = testTimeouts(await fixture.browser.newPage({ viewport: { width: 1000, height: 800 } }), 10_000);
  await page.goto(`${fixture.url}/${query}`);
  await chat(page, 0).waitFor();
  return page;
}
const chat = (page: Page, n: number) => page.locator('aside div[role="button"]').filter({ has: page.getByText(`Chat number ${n}`, { exact: true }) });
const pill = (page: Page, agent: string) => page.locator('aside button[data-slot="button"]', { hasText: agent });
const rows = (page: Page) => page.locator('aside div[role="button"]').count();
const asked = (page: Page) => page.evaluate(() => (window as unknown as FixtureWindow).asked);
const toEnd = (page: Page) => page.locator('aside').evaluate((list) => { list.scrollTop = list.scrollHeight; });
/** Scrolls down like a person, from where the list is, until `n` is drawn. */
async function scrollTo(page: Page, n: number) {
  const found = await page.locator('aside').evaluate(async (list, title) => {
    const drawn = () => [...list.querySelectorAll('div[role="button"] .truncate')].some((el) => el.textContent === title);
    const frame = () => new Promise(requestAnimationFrame);
    for (const until = Date.now() + 60_000; Date.now() < until;) {
      if (drawn()) return true;
      list.scrollTop += 600;
      // Long enough for what came on screen to be drawn, however busy the machine is.
      await frame(); await frame(); await frame();
    }
    return false;
  }, `Chat number ${n}`);
  expect(found, `chat ${n} was reached`).toBe(true);
}

it('goes all the way back to the first chat once Show is open, and loads nothing older before', async () => {
  const page = await open();
  // A week of chats, and only what's loaded so far counted, with a plus.
  await page.getByText('95+ inactive hidden').waitFor();
  await toEnd(page);
  await page.waitForTimeout(300);
  expect(await asked(page)).toEqual([{ agents: '', before: null }]);

  await page.getByRole('button', { name: /inactive hidden/ }).click();
  await scrollTo(page, 1699);
  expect(await page.getByRole('status', { name: 'Loading older chats' }).count()).toBe(0);
  await page.getByText('1595 inactive shown').waitFor();
  // Each page once, in order.
  expect((await asked(page)).map((a) => a.before)).toEqual([null, ...[199, 399, 599, 799, 999, 1199, 1399, 1599].map((n) => `chat-${n}`)]);

  // Only what's near the screen is drawn, and scrolling back up passes every chat.
  expect(await rows(page)).toBeLessThan(150);
  const seen = await page.evaluate(async () => {
    const list = document.querySelector('aside')!;
    const titles = new Set<string>();
    const frame = () => new Promise(requestAnimationFrame);
    for (;;) {
      for (const row of list.querySelectorAll('div[role="button"] .truncate')) if (row.textContent!.startsWith('Chat number')) titles.add(row.textContent!);
      if (list.scrollTop === 0) return titles.size;
      list.scrollTop -= 600;
      await frame(); await frame();
    }
  });
  expect(seen).toBe(1700);
  await page.close();
});

it('keeps Hide in reach from anywhere in the history', async () => {
  const page = await open();
  await page.getByRole('button', { name: /inactive hidden/ }).click();
  await scrollTo(page, 500);
  await page.locator('aside').evaluate((list) => { list.scrollTop = list.scrollHeight / 2; });
  const hide = page.getByRole('button', { name: /inactive shown/ });
  const box = (await hide.boundingBox())!;
  expect(box.y).toBeGreaterThan(700);
  expect(box.y + box.height).toBeLessThanOrEqual(800);
  await hide.click();
  await page.getByText(/inactive hidden/).waitFor();
  // Back at the last of the week's chats, right above the fold.
  await chat(page, 104).waitFor();
  await page.close();
});

it("reads a picked agent's own history, however far back it starts", async () => {
  const page = await open();
  await pill(page, 'Finances').click();
  await page.getByRole('button', { name: /inactive hidden/ }).click();
  await expect.poll(async () => (await asked(page)).some((a) => a.agents === 'fin')).toBe(true);
  // Well past one page of its own, without a page of anyone else's.
  await scrollTo(page, 698);
  expect(await chat(page, 697).count()).toBe(0);
  expect((await asked(page)).filter((a) => a.agents === '')).toHaveLength(1);
  // An agent gets its pill once one of its chats is loaded.
  await page.getByRole('button', { name: 'Clear' }).click();
  expect(await pill(page, 'Research').count()).toBe(0);
  await scrollTo(page, 250);
  await pill(page, 'Research').click();
  await expect.poll(() => rows(page)).toBe(6);
  await page.close();
});

it('says when older chats could not load, and tries again on a click', async () => {
  const page = await open();
  await page.getByRole('button', { name: /inactive hidden/ }).click();
  await page.evaluate(() => { (window as unknown as FixtureWindow).failing = true; });
  await toEnd(page);
  await page.getByText("Couldn't load older chats.").waitFor();
  const before = (await asked(page)).length;
  await page.waitForTimeout(300);
  expect(await asked(page)).toHaveLength(before);
  expect(await chat(page, 199).count()).toBe(1);
  await page.evaluate(() => { (window as unknown as FixtureWindow).failing = false; });
  await page.getByRole('button', { name: 'Try again' }).click();
  await scrollTo(page, 300);
  await page.close();
});

it("says when a picked agent's chats could not load, rather than passing off the few it has as all of them", async () => {
  const page = await open();
  await page.getByRole('button', { name: /inactive hidden/ }).click();
  await scrollTo(page, 250);
  await page.evaluate(() => { (window as unknown as FixtureWindow).failing = true; });
  await pill(page, 'Research').click();
  await page.getByText("Couldn't load these chats.").waitFor();
  await page.getByText('1+ inactive shown').waitFor();
  await page.evaluate(() => { (window as unknown as FixtureWindow).failing = false; });
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect.poll(() => rows(page)).toBe(6);
  await page.getByText('6 inactive shown').waitFor();
  expect(await page.getByText(/Couldn't load/).count()).toBe(0);
  await page.close();
});

it('keeps going with no fold when chats never go inactive', async () => {
  const page = await open('?never');
  expect(await page.getByText(/inactive/).count()).toBe(0);
  await scrollTo(page, 450);
  await page.close();
});

it('archives an old open chat in one click, and the row stays where it was', async () => {
  const page = await open();
  await page.getByRole('button', { name: /inactive hidden/ }).click();
  await scrollTo(page, 450);
  const row = chat(page, 450);
  await row.scrollIntoViewIfNeeded();
  // Archived ones offer nothing to archive.
  await chat(page, 451).hover();
  expect(await chat(page, 451).getByRole('button', { name: 'Archive' }).count()).toBe(0);
  await row.hover();
  await row.getByRole('button', { name: 'Archive' }).click();
  await expect.poll(() => page.evaluate(() => (window as unknown as FixtureWindow).archived)).toEqual(['chat-450']);
  await expect.poll(() => row.getByRole('button', { name: 'Archive' }).count()).toBe(0);
  await page.mouse.move(900, 10);
  expect(await row.evaluate((el) => getComputedStyle(el).opacity)).toBe('0.6');
  expect(await row.count()).toBe(1);
  await page.close();
});
