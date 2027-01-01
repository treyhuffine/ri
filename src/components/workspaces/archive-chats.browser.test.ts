/**
 * The Archive chats window (docs/rail.md, "Archiving many chats") against an
 * isolated fixture: the real rail header that opens it and the real window,
 * over a seeded query cache, with only the dashboard context and the sessions
 * API stubbed. Archive requests are held until a test answers them, so what
 * happens on the click shows apart from what happens when they return.
 *
 * Checks that titles and status lines show in full, that pointing at a chat or
 * reaching it with the arrows reads it beside the list, each way of selecting
 * (a click, a range, a group, the quick picks, the keys) and what the ones
 * that take many leave out, that opening a chat keeps the selection and
 * closing the window lets it go, the archive itself with its dialog and
 * toasts, and the phone's one side at a time.
 */
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';
import { build } from 'esbuild';
import { chromium, type Browser, type Page } from 'playwright-core';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { testChromiumPath } from '@/test/fixtures/test-chromium';
import { BROWSER_SETUP_MS, PAGE_LOAD_MS, testTimeouts } from '@/test/fixtures/browser-timeouts';

vi.setConfig({ testTimeout: PAGE_LOAD_MS + 30_000 });

interface FixtureWindow extends Window {
  actions: { kind: string; value: unknown }[];
  requests: { id: string; force: boolean; resolve: (value: unknown) => void; reject: (reason: unknown) => void }[];
  read: string[];
  ApiError: new (status: number, body: unknown) => Error;
  openArchive: (options?: { agentId?: string }) => void;
  setWorking: (ids: string[]) => void;
  touch: (id: string) => void;
  /** Take these chats off the rail, as archiving them elsewhere would. */
  drop: (ids: string[]) => void;
}

const LONG_TITLE = 'Work out why the nightly import skips statements that arrive after the bank changes its export format';
const LONG_LINE = 'Found it: the new export renames two columns, so the parser drops the file. Fixed, backfilled October and November, and added a check that fails loudly next time';

let server: http.Server;
let browser: Browser;
let base: string;

beforeAll(async () => {
  const require = createRequire(import.meta.url);
  const postcss = createRequire(require.resolve('@tailwindcss/postcss'))('postcss');
  const css = await postcss([require('@tailwindcss/postcss')()]).process(fs.readFileSync('src/app/globals.css', 'utf8'), { from: path.resolve('src/app/globals.css') });
  const bundle = await build({
    stdin: { resolveDir: process.cwd(), loader: 'tsx', contents: `
      import React from 'react';
      import {createRoot} from 'react-dom/client';
      import {QueryClient,QueryClientProvider} from '@tanstack/react-query';
      import {Toaster} from 'sonner';
      import {trpc} from '@/lib/trpc/client';
      import {TipProvider} from '@/components/ui/tip';
      import {ConfirmProvider} from '@/components/ui/confirm-dialog';
      import {WorkContext} from '@/contexts/work-context';
      import {useDashboard,setWorking} from '@/contexts/dashboard-context';
      import {RailListHeader,RailListRoot} from '@/components/workspaces/rail-list';
      import {ArchiveChatsModal} from '@/components/workspaces/archive-chats-modal';
      import {openArchiveChats} from '@/components/workspaces/archive-chats-store';
      import {ApiError} from '@/lib/api/client';
      window.actions=[];window.requests=[];window.read=[];
      window.ApiError=ApiError;window.openArchive=openArchiveChats;window.setWorking=setWorking;
      const client=new QueryClient({defaultOptions:{queries:{retry:false,staleTime:Infinity},mutations:{retry:false}}});
      const now=Date.now();
      const at=(days)=>new Date(now-days*86400000).toISOString();
      const agent=(id,name,emoji)=>({id,name,emoji,attachments:[],areaId:null,collapsed:false,isGit:true,status:'active'});
      const workspaces=[agent('web','Website','🌐'),agent('fin','Finances','💵'),agent('docs','Docs','📚'),agent('idle','Research','🔬')];
      const fyi=(line)=>({line,needsYou:false,effort:null,unblocks:null,at:at(1)});
      const asks=(line)=>({line,needsYou:true,effort:'quick',unblocks:null,at:at(1)});
      const chat=(id,workspaceId,label,days,{turnStatus=null,unread=false,pinned=false,more={}}={})=>({
        id,label,status:'active',harness:'claude',workspaceId,workspaceName:workspaces.find(w=>w.id===workspaceId).name,
        workspaceAttachments:[],workspaceEmoji:workspaces.find(w=>w.id===workspaceId).emoji,workspaceIsGit:true,branchName:null,location:null,
        startedAt:at(days+1),lastActivityAt:at(days),lastOutcomeEventAt:at(days),lastViewedAt:unread?at(days+0.5):at(days-0.01),unreadMarkerAt:null,
        executionId:id,execution:{label,pinnedAt:pinned?at(1):null},turnStatus,...more,
      });
      const sessions=[
        chat('web-1','web','Fix the login redirect',0.1,{turnStatus:asks('Pick A or B for the redirect')}),
        chat('web-2','web','Update the pricing copy',2,{turnStatus:fyi('Merged the new pricing copy, nothing needed')}),
        chat('web-3','web','Audit old landing pages',12,{unread:true}),
        chat('web-4','web','Move the blog to the new template',40,{turnStatus:fyi('Moved all 31 posts, nothing needed')}),
        chat('web-5','web','Weekly traffic report',9,{pinned:true,turnStatus:fyi('Sent the report, nothing needed')}),
        chat('fin-1','fin',${JSON.stringify(LONG_TITLE)},20,{turnStatus:fyi(${JSON.stringify(LONG_LINE)})}),
        chat('fin-2','fin','Reconcile the business card',3),
        chat('fin-3','fin','Tax estimate',0.02),
        chat('docs-1','docs','Release notes for 2.3',0.5,{turnStatus:fyi('Published, nothing needed'),more:{otherTabs:[{id:'docs-1b',label:'Check the links',status:'active',startedAt:at(0.4),lastActivityAt:at(0.5),lastOutcomeEventAt:at(0.5),lastViewedAt:at(0.4),unreadMarkerAt:null,turnStatus:null}]}}),
        chat('docs-2','docs','Rewrite the install guide',16,{turnStatus:fyi('Rewrote it in four steps, nothing needed')}),
      ];
      client.setQueryData(['workspaces',{status:'active'}],workspaces);
      client.setQueryData(['sessions','rail'],{sessions,mainChats:[]});
      client.setQueryData(trpc.userState.list.queryKey({}),{executionInactiveAfterDays:7});
      // A chat that was just written to, as a live event would update it.
      window.touch=(id)=>client.setQueryData(['sessions','rail'],(rail)=>({...rail,sessions:rail.sessions.map(s=>s.id===id?{...s,lastActivityAt:new Date().toISOString()}:s)}));
      window.drop=(ids)=>client.setQueryData(['sessions','rail'],(rail)=>({...rail,sessions:rail.sessions.filter(s=>!ids.includes(s.id))}));
      const noop=()=>{};
      const record=(kind,value)=>window.actions.push({kind,value});
      const navigation={openAgent:id=>record('leave',id),openExecution:id=>record('openExecution',id),openTask:noop,openNote:noop,goHome:()=>record('leave','home')};
      function App(){
        const d=useDashboard();
        return <WorkContext navigation={navigation} activity={{...d,setActiveExecutionId:noop,setSessionStreaming:noop}}>
          <aside className="w-[256px] min-h-screen border-r border-border bg-background">
            <RailListRoot tab="workspace" onSelect={noop}><RailListHeader tab="workspace"/></RailListRoot>
          </aside>
          <ArchiveChatsModal/>
        </WorkContext>;
      }
      createRoot(document.getElementById('root')).render(
        <QueryClientProvider client={client}><TipProvider><ConfirmProvider><App/><Toaster/></ConfirmProvider></TipProvider></QueryClientProvider>);
    ` },
    bundle: true, write: false, format: 'iife', platform: 'browser', jsx: 'automatic', logLevel: 'silent',
    define: { 'process.env.NODE_ENV': '"development"', 'process.env': '{}' },
    plugins: [{ name: 'fixture', setup(api) {
      api.onResolve({ filter: /^@\/contexts\/dashboard-context$/ }, () => ({ path: 'dashboard', namespace: 'fixture' }));
      api.onResolve({ filter: /^@\/lib\/api\/sessions$/ }, () => ({ path: 'sessions', namespace: 'fixture' }));
      api.onResolve({ filter: /^@\/lib\/navigation$/ }, () => ({ path: 'navigation', namespace: 'fixture' }));
      api.onLoad({ filter: /.*/, namespace: 'fixture' }, (args) => ({ loader: 'tsx', resolveDir: process.cwd(), contents: args.path === 'dashboard' ? `
        import {useSyncExternalStore} from 'react';
        const listeners=new Set();
        const view={streamingSessionIds:new Set(['fin-3']),pendingInputSessionIds:new Set(),backgroundSessionIds:new Set(),activeSessionId:'docs-1',activeExecutionId:'docs-1'};
        let state=view;
        export const setWorking=(ids)=>{state={...state,streamingSessionIds:new Set(ids)};listeners.forEach(l=>l());};
        export const DashboardProvider=({children})=>children;
        export function useDashboard(){
          const s=useSyncExternalStore((l)=>{listeners.add(l);return()=>listeners.delete(l);},()=>state);
          return {...s,activeView:{kind:'execution',id:s.activeSessionId},setActiveView:(next)=>window.actions.push({kind:'open',value:next.id}),openAgent:(id)=>window.actions.push({kind:'openAgent',value:id})};
        }
        export const useOptionalDashboard=useDashboard;
      ` : args.path === 'sessions' ? `
        const say=(id,n,source,content,extra={})=>({id:id+'-'+n,sessionId:id,source,content,createdAt:new Date(Date.now()-(10-n)*60000).toISOString(),attachments:[],...extra});
        export const sessionsApi={
          events:async(id)=>{
            window.read.push(id);
            return [
              say(id,1,'user','What happened with '+id+'?'),
              say(id,2,'agent','Looking into it.'),
              say(id,3,'user','Go ahead and finish it.'),
              say(id,4,'agent','Start of the answer for '+id+'.\\n\\n'+(id==='fin-1'?Array.from({length:40},(_,i)=>'- Statement '+(i+1)+' imported').join('\\n'):'All done.')+'\\n\\nEnd of the answer.'),
            ];
          },
          archive:(id,opts)=>{
            window.actions.push({kind:opts?.force?'archive anyway':'archive',value:id});
            return new Promise((resolve,reject)=>window.requests.push({id,force:!!opts?.force,resolve,reject}));
          },
        };
      ` : `export const usePathname=()=>'/';export const useSearchParams=()=>new URLSearchParams();export const useRouter=()=>({push(){},replace(){},back(){},prefetch(){}});` }));
    } }],
  });
  server = http.createServer((req, res) => {
    const url = new URL(req.url!, 'http://fixture');
    if (url.pathname === '/fixture.js') { res.setHeader('content-type', 'text/javascript'); res.end(bundle.outputFiles[0]!.text); return; }
    if (url.pathname === '/fixture.css') { res.setHeader('content-type', 'text/css'); res.end(css.css); return; }
    if (url.pathname.startsWith('/api/')) { res.statusCode = 404; res.end(); return; }
    res.setHeader('content-type', 'text/html');
    res.end(`<!doctype html><html class="${url.searchParams.get('theme') === 'light' ? '' : 'dark'}"><head><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/fixture.css"></head><body class="bg-background"><div id="root"></div><script src="/fixture.js"></script></body></html>`);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  browser = await chromium.launch({ executablePath: testChromiumPath(), headless: true });
}, BROWSER_SETUP_MS);

afterAll(async () => {
  await browser?.close();
  server?.closeAllConnections();
  if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
});

/** The page with the window open from the rail's button. */
async function open({ theme = 'dark', width = 1280, height = 860, touch = false }: { theme?: 'dark' | 'light'; width?: number; height?: number; touch?: boolean } = {}) {
  const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 2, hasTouch: touch });
  testTimeouts(page, 5_000);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(`${base}/?theme=${theme}`);
  await page.getByRole('button', { name: 'Archive chats' }).click();
  await dialog(page).waitFor();
  return { page, errors };
}

const dialog = (page: Page) => page.getByRole('dialog', { name: 'Archive chats' });
const ROW = '[data-archive-row]';
const row = (page: Page, id: string) => page.locator(`[data-archive-row="${id}"]`);
const listed = (page: Page) => page.locator(ROW).evaluateAll((rows) => rows.map((el) => (el as HTMLElement).dataset.archiveRow));
const picked = (page: Page) => page.locator(`${ROW}[aria-checked="true"]`).evaluateAll((rows) => rows.map((el) => (el as HTMLElement).dataset.archiveRow));
const headings = (page: Page) => dialog(page).locator('section[aria-label]').evaluateAll((all) => all.map((el) => el.getAttribute('aria-label')));
const reading = (page: Page) => dialog(page).getByRole('heading', { level: 3 }).innerText();
const chip = (page: Page, name: string) => dialog(page).getByRole('button', { name: new RegExp(`^${name}\\s*\\d+$`) });
const submit = (page: Page) => dialog(page).getByRole('button', { name: /^Archive( \d+ chats?)?$/ });
const actions = (page: Page) => page.evaluate(() => (window as unknown as FixtureWindow).actions);
const archived = async (page: Page) => (await actions(page)).filter((a) => a.kind === 'archive').map((a) => a.value).sort();
/** Settle every held archive: archived, except the ones named to fail or to have uncommitted files. */
const settle = (page: Page, { failing = [], dirty = [] }: { failing?: string[]; dirty?: string[] } = {}) =>
  page.evaluate(({ failing, dirty }) => {
    for (const r of (window as unknown as FixtureWindow).requests.splice(0)) {
      if (failing.includes(r.id)) r.reject(new Error('The device is away'));
      else if (dirty.includes(r.id) && !r.force) {
        const body = { error: 'DirtyWorktreeError', code: 'dirty_worktree', message: 'Uncommitted files', label: 'Reconcile the business card', files: [{ path: 'src/import.ts', change: 'changed' }], omitted: 0 };
        r.reject(new (window as unknown as FixtureWindow).ApiError(409, body));
      } else r.resolve({});
    }
  }, { failing, dirty });


const EASY = ['web-4', 'web-3', 'web-2', 'web-1', 'fin-1', 'fin-2', 'docs-2'];

it('shows every chat in full, longest idle first under its agent, and reads the one pointed at', async () => {
  const { page, errors } = await open();
  try {
    expect(await headings(page)).toEqual(['Website', 'Finances', 'Docs']);
    expect(await listed(page)).toEqual(['web-4', 'web-3', 'web-5', 'web-2', 'web-1', 'fin-1', 'fin-2', 'fin-3', 'docs-2', 'docs-1']);
    // Whole titles and status lines, wrapped rather than cut.
    const long = row(page, 'fin-1');
    expect(await long.innerText()).toContain(LONG_TITLE);
    expect(await long.innerText()).toContain(LONG_LINE);
    expect(await long.locator('span').evaluateAll((all) => all.filter((el) => el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).overflow === 'hidden').length)).toBe(0);
    // What each is doing, in words.
    expect(await row(page, 'fin-3').innerText()).toContain('Working');
    expect(await row(page, 'web-3').innerText()).toContain('Unread');
    expect(await row(page, 'web-5').innerText()).toContain('Pinned');
    expect(await row(page, 'docs-1').innerText()).toContain('Open now');

    // The first chat is read as it opens. Pointing at another reads that.
    await expect.poll(() => reading(page)).toBe('Move the blog to the new template');
    await long.hover();
    await expect.poll(() => reading(page)).toBe(LONG_TITLE);
    // A long answer opens at its start, where it says what it did.
    await page.getByText('Start of the answer for fin-1.').waitFor();
    const inView = (text: string) => page.getByText(text, { exact: false }).last().evaluate((el) => {
      const box = el.getBoundingClientRect();
      const pane = el.closest('.overflow-y-auto')!.getBoundingClientRect();
      return box.top >= pane.top && box.bottom <= pane.bottom;
    });
    await expect.poll(() => inView('Start of the answer for fin-1.')).toBe(true);
    expect(await inView('End of the answer.')).toBe(false);
    // Crossing rows on the way somewhere loads none of them.
    const read = await page.evaluate(() => (window as unknown as FixtureWindow).read.length);
    // Sent in one go, so a busy machine can't pause on a row long enough to read it.
    await page.locator(ROW).evaluateAll((rows) => {
      const crossed = rows.slice(0, 6).reverse();
      for (const [i, el] of crossed.entries()) {
        const { x, y } = el.getBoundingClientRect();
        el.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerType: 'mouse', clientX: x + 300 + i, clientY: y + 10 }));
      }
    });
    await expect.poll(() => reading(page)).toBe('Move the blog to the new template');
    expect(await page.evaluate(() => (window as unknown as FixtureWindow).read.length)).toBe(read);

    // A chat written to meanwhile stays where it is.
    await page.evaluate(() => (window as unknown as FixtureWindow).touch('web-4'));
    await row(page, 'web-4').getByText('just now').waitFor();
    expect((await listed(page))[0]).toBe('web-4');
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
});

it('selects by click, by range and by group, and leaves live, pinned and open chats to be selected one at a time', async () => {
  const { page, errors } = await open();
  try {
    await row(page, 'web-4').click();
    expect(await picked(page)).toEqual(['web-4']);
    // A range steps over the pinned chat between.
    await row(page, 'web-1').click({ modifiers: ['Shift'] });
    expect(await picked(page)).toEqual(['web-4', 'web-3', 'web-2', 'web-1']);
    expect(await page.evaluate(() => getSelection()?.toString())).toBe('');
    // Deselecting a range takes everything in it.
    await row(page, 'web-3').click({ modifiers: ['Shift'] });
    expect(await picked(page)).toEqual(['web-4']);

    const website = page.getByRole('checkbox', { name: 'Select all in Website' });
    expect(await website.getAttribute('aria-checked')).toBe('mixed');
    await website.click();
    expect(await website.getAttribute('aria-checked')).toBe('true');
    expect(await picked(page)).toEqual(['web-4', 'web-3', 'web-2', 'web-1']);
    await website.click();
    expect(await picked(page)).toEqual([]);

    // The pinned and working ones, by hand. The footer says what's at stake.
    await row(page, 'web-5').click();
    await row(page, 'fin-3').click();
    expect(await picked(page)).toEqual(['web-5', 'fin-3']);
    await dialog(page).getByText('1 still working or waiting on you').waitFor();
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
});

it('keeps your place when the arrow keys follow right after the pointer', async () => {
  const { page, errors } = await open();
  try {
    const order = await listed(page);
    await row(page, order[0]!).click();
    await page.keyboard.press('ArrowDown');
    // Longer than a pointer needs to rest on a chat to read it.
    await page.waitForTimeout(600);
    expect(await page.evaluate(() => (document.activeElement as HTMLElement).dataset.archiveRow)).toBe(order[1]);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
});

it('never takes a live, pinned or open chat in a Shift range, at either end or either way', async () => {
  const { page, errors } = await open();
  try {
    const order = await listed(page);
    const hard = order.filter((id) => !EASY.includes(id!));
    expect(hard).toEqual(['web-5', 'fin-3', 'docs-1']);

    // Shift-click onto each of them, from the chat before and the chat after.
    for (const id of hard) {
      const at = order.indexOf(id);
      for (const from of [order[at - 1], order[at + 1]].filter((other) => other && EASY.includes(other))) {
        await row(page, from!).click();
        await row(page, id!).click({ modifiers: ['Shift'] });
        expect(await picked(page), `${from} to ${id}`).toEqual([from]);
        await dialog(page).getByRole('button', { name: 'Clear' }).click();
      }
    }

    // The whole list with Shift and the arrows, down and then back up.
    await row(page, order[0]!).click();
    for (let i = 1; i < order.length; i++) await page.keyboard.press('Shift+ArrowDown');
    expect(await picked(page)).toEqual(EASY);
    await dialog(page).getByRole('button', { name: 'Clear' }).click();
    // The last one is the open chat: select it and let it go, which leaves the list there.
    await row(page, order.at(-1)!).click();
    await row(page, order.at(-1)!).click();
    for (let i = 1; i < order.length; i++) await page.keyboard.press('Shift+ArrowUp');
    expect(await picked(page)).toEqual(EASY);

    // One selected by hand stays, and only those are sent.
    await row(page, 'web-5').click();
    await page.keyboard.press('Shift+ArrowDown');
    await submit(page).click();
    await expect.poll(() => archived(page)).toEqual([...EASY, 'web-5'].sort());
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
});

it("stays on the agent it was filtered to when that agent's last chat goes", async () => {
  const { page, errors } = await open();
  try {
    await dialog(page).getByRole('button', { name: 'Close' }).click();
    await page.evaluate(() => (window as unknown as FixtureWindow).openArchive({ agentId: 'docs' }));
    expect(await listed(page)).toEqual(['docs-2', 'docs-1']);
    await page.evaluate(() => (window as unknown as FixtureWindow).drop(['docs-1', 'docs-2']));
    await dialog(page).getByText('No chats to archive in Docs.').waitFor();
    expect(await listed(page)).toEqual([]);
    expect(await chip(page, 'All').isDisabled()).toBe(true);
    await page.keyboard.press('ControlOrMeta+a');
    expect(await submit(page).isDisabled()).toBe(true);
    // Everyone's come back when they ask for them.
    await dialog(page).getByRole('button', { name: /^Showing chats in Docs/ }).click();
    await page.getByRole('option', { name: 'All agents' }).click();
    await expect.poll(async () => (await listed(page)).length).toBe(8);
    expect(await picked(page)).toEqual([]);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
});

it('shows the whole selection whatever the filters were on, then puts them back', async () => {
  const { page, errors } = await open();
  try {
    await row(page, 'web-4').click();
    await row(page, 'fin-1').click();
    const search = dialog(page).getByRole('searchbox', { name: 'Filter chats' });
    await dialog(page).getByRole('button', { name: /agent’s chats/ }).click();
    await page.getByRole('option', { name: 'Docs' }).click();
    await search.fill('install');
    expect(await listed(page)).toEqual(['docs-2']);
    await dialog(page).getByText('2 not shown here').waitFor();

    await dialog(page).getByRole('button', { name: '2 selected' }).click();
    expect(await listed(page)).toEqual(['web-4', 'fin-1']);
    expect(await search.inputValue()).toBe('');
    expect(await dialog(page).getByText(/not shown here/).count()).toBe(0);
    await dialog(page).getByRole('button', { name: '2 selected' }).click();
    expect(await listed(page)).toEqual(['docs-2']);
    expect(await search.inputValue()).toBe('install');
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
});

it('selects a kind of chat in one press, within what the filters show', async () => {
  const { page, errors } = await open();
  try {
    await chip(page, 'Inactive').click();
    expect(await picked(page)).toEqual(['web-4', 'web-3', 'fin-1', 'docs-2']);
    await dialog(page).getByText('1 unread').waitFor();
    // Adds to the selection, and takes back only its own.
    await chip(page, 'Nothing needed').click();
    expect(await picked(page)).toEqual(['web-4', 'web-3', 'web-2', 'fin-1', 'docs-2']);
    await chip(page, 'Nothing needed').click();
    expect(await picked(page)).toEqual(['web-3']);
    await chip(page, 'All').click();
    expect(await picked(page)).toEqual(EASY);
    await dialog(page).getByRole('button', { name: 'Clear' }).click();
    expect(await picked(page)).toEqual([]);

    // The filter reads status lines too, and narrows what a press takes.
    const search = dialog(page).getByRole('searchbox', { name: 'Filter chats' });
    await search.fill('nothing needed website');
    expect(await listed(page)).toEqual(['web-4', 'web-5', 'web-2']);
    await chip(page, 'All').click();
    await search.fill('finances');
    expect(await listed(page)).toEqual(['fin-1', 'fin-2', 'fin-3']);
    await dialog(page).getByText('2 not shown here').waitFor();
    expect(await submit(page).innerText()).toContain('Archive 2 chats');

    // "2 selected" shows only those, and one let go there keeps its row.
    await search.fill('');
    await dialog(page).getByRole('button', { name: '2 selected' }).click();
    expect(await listed(page)).toEqual(['web-4', 'web-2']);
    await row(page, 'web-2').click();
    expect(await listed(page)).toEqual(['web-4', 'web-2']);
    await dialog(page).getByRole('button', { name: '1 selected' }).click();
    expect((await listed(page)).length).toBe(10);

    // By age, each chat says whose it is.
    await dialog(page).getByRole('button', { name: 'By age', exact: true }).click();
    expect(await headings(page)).toEqual(['More than a month ago', 'More than 2 weeks ago', 'More than a week ago', 'In the last week', 'In the last day']);
    expect(await row(page, 'fin-1').innerText()).toContain('Finances');
    await page.getByRole('checkbox', { name: 'Select all in More than 2 weeks ago' }).click();
    expect(await picked(page)).toEqual(['web-4', 'fin-1', 'docs-2']);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
});

it('works from the keyboard alone', async () => {
  const { page, errors } = await open();
  try {
    // Straight to the list. The arrows read, Space selects.
    await page.keyboard.press('ArrowDown');
    await expect.poll(() => reading(page)).toBe('Audit old landing pages');
    await page.keyboard.press('Space');
    expect(await picked(page)).toEqual(['web-3']);
    // Shift with the arrows selects along the way.
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Shift+ArrowDown');
    expect(await picked(page)).toEqual(['web-3', 'web-2', 'web-1']);
    await page.keyboard.press('ControlOrMeta+a');
    expect(await picked(page)).toEqual(EASY);

    // Search and back. Esc clears the search before it closes the window.
    await page.keyboard.press('/');
    await page.keyboard.type('tax');
    expect(await listed(page)).toEqual(['fin-3']);
    await page.keyboard.press('Escape');
    expect((await listed(page)).length).toBe(10);
    await page.keyboard.type('reconcile');
    await page.keyboard.press('Enter');
    await page.keyboard.press('Space');
    expect(await picked(page)).toEqual([]);
    await page.keyboard.press('ControlOrMeta+Enter');
    await dialog(page).waitFor({ state: 'hidden' });
    expect(await archived(page)).toEqual(EASY.filter((id) => id !== 'fin-2').sort());
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
});

it("leaves the agent filter's own keys to it, and still leads back from an emptied review", async () => {
  const { page, errors } = await open();
  try {
    // Typing in the agent filter filters agents: no chat is selected, and the slash is typed.
    await dialog(page).getByRole('button', { name: 'Show one agent’s chats' }).click();
    const agents = page.getByPlaceholder('Find an agent…');
    await agents.fill('fin');
    await page.keyboard.press('ControlOrMeta+a');
    expect(await picked(page)).toEqual([]);
    await page.keyboard.press('/');
    expect(await agents.inputValue()).toBe('/');
    await page.keyboard.press('Escape');
    await agents.waitFor({ state: 'hidden' });
    expect(await dialog(page).isVisible()).toBe(true);

    // Esc clears the filter first, from the list too, so it doesn't close on a selection.
    await dialog(page).getByRole('searchbox', { name: 'Filter chats' }).fill('landing');
    await row(page, 'web-3').click();
    await page.keyboard.press('Escape');
    expect(await dialog(page).getByRole('searchbox', { name: 'Filter chats' }).inputValue()).toBe('');
    expect(await picked(page)).toEqual(['web-3']);
    await row(page, 'web-3').click();

    // Reviewing one chat and letting it go keeps it there to select again, with a way back to the rest.
    const all = await listed(page);
    await row(page, 'web-4').click();
    await dialog(page).getByRole('button', { name: '1 selected' }).click();
    expect(await listed(page)).toEqual(['web-4']);
    await row(page, 'web-4').click();
    expect(await listed(page)).toEqual(['web-4']);
    expect(await submit(page).isDisabled()).toBe(true);
    await dialog(page).getByRole('button', { name: '0 selected' }).click();
    expect(await listed(page)).toEqual(all);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
});

it('keeps the selection while a chat is opened, without ones that have started working, and lets it go when closed', async () => {
  const { page, errors } = await open();
  try {
    await chip(page, 'Inactive').click();
    await row(page, 'web-3').hover();
    await expect.poll(() => reading(page)).toBe('Audit old landing pages');
    await dialog(page).getByRole('button', { name: 'Open chat' }).click();
    await dialog(page).waitFor({ state: 'hidden' });
    expect(await actions(page)).toEqual([{ kind: 'open', value: 'web-3' }]);

    await page.evaluate(() => (window as unknown as FixtureWindow).setWorking(['web-3']));
    await page.getByRole('button', { name: 'Archive chats' }).click();
    await expect.poll(() => picked(page)).toEqual(['web-4', 'fin-1', 'docs-2']);

    // Narrowed to one agent, the rest of the selection is still counted.
    await page.evaluate(() => (window as unknown as FixtureWindow).openArchive({ agentId: 'fin' }));
    await expect.poll(() => headings(page)).toEqual(['Finances']);
    await dialog(page).getByText('2 not shown here').waitFor();

    // A stray click beside the window keeps it. Closing lets the selection go.
    await page.mouse.click(5, 5);
    expect(await picked(page)).toEqual(['fin-1']);
    await page.keyboard.press('Escape');
    await dialog(page).waitFor({ state: 'hidden' });
    await page.getByRole('button', { name: 'Archive chats' }).click();
    await dialog(page).waitFor();
    expect(await picked(page)).toEqual([]);
    // With nothing selected, a click beside the window closes it. The dialog
    // starts listening for one a moment after it opens, sooner than anyone clicks.
    await page.waitForTimeout(300);
    await page.mouse.click(5, 5);
    await dialog(page).waitFor({ state: 'hidden' });
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
});

it('closes on the click, leaves the open chat, and says what went and what failed', async () => {
  const { page, errors } = await open();
  try {
    await row(page, 'docs-1').click();
    await row(page, 'web-2').click();
    await submit(page).click();
    await dialog(page).waitFor({ state: 'hidden' });
    // With the requests still out: the chat on screen is left for its agent.
    const onClick = [{ kind: 'leave', value: 'docs' }, { kind: 'archive', value: 'web-2' }, { kind: 'archive', value: 'docs-1' }];
    expect(await actions(page)).toEqual(onClick);
    await page.getByRole('button', { name: 'Archive chats' }).click();
    expect(await listed(page)).not.toContain('web-2');
    expect(await picked(page)).toEqual([]);
    await page.keyboard.press('Escape');

    await settle(page, { failing: ['docs-1'] });
    await page.getByText('Archived 1 chat', { exact: true }).waitFor();
    await page.getByText("Couldn't archive 1 chat").waitFor();
    await page.getByText('Release notes for 2.3: The device is away').waitFor();
    // Nobody is moved when the requests return.
    expect(await actions(page)).toEqual(onClick);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
});

it('names the chats with uncommitted files, and Archive anyway archives only those', async () => {
  const { page, errors } = await open();
  try {
    await row(page, 'web-2').click();
    await row(page, 'fin-2').click();
    await submit(page).click();
    await settle(page, { dirty: ['fin-2'] });
    const ask = page.getByRole('alertdialog');
    await ask.waitFor();
    expect(await ask.innerText()).toContain('"Reconcile the business card" has work that isn\'t committed');
    expect(await ask.innerText()).toContain('import.ts');
    await ask.getByRole('button', { name: 'Archive anyway' }).click();
    await expect.poll(async () => (await actions(page)).filter((a) => a.kind === 'archive anyway').map((a) => a.value)).toEqual(['fin-2']);
    await settle(page);
    await page.getByText('Archived 2 chats', { exact: true }).waitFor();
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
});

it('shows one side at a time on a phone', async () => {
  const { page, errors } = await open({ width: 390, height: 780, touch: true });
  try {
    await page.waitForTimeout(300);
    await page.screenshot({ path: '/tmp/ri-archive-chats-phone.png' });
    const box = (await dialog(page).boundingBox())!;
    expect([box.x, box.y, box.width, box.height]).toEqual([0, 0, 390, 780]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
    const search = dialog(page).getByRole('searchbox', { name: 'Filter chats' });
    // A tap selects. The arrow beside it reads.
    await row(page, 'web-4').tap();
    expect(await picked(page)).toEqual(['web-4']);
    expect(await dialog(page).getByRole('heading', { level: 3 }).isVisible()).toBe(false);
    await dialog(page).getByRole('button', { name: 'Read Audit old landing pages' }).tap();
    await expect.poll(() => reading(page)).toBe('Audit old landing pages');
    await page.getByText('Start of the answer for web-3.').waitFor();
    await dialog(page).getByRole('button', { name: 'Select', exact: true }).tap();
    await page.screenshot({ path: '/tmp/ri-archive-chats-phone-reading.png' });
    await dialog(page).getByRole('button', { name: 'Chats', exact: true }).tap();
    expect(await picked(page)).toEqual(['web-4', 'web-3']);

    // The chat the list was already on opens at its newest message too, not at its oldest.
    await search.fill('nightly import');
    await expect.poll(() => listed(page)).toEqual(['fin-1']);
    await page.waitForTimeout(300);
    await dialog(page).getByRole('button', { name: /^Read Work out why/ }).tap();
    const start = page.getByText('Start of the answer for fin-1.');
    await start.waitFor();
    const below = await start.evaluate((el) => el.getBoundingClientRect().top - el.closest('.overflow-y-auto')!.getBoundingClientRect().top);
    expect(below).toBeGreaterThan(0);
    expect(below).toBeLessThan(60);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
});

for (const theme of ['dark', 'light'] as const) {
  it(`marks the chat being read apart from the selection in ${theme}`, async () => {
    const { page, errors } = await open({ theme });
    try {
      await chip(page, 'Inactive').click();
      await row(page, 'fin-1').hover();
      await expect.poll(() => reading(page)).toBe(LONG_TITLE);
      const look = (id: string) => row(page, id).evaluate((el) => {
        const { backgroundColor, boxShadow } = getComputedStyle(el);
        return { backgroundColor, boxShadow };
      });
      const [read, other, plain] = [await look('fin-1'), await look('web-4'), await look('web-2')];
      expect(read.backgroundColor).toBe(other.backgroundColor);
      expect(read.boxShadow).not.toBe(other.boxShadow);
      expect(other.backgroundColor).not.toBe(plain.backgroundColor);
      await page.screenshot({ path: `/tmp/ri-archive-chats-${theme}.png` });
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  });
}
