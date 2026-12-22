/** Real group controls and the messages-icon route, over a synthetic query cache. */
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
    import {trpc} from '@/lib/trpc/client';
    import {TooltipProvider} from '@/components/ui/tooltip';
    import {ConfirmProvider} from '@/components/ui/confirm-dialog';
    import {WorkContext} from '@/contexts/work-context';
    import {DashboardProvider as RealDashboardProvider,useDashboard as useRealDashboard} from './src/contexts/dashboard-context';
    import {StartedGroupHeading} from '@/components/workspaces/started-group-heading';
    import {WorkspaceSelectionProvider,useWorkspaceSelection} from '@/components/workspaces/workspace-selection-context';
    import {AgentRailRow} from '@/components/workspaces/agent-rail-row';
    import {HistoryView} from '@/components/workspaces/history-view';
    import {RailStatusPills} from '@/components/dashboard/rail-status-pills';
    import {AgentActivityBoard} from '@/components/board/agent-activity-board';
    import {MobileAgentsView} from '@/components/mobile/mobile-agents-view';
    import {SessionHoverProvider} from '@/components/workspaces/session-hover-context';
    window.actions=[];
    const record=(kind,value)=>window.actions.push({kind,value});
    const noop=()=>{};
    const navigation={openAgent:id=>record('agent',id),openExecution:id=>record('chat',id),goHome:()=>record('home',null),openTask:noop,openNote:noop};
    const active=new URLSearchParams(location.search).get('active');
    const activity={activeSessionId:active,activeExecutionId:active,streamingSessionIds:new Set(['work-a','work-b']),pendingInputSessionIds:new Set(['approve-a','approve-b']),backgroundSessionIds:new Set(),setActiveExecutionId:noop,setSessionStreaming:noop};
    const client=new QueryClient({defaultOptions:{queries:{retry:false,staleTime:Infinity},mutations:{retry:false}}});
    const workspace={id:'shop',name:'Shop',emoji:'☕',areaId:null,attachments:[],isGit:false,status:'active',collapsed:false};
    const by=(kind='chat',id='plan')=>({kind,sessionId:id,address:kind==='chat'?'session:'+id:kind==='agent'?'agent:shop':'coordinator',label:kind==='chat'?'Plan the launch':null,workspaceId:kind==='home'?null:'shop',workspaceName:kind==='home'?null:'Shop',workspaceAttachments:[],workspaceEmoji:'☕',requestStatus:'working',archived:false});
    const at=new Date().toISOString();
    const chat=(id,label,startedBy=null,extra={})=>({id,label,workspaceId:'shop',workspaceName:'Shop',workspaceAttachments:[],workspaceEmoji:'☕',workspaceIsGit:false,status:'active',executionId:id,execution:{label,pinnedAt:id==='email'?at:null},startedAt:at,lastActivityAt:at,lastViewedAt:at,lastOutcomeEventAt:null,unreadMarkerAt:null,location:null,startedBy,...extra});
    const sessions=[chat('plan','Plan the launch'),chat('email','Draft the email',by()),chat('copy','Write the copy',by()),
      chat('main-a','Restock beans',by('agent','main')),chat('main-b','Price the bags',by('agent','main')),
      chat('home-a','Plan the week',by('home','ri-main')),chat('home-b','Book the trip',by('home','ri-main')),
      chat('outside','Outside parent',by('chat','missing')),
      chat('work-a','Working A',by('agent','main')),chat('work-b','Working B',by('agent','main')),
      chat('approve-a','Approval A',by()),chat('approve-b','Approval B',by()),
      chat('unread-a','Unread A',by('home','ri-main'),{lastViewedAt:null,lastOutcomeEventAt:at}),
      chat('unread-b','Unread B',by('home','ri-main'),{lastViewedAt:null,lastOutcomeEventAt:at})];
    if(new URLSearchParams(location.search).get('surface')==='tabs') {
      localStorage.setItem('ri.client.railStyle','agents');
      const tab=(id,label)=>chat(id,label,null,{executionId:'work-a',lastViewedAt:null,lastOutcomeEventAt:at});
      sessions.splice(0,sessions.length,chat('work-a','Plan the launch',null,{
        otherTabs:[tab('review','Review copy'),tab('pricing','Check pricing')],
      }));
    }
    client.setQueryData(['workspaces',{status:'active'}],[workspace]);
    client.setQueryData(['sessions','rail'],{sessions,mainChats:[],homeChat:null,pendingSessionIds:['approve-a','approve-b'],runningSessionIds:[],backgroundSessionIds:[],backgroundChats:[],resultReviewAttention:[]});
    client.setQueryData(['sessions','history'],{sessions});
    client.setQueryData(['sessions','needs-review'],sessions.filter(s=>s.id.startsWith('unread')));
    client.setQueryData(trpc.userState.list.queryKey({}),{coordinatorName:'Rye',executionInactiveAfterDays:7});
    function Selection(){const selection=useWorkspaceSelection();return <button onClick={selection.selecting?selection.exit:selection.enter}>{selection.selecting?'Stop selecting':'Select chats'}</button>}
    function HomeNavigationProbe(){
      const d=useRealDashboard();
      return <><button onClick={()=>{d.setMobileTab('agents');d.setPanelTab('a','notes');d.setPanelTab('b','tasks');d.setFileInFront('a',true);d.setFileInFront('b',true)}}>Show agent list</button>
        <output data-navigation-state>{JSON.stringify({mobileTab:d.mobileTab,activeView:d.activeView,a:d.panelATab,b:d.panelBTab,files:d.filesInFront})}</output>
        <StartedGroupHeading startedBy={by('home','ri-main')} count={2} open={false} onToggle={noop}/></>;
    }
    const surface=new URLSearchParams(location.search).get('surface');
    createRoot(document.getElementById('root')).render(<QueryClientProvider client={client}><TooltipProvider><ConfirmProvider><WorkContext navigation={navigation} activity={activity}><WorkspaceSelectionProvider><SessionHoverProvider disabled>
      {surface==='home-navigation'?<RealDashboardProvider><HomeNavigationProbe/></RealDashboardProvider>:surface==='recent'?<aside style={{width:320}}><HistoryView/></aside>:surface==='board'?<AgentActivityBoard focusBucket={null}/>:surface==='mobile'?<MobileAgentsView/>:<><RailStatusPills/><aside style={{width:320,height:700}}><Selection/><AgentRailRow workspace={workspace} onOpenSettings={noop} onOpenLauncher={noop} onCreateExecution={noop}/></aside></>}
    </SessionHoverProvider></WorkspaceSelectionProvider></WorkContext></ConfirmProvider></TooltipProvider></QueryClientProvider>);
  `, [{
    name: 'document-navigation',
    setup(api) {
      api.onResolve({ filter: /^@\/contexts\/dashboard-context$/ }, () => ({ path: 'dashboard', namespace: 'fixture' }));
      api.onResolve({ filter: /^next\/navigation$/ }, () => ({ path: 'navigation', namespace: 'fixture' }));
      api.onLoad({ filter: /.*/, namespace: 'fixture' }, ({ path }) => ({ loader: 'tsx', resolveDir: process.cwd(), contents: path === 'dashboard' ? `
        import {useWorkActivity,useWorkNavigation} from '@/contexts/work-context';
        export function useDashboard(){return {...useWorkActivity(),...useWorkNavigation(),activeView:{kind:'home'},setActiveView:view=>window.actions.push({kind:'navigate',value:view})};}
        export const useOptionalDashboard=useDashboard;
      ` : 'export const usePathname=()=>location.pathname;export const useSearchParams=()=>new URLSearchParams(location.search);export const useRouter=()=>({push(){},replace(){},prefetch(){}});' }));
    },
  }], { css: true });
}, 60_000);

afterAll(async () => { await fixture?.close(); });

const actions = (page: Page) => page.evaluate(() => (window as unknown as { actions: unknown[] }).actions);
const clearActions = (page: Page) => page.evaluate(() => { (window as unknown as { actions: unknown[] }).actions = []; });
async function pageFor(surface = '') {
  const page = testTimeouts(await fixture.browser.newPage({ viewport: { width: 1280, height: 900 } }), 5000);
  await page.goto(`${fixture.url}/?surface=${surface}`);
  return page;
}

it('opens the messages-icon chooser with parent/child groups, preserves folds and navigates each row', async () => {
  const page = await pageFor();
  const agent = page.locator('[data-agent-id="shop"]');
  await agent.hover();
  await page.getByRole('button', { name: 'Shop chats', exact: true }).click();
  const chooser = page.getByRole('navigation', { name: 'Shop chats' });
  const group = chooser.locator('[data-started-group="session:plan"]');
  await expect.poll(() => group.count()).toBe(1);
  expect(await group.getByText('2 need you', { exact: true }).count()).toBe(1);
  expect(await chooser.locator('[data-started-group="session:missing"]').count()).toBe(0);
  expect(await chooser.getByText('Outside parent', { exact: true }).count()).toBe(1);
  await expect.poll(() => group.getByText('Draft the email', { exact: true }).count()).toBe(0);
  await group.getByRole('button', { name: 'Expand chats started by Plan the launch', exact: true }).click();
  expect(await actions(page)).toEqual([]);
  expect(await group.getByRole('button', { name: /Collapse chats/ }).getAttribute('aria-expanded')).toBe('true');
  expect(await group.getByText('Draft the email', { exact: true }).count()).toBe(1);
  // A pinned child keeps its marker and row actions inside the group.
  expect(await group.getByRole('button', { name: 'Unpin', exact: true }).count()).toBe(1);
  await group.getByText('Draft the email', { exact: true }).click();
  expect(await actions(page)).toEqual([{ kind: 'navigate', value: { kind: 'execution', id: 'email' } }]);
  await agent.hover();
  await page.getByRole('button', { name: 'Shop chats', exact: true }).click();
  await group.getByRole('button', { name: /^Plan the launch/ }).click();
  expect((await actions(page)).at(-1)).toEqual({ kind: 'navigate', value: { kind: 'execution', id: 'plan' } });
  await page.reload();
  await agent.hover();
  await page.getByRole('button', { name: 'Shop chats', exact: true }).click();
  expect(await group.getByRole('button', { name: /Collapse chats/ }).getAttribute('aria-expanded')).toBe('true');
  await group.getByRole('button', { name: /Collapse chats/ }).press('Enter');
  expect(await group.getByText('Draft the email', { exact: true }).count()).toBe(0);
  await clearActions(page);
  await group.getByRole('button', { name: /^Plan the launch/ }).press('Enter');
  expect(await actions(page)).toEqual([{ kind: 'navigate', value: { kind: 'execution', id: 'plan' } }]);
  await agent.hover();
  await page.getByRole('button', { name: 'Shop chats', exact: true }).click();
  await chooser.getByRole('button', { name: 'Open Shop’s main chat', exact: true }).press('Space');
  expect((await actions(page)).at(-1)).toEqual({ kind: 'agent', value: 'shop' });
  await page.getByRole('button', { name: 'Select chats', exact: true }).click();
  expect(await page.locator('[data-started-group]').count()).toBe(0);
  expect(await page.locator('[data-select-row]').count()).toBe(14);
  expect(await page.locator('[data-select-row="email"]').count()).toBe(1);
  await page.close();
});

it('keeps status counts and approval rows while every parent type opens independently of its disclosure', async () => {
  const page = await pageFor();
  await page.getByRole('button', { name: 'Waiting response: 8', exact: true }).click();
  for (const [address, name, destination] of [
    ['session:plan', 'Plan the launch', { kind: 'chat', value: 'plan' }],
    ['agent:shop', 'Shop’s main chat', { kind: 'agent', value: 'shop' }],
    ['coordinator', 'Rye', { kind: 'home', value: null }],
  ] as const) {
    const group = page.locator(`[data-started-stack="${address}"]`);
    await clearActions(page);
    const parent = group.getByRole('button', { name: `Open ${name}`, exact: true });
    await parent.click();
    expect(await actions(page)).toEqual([destination]);
    await page.getByRole('button', { name: 'Waiting response: 8', exact: true }).click();
    const disclosure = group.getByRole('button', { name: `Expand chats started by ${name}`, exact: true });
    await disclosure.press('Space');
    expect(await actions(page)).toEqual([destination]);
    expect(await group.locator('[data-started-fold]').getAttribute('aria-expanded')).toBe('true');
    expect(await group.locator('button button').count()).toBe(0);
    await parent.press('Enter');
    expect(await actions(page)).toEqual([destination, destination]);
    await page.getByRole('button', { name: 'Waiting response: 8', exact: true }).click();
  }
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Needs approval: 2', exact: true }).click();
  await expect.poll(() => page.getByRole('button', { name: /Approval [AB]/ }).count()).toBe(2);
  await expect.poll(() => page.locator('[data-started-stack]').count()).toBe(0);
  await page.close();
});

it('keeps a chat with replies in two tabs to one row and one Unread entry, opening a reply', async () => {
  const page = await pageFor('tabs');
  const row = page.locator('aside div[role="button"]').filter({ hasText: 'Plan the launch' });
  await row.locator('[aria-label="working, unread in another tab"]').waitFor();
  expect(await row.count()).toBe(1);
  await row.click();
  expect(await actions(page)).toEqual([{ kind: 'navigate', value: { kind: 'execution', id: 'review' } }]);
  // The chat counts once in the top bar, under what it needs from you first.
  await page.getByRole('button', { name: 'Unread: 1', exact: true }).click();
  expect(await page.locator('[data-started-stack]').count()).toBe(0);
  expect(await page.getByText('Review copy', { exact: true }).count()).toBe(0);
  const entry = page.getByText('Plan the launch', { exact: true }).last();
  await entry.click();
  expect((await actions(page)).at(-1)).toEqual({ kind: 'navigate', value: { kind: 'execution', id: 'review' } });
  await page.close();
});

it('keeps Board parent navigation available before and after expanding', async () => {
  const page = await pageFor('board');
  const group = page.getByRole('region', { name: 'Waiting response', exact: true }).locator('[data-started-stack="session:plan"]');
  await group.getByRole('button', { name: 'Open Plan the launch', exact: true }).click();
  expect(await actions(page)).toEqual([{ kind: 'chat', value: 'plan' }]);
  await group.getByRole('button', { name: /Expand chats/ }).click();
  expect(await actions(page)).toHaveLength(1);
  expect(await group.getByRole('button', { name: /Draft the email/ }).count()).toBe(1);
  await group.getByRole('button', { name: 'Open Plan the launch', exact: true }).click();
  expect(await actions(page)).toHaveLength(2);
  await group.getByRole('button', { name: /Collapse chats/ }).click();
  expect(await group.getByRole('button', { name: /Draft the email/ }).count()).toBe(0);
  await page.close();
});

it('uses separate touch targets for mobile activity groups and groups the expanded agent list', async () => {
  const page = await pageFor('mobile');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('button', { name: /^Unread/ }).click();
  const group = page.locator('[data-started-stack="coordinator"]');
  const disclosure = group.getByRole('button', { name: 'Expand chats started by Rye', exact: true });
  const box = await disclosure.boundingBox();
  expect(box!.width).toBeGreaterThanOrEqual(44);
  expect(box!.height).toBeGreaterThanOrEqual(44);
  await disclosure.click();
  expect(await actions(page)).toEqual([]);
  await group.getByRole('button', { name: 'Open Rye', exact: true }).click();
  expect(await actions(page)).toEqual([{ kind: 'home', value: null }]);
  await group.getByRole('button', { name: /Unread A/ }).click();
  expect((await actions(page)).at(-1)).toEqual({ kind: 'chat', value: 'unread-a' });
  await page.getByRole('button', { name: 'Agents', exact: true }).click();
  await page.getByRole('button', { name: 'Show chats in Shop', exact: true }).click();
  expect(await page.locator('[data-started-group="session:plan"]').count()).toBe(1);
  await page.close();
});

it('keeps Recent parent rows navigable while only the chevron folds children', async () => {
  const page = await pageFor('recent');
  const group = page.locator('[data-started-group="session:plan"]');
  const parent = group.locator('div[role="button"]').filter({ hasText: 'Plan the launch' }).first();
  await parent.press('Enter');
  expect(await actions(page)).toEqual([{ kind: 'navigate', value: { kind: 'execution', id: 'plan' } }]);
  await group.getByRole('button', { name: /Expand chats/ }).press('Space');
  expect(await actions(page)).toHaveLength(1);
  await parent.click();
  expect(await actions(page)).toHaveLength(2);
  await group.getByRole('button', { name: /Collapse chats/ }).press('Enter');
  expect(await group.getByText('Draft the email', { exact: true }).count()).toBe(0);
  await page.locator('[data-started-group="coordinator"]').getByRole('button', { name: 'Open Rye', exact: true }).click();
  expect((await actions(page)).at(-1)).toEqual({ kind: 'home', value: null });
  await page.close();
});

it('brings Ri’s actual main conversation forward when the phone is already Home on Agents', async () => {
  const page = await pageFor('home-navigation');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('button', { name: 'Show agent list', exact: true }).click();
  const state = async () => JSON.parse((await page.locator('[data-navigation-state]').textContent())!);
  expect((await state()).mobileTab).toBe('agents');
  await page.getByRole('button', { name: 'Open Rye', exact: true }).press('Enter');
  await expect.poll(async () => (await state()).mobileTab).toBe('chat');
  const next = await state();
  expect(next.activeView).toEqual({ kind: 'home' });
  const chatPanel = next.a === 'chat' ? 'a' : 'b';
  expect(next[chatPanel]).toBe('chat');
  expect(next.files[chatPanel]).toBe(false);
  await page.close();
});

it('lets the disclosure fold the group containing the chat on screen', async () => {
  const page = await pageFor('recent&active=copy');
  const group = page.locator('[data-started-group="session:plan"]');
  await group.getByText('Write the copy', { exact: true }).waitFor();
  await group.getByRole('button', { name: /Collapse chats/ }).click();
  expect(await group.locator('[data-started-fold]').getAttribute('aria-expanded')).toBe('false');
  expect(await group.getByText('Write the copy', { exact: true }).count()).toBe(0);
  expect(await actions(page)).toEqual([]);
  await group.getByRole('button', { name: /Expand chats/ }).click();
  expect(await group.getByText('Write the copy', { exact: true }).count()).toBe(1);
  expect(await actions(page)).toEqual([]);
  await page.close();
});
