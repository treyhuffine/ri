/**
 * The phone's + sheet lists its choices in order and starts a chat in the
 * actual launcher, which takes touch rules below desktop: Enter adds a line,
 * no keys are hinted at, Start stays above the on-screen keyboard, and Browse
 * closes with Done. Desktop keeps Enter-to-start and its key hints. Real
 * sheet, launcher, picker and editor, with synthetic agents and a recorded
 * start in place of the server.
 */
import { afterAll, beforeAll, expect, it } from 'vitest';
import type { BrowserContext, Page, Route } from 'playwright-core';
import { browserFixture } from '@/test/fixtures/browser-fixture';
import { testTimeouts } from '@/test/fixtures/browser-timeouts';
import { IPHONE_UPRIGHT, setSafeArea } from '@/test/fixtures/safe-area';

let fixture: Awaited<ReturnType<typeof browserFixture>>;

const MODULES: Record<string, string> = {
  'next/navigation': `export const useRouter=()=>({push:()=>{},replace:()=>{}});export const usePathname=()=>'/';export const useSearchParams=()=>new URLSearchParams();`,
  'contexts/dashboard-context': `
    import {useSyncExternalStore} from 'react';
    let open=true;const listeners=new Set();
    const set=(v)=>{open=v;listeners.forEach(l=>l());};
    const sub=(l)=>{listeners.add(l);return()=>listeners.delete(l);};
    export const useDashboard=()=>({mobileCreateOpen:useSyncExternalStore(sub,()=>open),setMobileCreateOpen:set,openNote:()=>{},openTask:()=>{},setQuickCaptureOpen:()=>{}});
    export const useOptionalDashboard=()=>null;`,
  'contexts/work-context': `export const useWorkNavigation=()=>({openExecution:(id)=>{window.opened=id;}});export const useOptionalWorkNavigation=()=>null;export const useOptionalWorkActivity=()=>null;`,
  'hooks/use-workspaces': `
    const agents=[
      {id:'roast',name:'Roast lab',emoji:'🔥',attachments:[],areaId:null,isGit:true,cwd:'/tmp/roast',baseBranch:'main'},
      {id:'home',name:'Household',emoji:'🏠',attachments:[],areaId:null,isGit:false,cwd:'/tmp/home',baseBranch:null},
    ];
    const idle={mutate:()=>{},isPending:false};
    const many=Array.from({length:40},(_,i)=>({...agents[1],id:'agent-'+i,name:'Agent '+String(i+1).padStart(2,'0')}));
    export const useWorkspaces=()=>({data:new URLSearchParams(location.search).has('manyAgents')?[...agents,...many]:agents});export const useWorkspace=id=>({data:agents.find(a=>a.id===id)});export const useRunOn=()=>({data:location.search.includes('devices')?{defaultId:'mini',choices:[{deviceId:'mini',name:'Mac Mini',isHome:true,ready:true,connected:true},{deviceId:'laptop',name:'MacBook',isHome:false,ready:true,connected:true}]}:undefined});export const useSetDefaultDevice=()=>idle;
    export const useWorkspacePRs=()=>({data:[]});export const useWorkspaceIssues=()=>({data:[]});export const useWorkspaceBranches=()=>({data:['main','staging',...Array.from({length:35},(_,i)=>'branch-'+i)],isLoading:false});
    export const useSetUpAgent=()=>idle;export const useSetupPlan=()=>({data:undefined});
    export const useMentionAgents=enabled=>enabled && !new URLSearchParams(location.search).has('noAgents') ? agents.map(a=>({kind:'agent',id:a.id,name:a.name,slug:a.id,purpose:'Helps with '+a.name,picture:{image:null,emoji:a.emoji}})) : [];`,
  'hooks/use-devices': `export const useRunsOnSeveralDevices=()=>location.search.includes('devices');`,
  'hooks/use-reference-folders': `export const useReferenceFolders=()=>({data:[]});export const useLoadReferenceTree=()=>async()=>[];`,
  'hooks/use-harness-models': `
    const models={claude:[{id:'opus',label:location.search.includes('longModel')?'A model with a very long display name':'Opus',supportedEfforts:['low','medium','high','max'],supportsUltracode:true}],codex:Array.from({length:32},(_,i)=>({id:i===0?'gpt-test':'gpt-'+i,label:i===0?'Test model':'Model '+String(i+1).padStart(2,'0'),supportedEfforts:['low','medium','high','xhigh']}))};
    export const useRefreshHarnessModels=()=>({isPending:false,mutate(){}}); export const harnessModelsQueryOptions=(harness,options={})=>({queryKey:["fixture-models",harness,options.catalog],enabled:options.enabled,queryFn:async()=>{const result=useHarnessModels(harness,options);return {...result.data,models:result.models,enabledModelIds:result.data?.enabledModelIds??result.models.map(row=>row.id)}}}); export const useHarnessModels=h=>({models:models[h]??[],data:{defaultModel:h==='claude'?'opus':'gpt-test'},isLoading:false,isError:false});`,
  'hooks/use-harness-connection': `
    const connected=h=>h==='claude'||h==='codex';
    export const useHarnessConnection=h=>({connection:{connected:connected(h)}});
    export const useHarnessConnections=hs=>hs.map(h=>({harness:h,connection:{connected:connected(h)}}));
    export const useRecheckHarnessConnection=()=>({isPending:false,mutate:()=>{}});`,
  'hooks/use-harnesses': `export const useSaveHarnessModels=()=>({mutateAsync:async()=>{}});`,
  'hooks/use-user-state': `export const useUserState=()=>({data:{defaultHarness:'claude',defaultModel:'opus'}});`,
  'hooks/use-default-selection': `export const useDefaultSelection=()=>({harness:'claude',model:'opus',variant:null,...(location.search.includes('ultracodeDefault')?{effort:'max',ultracode:true}:{effort:null,ultracode:false})});export const useSetDefaultSelection=()=>({mutate:()=>{},isPending:false});`,
  'hooks/use-notes': `export const useCreateNote=()=>({mutate:()=>{}});`,
  'hooks/use-tasks': `export const useCreateTask=()=>({mutate:()=>{}});`,
  'hooks/use-start-skill': `export const useStartSkill=()=>({start:()=>{},isPending:false});`,
  'dashboard/area-create-modal': `export const AreaCreateModal=()=>null;`,
  'use-launch-sources': `
    export const useLaunchSuggestions=()=>[];
    const group={id:'task',kind:'task',label:'Your tasks',items:[{kind:'task',key:'t1',title:'Chart roast curves'}],isLoading:false,isFetching:false,error:null};
    export const useLaunchSources=()=>({groups:[location.search.includes('manySources')?{...group,items:[...group.items,...Array.from({length:35},(_,i)=>({kind:'task',key:'extra-'+i,title:'Example task '+i}))]}:group],integrationSources:[],supportedSources:[]});`,
  'executions/start-execution': `export const startExecution=(_qc,input)=>{window.started=input;return {sessionId:'chat-1',done:Promise.resolve()};};`,
};

beforeAll(async () => {
  fixture = await browserFixture(`
    import React from 'react';import {createRoot} from 'react-dom/client';
    import {QueryClient,QueryClientProvider} from '@tanstack/react-query';
    import {TipProvider} from './src/components/ui/tip';
    import {MobileCreateSheet} from './src/components/mobile/mobile-create-sheet';
    import {LaunchModal} from './src/components/workspaces/launcher/launch-modal';
    import {openLauncher} from './src/components/workspaces/launcher/launcher-store';
    document.documentElement.classList.add('dark');window.openLauncher=openLauncher;
    localStorage.setItem('ri.client.apiTransport','http');
    const client=new QueryClient({defaultOptions:{queries:{retry:false}}});
    createRoot(document.getElementById('root')).render(<QueryClientProvider client={client}><TipProvider><main className="h-dvh"/><MobileCreateSheet/><LaunchModal/></TipProvider></QueryClientProvider>);
  `, [{ name: 'new-chat-fixture', setup(b) {
    // Each key is the tail of the import it replaces: `@/hooks/use-tasks`,
    // or `./model-controls` from inside the launcher.
    for (const [name, contents] of Object.entries(MODULES)) {
      b.onResolve({ filter: new RegExp(`(^|/)${name}$`) }, () => ({ path: name, namespace: 'new-chat' }));
      b.onLoad({ filter: new RegExp(`^${name}$`), namespace: 'new-chat' }, () => ({ contents, loader: 'tsx', resolveDir: process.cwd() }));
    }
  } }], { css: true });
}, 120_000);

afterAll(async () => { await fixture?.close(); });

async function skillRequests(page: Page, pause = false) {
  const requests: { workspaceId?: string; harness: string }[] = [];
  const references: { workspaceId?: string; kind?: string; q?: string }[] = [];
  let pending: Route | undefined;
  const respond = async (route: Route) => {
    const input = JSON.parse(new URL(route.request().url()).searchParams.get('input')!);
    const { workspaceId, harness } = input.query;
    const name = workspaceId === 'roast' ? (harness === 'codex' ? 'first-principles-codex' : 'first-principles-thinking') : 'weekly-review';
    await route.fulfill({ json: { result: { data: { commands: [{
      id: name, name, description: 'Review the work', source: 'installed-workspace', userInvocable: true, available: true,
      execution: { kind: 'expanded-prompt', provider: harness },
    }], diagnostics: [], inventorySource: 'none' } } } });
  };
  await page.route('**/api/trpc/skills.commands?*', async route => {
    const input = JSON.parse(new URL(route.request().url()).searchParams.get('input')!);
    requests.push(input.query);
    if (pause && input.query.workspaceId === 'roast') pending = route;
    else await respond(route);
  });
  await page.route('**/api/trpc/workspaces.launchPicker?*', async route => {
    const { query } = JSON.parse(new URL(route.request().url()).searchParams.get('input')!);
    references.push(query);
    const tasks = query.kind === 'note' ? [] : [{ id: 'roast-task', title: 'Chart roast curves', status: 'todo' }];
    const notes = query.kind === 'task' ? [] : [{ id: 'roast-note', title: 'Roast checklist' }];
    await route.fulfill({ json: { result: { data: { tasks, notes, totals: { tasks: tasks.length, notes: notes.length } } } } });
  });
  return { requests, references, release: async () => { pause = false; await respond(pending!); } };
}

/** A phone whose visual viewport the test can shrink, the way an on-screen keyboard does. */
async function phone(width = 390, height = 664, query = ''): Promise<{ context: BrowserContext; page: Page }> {
  const context = await fixture.browser.newContext({ viewport: { width, height }, hasTouch: true, isMobile: true });
  await context.addInitScript(() => {
    let keyboard = 0;
    const viewport = new EventTarget();
    Object.defineProperties(viewport, {
      height: { get: () => window.innerHeight - keyboard },
      width: { get: () => window.innerWidth },
      offsetTop: { get: () => 0 },
      offsetLeft: { get: () => 0 },
      scale: { get: () => 1 },
    });
    Object.defineProperty(window, 'visualViewport', { configurable: true, get: () => viewport });
    (window as unknown as { setKeyboard: (px: number) => void }).setKeyboard = (px) => { keyboard = px; viewport.dispatchEvent(new Event('resize')); };
  });
  const page = await context.newPage();
  testTimeouts(page, 5_000);
  page.on('pageerror', (e) => console.error(e.message));
  await skillRequests(page);
  await page.goto(fixture.url + query);
  return { context, page };
}

const editor = (page: Page) => page.locator('[role=dialog] .ProseMirror[contenteditable="true"]');
const bottomOf = async (page: Page, name: RegExp) => { const box = (await page.getByRole('button', { name }).boundingBox())!; return box.y + box.height; };

async function capture(page: Page, name: string) {
  if (!process.env.RI_LAUNCHER_SCREENSHOTS) return;
  for (const theme of ['light', 'dark']) {
    await page.evaluate(dark => document.documentElement.classList.toggle('dark', dark), theme === 'dark');
    await page.screenshot({ path: `${process.env.RI_LAUNCHER_SCREENSHOTS}/${name}-${theme}.png`, animations: 'disabled' });
  }
}

it.each([
  { width: 390, height: 844 },
  { width: 320, height: 568 },
  { width: 767, height: 390 },
])('gives the draft and long picker lists room at $width by $height', async ({ width, height }) => {
  const { context, page } = await phone(width, height, `?manyAgents${width === 320 ? '&longModel' : ''}`);
  try {
    await page.keyboard.press('Escape');
    await page.evaluate(() => (window as unknown as { openLauncher: (seed: { workspaceId: null }) => void }).openLauncher({ workspaceId: null }));
    const launch = page.getByRole('dialog', { name: 'New chat', exact: true });
    await expect.poll(async () => (await launch.boundingBox())!.y).toBeLessThanOrEqual(16);
    const box = (await launch.boundingBox())!;
    expect(box.height).toBeGreaterThan(height * 0.9);
    expect(box.y + box.height).toBeLessThanOrEqual(height);
    await editor(page).pressSequentially('Keep my draft');
    const controls = page.locator('[data-launcher-context-controls]');
    const add = controls.getByRole('button', { name: 'Add to this chat' });
    expect(await add.evaluate(el => el.classList.contains('ri-button--secondary'))).toBe(true);
    const plus = (await add.boundingBox())!;
    const browse = (await controls.getByRole('button', { name: 'Browse', exact: true }).boundingBox())!;
    expect(browse.x).toBeGreaterThan(plus.x + plus.width);
    expect(Math.abs(plus.y - browse.y)).toBeLessThan(2);
    const footer = page.locator('[data-launcher-footer]');
    const footerButtons = await Promise.all([
      footer.getByRole('button', { name: /Model and settings:/ }).boundingBox(),
      footer.getByRole('button', { name: 'Open', exact: true }).boundingBox(),
      footer.getByRole('button', { name: /^Start/ }).boundingBox(),
    ]);
    for (const button of footerButtons) {
      expect(Math.abs(button!.y - footerButtons[0]!.y)).toBeLessThan(2);
      expect(button!.x).toBeGreaterThanOrEqual(0);
      expect(button!.x + button!.width).toBeLessThanOrEqual(width);
    }
    const model = footer.getByRole('button', { name: /Model and settings:/ });
    const modelBox = (await model.boundingBox())!;
    const chevron = (await model.locator('svg').last().boundingBox())!;
    expect(modelBox.x + modelBox.width - (chevron.x + chevron.width)).toBeLessThanOrEqual(16);
    if (width === 390) await capture(page, 'new-chat-drawer');
    await page.getByRole('button', { name: /Pick an agent/ }).tap();

    const agents = page.getByRole('dialog', { name: 'Choose an agent', exact: true });
    await expect.poll(async () => (await agents.boundingBox())!.y).toBeLessThanOrEqual(16);
    expect(await page.getByRole('combobox', { name: 'Find an agent' }).evaluate(el => el === document.activeElement)).toBe(false);
    if (width === 390) await capture(page, 'new-chat-agent-picker');
    const list = agents.locator('[cmdk-list]');
    expect(await list.evaluate(el => el.scrollHeight > el.clientHeight)).toBe(true);
    const last = page.getByRole('option', { name: 'Household', exact: true });
    await page.getByRole('option', { name: 'Agent 40', exact: true }).scrollIntoViewIfNeeded();
    await page.getByRole('combobox', { name: 'Find an agent' }).fill('Household');
    await last.tap();
    await expect.poll(() => page.getByRole('dialog', { name: 'Choose an agent' }).count()).toBe(0);
    expect(await editor(page).innerText()).toBe('Keep my draft');

    await page.getByRole('button', { name: /Model and settings:/ }).tap();
    const models = page.getByRole('dialog', { name: 'Models', exact: true });
    await expect.poll(async () => (await models.boundingBox())!.y).toBeLessThanOrEqual(16);
    await models.getByRole('group', { name: 'Show models from' }).getByRole('button', { name: 'Codex', exact: true }).tap();
    if (width === 390) await capture(page, 'new-chat-model-picker');
    const modelList = models.locator('[cmdk-list]');
    expect(await modelList.evaluate(el => el.scrollHeight > el.clientHeight)).toBe(true);
    await page.getByRole('option', { name: 'Model 32, Codex', exact: true }).scrollIntoViewIfNeeded();
    await page.getByRole('option', { name: 'Model 32, Codex', exact: true }).tap();
    await models.getByRole('button', { name: 'Back to models' }).tap();
    // Returning to the list retains the provider filter and can still scroll.
    expect(await models.getByRole('group', { name: 'Show models from' }).getByRole('button', { name: 'Codex', exact: true }).getAttribute('aria-pressed')).toBe('true');
    await page.getByRole('option', { name: 'Test model, Codex', exact: true }).scrollIntoViewIfNeeded();
    await page.getByRole('option', { name: 'Test model, Codex', exact: true }).tap();
    await page.getByRole('menuitemradio', { name: /^High/ }).tap();
    await expect.poll(() => page.getByRole('dialog', { name: 'Models', exact: true }).count()).toBe(0);
    await page.getByRole('button', { name: /Model and settings: Test model, High effort/ }).waitFor();
    expect(await editor(page).innerText()).toBe('Keep my draft');

    // Dismissing a second panel leaves the draft drawer open.
    await page.getByRole('button', { name: /Household/ }).tap();
    await page.getByRole('button', { name: 'Close picker' }).tap();
    await launch.waitFor();
    expect(await editor(page).innerText()).toBe('Keep my draft');
  } finally { await context.close(); }
}, 60_000);

it('keeps Start above the home indicator, and spends no room on it above the keyboard', async () => {
  const { context, page } = await phone(402, 812);
  try {
    await setSafeArea(page, IPHONE_UPRIGHT);
    await page.keyboard.press('Escape');
    await page.evaluate(() => (window as unknown as { openLauncher: (seed: { workspaceId: null }) => void }).openLauncher({ workspaceId: null }));
    await page.getByRole('button', { name: /^Start/ }).waitFor();
    await expect.poll(() => bottomOf(page, /^Start/)).toBe(812 - 34);
    // The keyboard covers the indicator, so the row sits its usual 8px above the keys.
    await page.evaluate(() => (window as unknown as { setKeyboard: (px: number) => void }).setKeyboard(300));
    await expect.poll(() => bottomOf(page, /^Start/)).toBe(812 - 300 - 8);
    await page.evaluate(() => (window as unknown as { setKeyboard: (px: number) => void }).setKeyboard(0));
    await expect.poll(() => bottomOf(page, /^Start/)).toBe(812 - 34);
  } finally { await context.close(); }
});

it('uses the CSS width breakpoint with a mouse and preserves desktop typing rules', async () => {
  const context = await fixture.browser.newContext({ viewport: { width: 767, height: 844 } });
  const page = await context.newPage();
  testTimeouts(page, 5_000);
  await skillRequests(page);
  try {
    await page.goto(fixture.url);
    await page.keyboard.press('Escape');
    await page.evaluate(() => (window as unknown as { openLauncher: (seed: { workspaceId: null }) => void }).openLauncher({ workspaceId: null }));
    const launch = page.getByRole('dialog', { name: 'New chat', exact: true });
    await expect.poll(async () => (await launch.boundingBox())!.y).toBeLessThanOrEqual(16);
    await page.locator('[data-launcher-context-controls]').waitFor();
    await editor(page).pressSequentially('Keep my draft');
    await page.keyboard.press('Enter');
    await page.getByRole('dialog', { name: 'Choose an agent', exact: true }).waitFor();
    expect(await page.getByRole('combobox', { name: 'Find an agent' }).evaluate(el => el === document.activeElement)).toBe(true);
    expect(await editor(page).locator('br:not(.ProseMirror-trailingBreak)').count()).toBe(0);
    await page.getByRole('option', { name: 'Household', exact: true }).click();
    await page.getByRole('button', { name: /Model and settings:/ }).click();
    await page.getByRole('dialog', { name: 'Models', exact: true }).waitFor();
    expect(await page.getByRole('combobox', { name: 'Search models' }).evaluate(el => el === document.activeElement)).toBe(true);
    await page.keyboard.press('Escape');

    // At md the same mounted launcher becomes the desktop layout.
    await page.setViewportSize({ width: 768, height: 844 });
    await expect.poll(() => page.locator('[data-launcher-context-controls]').count()).toBe(0);
    expect((await launch.boundingBox())!.height).toBeLessThan(844 * 0.9);
    expect(await editor(page).innerText()).toBe('Keep my draft');
    await page.getByRole('button', { name: /Household/ }).click();
    await page.getByRole('combobox', { name: 'Find an agent' }).waitFor();
    expect(await page.locator('.ri-launch-picker').count()).toBe(0);
  } finally { await context.close(); }
}, 60_000);

it('keeps wide touch screens in the desktop layout with touch typing and search focus', async () => {
  const { context, page } = await phone(1024, 800);
  try {
    await page.keyboard.press('Escape');
    await page.evaluate(() => (window as unknown as { openLauncher: (seed: { workspaceId: null }) => void }).openLauncher({ workspaceId: null }));
    await editor(page).pressSequentially('First line');
    await page.keyboard.press('Enter');
    await editor(page).pressSequentially('Second line');
    expect(await editor(page).locator('br:not(.ProseMirror-trailingBreak)').count()).toBe(1);
    expect(await page.locator('[data-launcher-context-controls]').count()).toBe(0);
    expect(await page.locator('[role=dialog] kbd').count()).toBe(0);
    expect((await page.getByRole('dialog', { name: 'New chat', exact: true }).boundingBox())!.height).toBeLessThan(720);
    await page.evaluate(() => (window as unknown as { setKeyboard: (px: number) => void }).setKeyboard(300));
    await page.getByRole('button', { name: 'Browse', exact: true }).tap();
    await page.getByText('Chart roast curves', { exact: true }).waitFor();
    await expect.poll(() => bottomOf(page, /^Start/)).toBeLessThanOrEqual(500);
    await page.getByRole('button', { name: 'Done', exact: true }).tap();
    await page.evaluate(() => (window as unknown as { setKeyboard: (px: number) => void }).setKeyboard(0));
    await page.getByRole('button', { name: /Model and settings:/ }).tap();
    await page.getByRole('combobox', { name: 'Search models' }).waitFor();
    expect(await page.locator('.ri-launch-picker').count()).toBe(0);
    expect(await page.getByRole('combobox', { name: 'Search models' }).evaluate(el => el === document.activeElement)).toBe(false);
  } finally { await context.close(); }
}, 60_000);

it('browses sources in a separate touch drawer and returns to the draft with its picks', async () => {
  const { context, page } = await phone(390, 664, '?manySources');
  try {
    await page.keyboard.press('Escape');
    await page.evaluate(() => (window as unknown as { openLauncher: (seed: { workspaceId: null }) => void }).openLauncher({ workspaceId: null }));
    await editor(page).pressSequentially('Plan the next roast');
    await page.getByRole('button', { name: 'Browse', exact: true }).tap();
    const browse = page.getByRole('dialog', { name: 'Browse', exact: true });
    await expect.poll(async () => (await browse.boundingBox())!.y).toBeLessThanOrEqual(16);
    expect((await browse.boundingBox())!.height).toBeGreaterThan(600);
    expect(await page.getByRole('textbox', { name: 'Search everything' }).evaluate(el => el === document.activeElement)).toBe(false);
    await browse.getByRole('button', { name: /Example task/ }).last().scrollIntoViewIfNeeded();
    await browse.getByRole('button', { name: 'Chart roast curves', exact: true }).scrollIntoViewIfNeeded();
    if (process.env.RI_LAUNCHER_SCREENSHOTS) await capture(page, 'new-chat-browse');
    await browse.getByRole('button', { name: 'Chart roast curves', exact: true }).tap();
    await browse.waitFor();
    await browse.getByRole('textbox', { name: 'Search everything' }).fill('roast');
    await page.evaluate(() => (window as unknown as { setKeyboard: (px: number) => void }).setKeyboard(300));
    await expect.poll(() => bottomOf(page, /^Done$/)).toBeLessThanOrEqual(364);
    await browse.getByRole('button', { name: 'Done', exact: true }).tap();
    await expect.poll(() => page.getByRole('dialog', { name: 'Browse', exact: true }).count()).toBe(0);
    expect(await editor(page).innerText()).toBe('Plan the next roast');
    await page.getByText('Chart roast curves', { exact: true }).waitFor();
    await page.evaluate(() => (window as unknown as { setKeyboard: (px: number) => void }).setKeyboard(0));
    await page.getByRole('button', { name: 'Browse', exact: true }).tap();
    await page.keyboard.press('Escape');
    await page.getByRole('dialog', { name: 'New chat', exact: true }).waitFor();
    expect(await editor(page).innerText()).toBe('Plan the next roast');
  } finally { await context.close(); }
}, 60_000);

it('opens a chat without sending the draft from Open', async () => {
  const { context, page } = await phone();
  try {
    await page.getByRole('button', { name: /New chat/ }).tap();
    await editor(page).pressSequentially('Save this draft');
    await page.getByRole('button', { name: /Pick an agent/ }).tap();
    await page.getByRole('option', { name: 'Household', exact: true }).tap();
    await page.getByRole('button', { name: 'Open', exact: true }).tap();
    await expect.poll(() => page.evaluate(() => (window as unknown as { opened?: string }).opened)).toBe('chat-1');
    expect(await page.evaluate(() => (window as unknown as { started: { message: unknown | null } }).started.message)).toBeNull();
    await page.evaluate(() => (window as unknown as { openLauncher: (seed: { workspaceId: null }) => void }).openLauncher({ workspaceId: null }));
    await expect.poll(() => editor(page).innerText()).toBe('Save this draft');
  } finally { await context.close(); }
}, 60_000);

it.each([['', { effort: 'medium', ultracode: false }], ['?ultracodeDefault', { effort: 'max', ultracode: true }]] as const)('starts on the whole default model until something is picked here (%s)', async (query, expected) => {
  const { context, page } = await phone(390, 664, query);
  try {
    await page.getByRole('button', { name: /New chat/ }).tap();
    await page.getByRole('button', { name: /Pick an agent/ }).tap();
    await page.getByRole('option', { name: 'Household', exact: true }).tap();
    await page.getByRole('button', { name: 'Open', exact: true }).tap();
    await expect.poll(() => page.evaluate(() => (window as unknown as { opened?: string }).opened)).toBe('chat-1');
    expect(await page.evaluate(() => (window as unknown as { started: unknown }).started)).toMatchObject({ harness: 'claude', model: 'opus', ...expected });
  } finally { await context.close(); }
}, 60_000);

it('keeps picker search and dismissal above the phone keyboard', async () => {
  const { context, page } = await phone();
  try {
    await page.getByRole('button', { name: /New chat/ }).tap();
    await editor(page).pressSequentially('Keep my draft');
    await page.getByRole('button', { name: /Pick an agent/ }).tap();
    await page.getByRole('combobox', { name: 'Find an agent' }).fill('House');
    await page.evaluate(() => (window as unknown as { setKeyboard: (px: number) => void }).setKeyboard(300));
    const agents = page.getByRole('dialog', { name: 'Choose an agent', exact: true });
    await expect.poll(async () => { const box = (await agents.boundingBox())!; return box.y + box.height; }).toBeLessThanOrEqual(364);
    await page.getByRole('option', { name: 'Household', exact: true }).tap();
    await expect.poll(() => bottomOf(page, /^Start/)).toBeLessThanOrEqual(364);
    expect(await editor(page).innerText()).toBe('Keep my draft');
    await page.evaluate(() => (window as unknown as { setKeyboard: (px: number) => void }).setKeyboard(0));
    await page.getByRole('button', { name: /Model and settings:/ }).tap();
    await page.getByRole('combobox', { name: 'Search models' }).fill('Opus');
    await page.evaluate(() => (window as unknown as { setKeyboard: (px: number) => void }).setKeyboard(300));
    const models = page.getByRole('dialog', { name: 'Models', exact: true });
    await expect.poll(async () => { const box = (await models.boundingBox())!; return box.y + box.height; }).toBeLessThanOrEqual(364);
    await page.keyboard.press('Escape');
    await expect.poll(() => page.getByRole('dialog', { name: 'Models', exact: true }).count()).toBe(0);
    await page.getByRole('dialog', { name: 'New chat', exact: true }).waitFor();
    expect(await editor(page).innerText()).toBe('Keep my draft');
  } finally { await context.close(); }
}, 60_000);

it('gives branch and computer choices their own touch drawers', async () => {
  const { context, page } = await phone(390, 664, '?devices');
  try {
    await page.getByRole('button', { name: /New chat/ }).tap();
    await editor(page).pressSequentially('Keep my draft');
    await page.getByRole('button', { name: /Pick an agent/ }).tap();
    await page.getByRole('option', { name: 'Roast lab', exact: true }).tap();
    await page.getByRole('button', { name: 'from main', exact: true }).tap();
    const branches = page.getByRole('dialog', { name: 'Choose a branch', exact: true });
    await expect.poll(async () => (await branches.boundingBox())!.y).toBeLessThanOrEqual(16);
    expect(await page.getByRole('textbox', { name: 'Filter branches' }).evaluate(el => el === document.activeElement)).toBe(false);
    await branches.getByRole('button', { name: 'branch-34', exact: true }).scrollIntoViewIfNeeded();
    await page.getByRole('textbox', { name: 'Filter branches' }).fill('staging');
    await branches.getByRole('button', { name: 'staging', exact: true }).tap();
    await page.getByRole('button', { name: 'from staging', exact: true }).waitFor();
    await page.getByRole('button', { name: 'Mac Mini', exact: true }).tap();
    const computers = page.getByRole('dialog', { name: 'Run on', exact: true });
    await expect.poll(async () => (await computers.boundingBox())!.y).toBeLessThanOrEqual(16);
    await computers.getByRole('button', { name: 'MacBook', exact: true }).tap();
    await page.getByRole('button', { name: 'MacBook', exact: true }).waitFor();
    expect(await editor(page).innerText()).toBe('Keep my draft');
  } finally { await context.close(); }
}, 60_000);

it('starts a chat from the phone + sheet with touch rules', async () => {
  const { context, page } = await phone();
  try {
    // Start work first, then make a thing, then set up. Search lives in the top bar.
    const choices = await page.getByRole('dialog').getByRole('button').evaluateAll((buttons) => buttons.map((b) => (b as HTMLElement).innerText.split('\n')[0].trim()));
    expect(choices).toEqual(['New chat', 'Quick capture', 'Task', 'Note', 'Area', 'Connect a service', 'New skill', 'Add MCP server']);

    await page.getByRole('button', { name: /New chat/ }).tap();
    await expect.poll(() => page.getByText('Quick capture').count()).toBe(0);
    await page.getByRole('button', { name: /Pick an agent/ }).waitFor();
    await expect.poll(() => editor(page).evaluate((el) => el.contains(document.activeElement))).toBe(true);

    // Enter is a new line on a phone, and nothing hints at keys.
    await editor(page).pressSequentially('Plan the next roast');
    await page.keyboard.press('Enter');
    await editor(page).pressSequentially('and log it');
    expect(await editor(page).locator('br:not(.ProseMirror-trailingBreak)').count()).toBe(1);
    expect(await page.evaluate(() => (window as unknown as { started?: unknown }).started)).toBeUndefined();
    expect(await page.locator('[role=dialog] kbd').count()).toBe(0);

    // The keyboard comes up: Start stays above it.
    await page.evaluate(() => (window as unknown as { setKeyboard: (px: number) => void }).setKeyboard(300));
    await expect.poll(() => bottomOf(page, /^Start/)).toBeLessThanOrEqual(664 - 300);

    // Start with no agent asks for one.
    await page.getByRole('button', { name: /^Start/ }).tap();
    await page.getByRole('option', { name: /Roast lab/ }).tap();
    await page.getByRole('button', { name: /Roast lab/ }).waitFor();

    // Browse opens with the keyboard down, keeps its list, and Done closes it.
    await page.evaluate(() => (window as unknown as { setKeyboard: (px: number) => void }).setKeyboard(0));
    await page.getByRole('button', { name: /Browse/ }).tap();
    await page.getByText('Chart roast curves').waitFor();
    expect(await page.evaluate(() => document.activeElement?.tagName)).not.toBe('INPUT');
    await page.getByRole('button', { name: 'Done' }).tap();
    await expect.poll(() => page.locator('[data-launcher-browse]').count()).toBe(0);

    // The close button stays on the first row, however the controls wrap.
    const close = (await page.getByRole('button', { name: 'Close' }).boundingBox())!;
    const agent = (await page.getByRole('button', { name: /Roast lab/ }).boundingBox())!;
    expect(Math.abs(close.y + close.height / 2 - (agent.y + agent.height / 2))).toBeLessThan(8);

    await page.getByRole('button', { name: /^Start/ }).tap();
    await expect.poll(() => page.evaluate(() => (window as unknown as { opened?: string }).opened)).toBe('chat-1');
    const started = await page.evaluate(() => (window as unknown as { started: { workspaceId: string; message: { content: string } } }).started);
    expect(started.workspaceId).toBe('roast');
    expect(started.message.content).toContain('Plan the next roast');
    expect(started.message.content).toContain('and log it');
    await expect.poll(() => page.getByRole('dialog').count()).toBe(0);
  } finally {
    await context.close();
  }
}, 60_000);

it.each([[1506, 914], [1280, 720], [800, 900]])('opens the model menu squarely under the window at %i by %i', async (width, height) => {
  const context = await fixture.browser.newContext({ viewport: { width, height } });
  const page = await context.newPage();
  testTimeouts(page, 5_000);
  try {
    await skillRequests(page);
    await page.goto(fixture.url);
    await page.keyboard.press('Escape');
    await page.evaluate(() => (window as unknown as { openLauncher: (seed: { workspaceId: string }) => void }).openLauncher({ workspaceId: 'roast' }));
    const chip = page.getByRole('button', { name: /Model and settings:/ });
    await chip.click();
    const menu = page.locator('[data-slot="popover-content"]');
    const launch = page.getByRole('dialog', { name: 'New chat', exact: true });
    // Polled, since the menu grows as its models load and is then placed again.
    await expect.poll(async () => {
      const [window, box] = [(await launch.boundingBox())!, (await menu.boundingBox())!];
      return {
        centered: Math.abs(window.x + window.width / 2 - (box.x + box.width / 2)) <= 1,
        withinSides: box.x >= window.x && box.x + box.width <= window.x + window.width,
        clearOfWindow: box.y >= window.y + window.height - 1,
        near: box.y - (window.y + window.height) <= 8,
        onScreen: box.y + box.height <= height,
      };
    }).toEqual({ centered: true, withinSides: true, clearOfWindow: true, near: true, onScreen: true });
    await menu.getByText('Opus', { exact: true }).nth(1).waitFor();
    if (width === 1506) await capture(page, 'model-menu');
    await chip.click();
    await expect.poll(() => menu.count()).toBe(0);
    expect(await launch.count()).toBe(1);
  } finally { await context.close(); }
}, 60_000);

it('keeps Enter-to-start and key hints on desktop', async () => {
  const context = await fixture.browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  testTimeouts(page, 5_000);
  try {
    await skillRequests(page);
    await page.goto(fixture.url);
    await page.keyboard.press('Escape');
    await expect.poll(() => page.getByText('Quick capture').count()).toBe(0);
    await page.evaluate(() => (window as unknown as { openLauncher: (seed: { workspaceId: null }) => void }).openLauncher({ workspaceId: null }));
    await editor(page).waitFor();
    expect(await page.locator('[role=dialog] kbd').count()).toBe(2);
    await editor(page).pressSequentially('Plan the next roast');
    await page.keyboard.press('Enter');
    // Enter submits: with no agent picked, that opens the picker.
    await page.getByRole('option', { name: /Roast lab/ }).waitFor();
    expect(await editor(page).locator('br:not(.ProseMirror-trailingBreak)').count()).toBe(0);
  } finally {
    await context.close();
  }
}, 60_000);

it('loads skills before creating a chat and updates an open /f picker when discovery lands', async () => {
  const context = await fixture.browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  testTimeouts(page, 5_000);
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  const skills = await skillRequests(page, true);
  try {
    await page.goto(fixture.url);
    await page.keyboard.press('Escape');
    await page.evaluate(() => (window as unknown as { openLauncher: (seed: { workspaceId: string }) => void }).openLauncher({ workspaceId: 'roast' }));
    await editor(page).pressSequentially('/f');
    await page.locator('[data-slot="suggestion-menu"][data-density="compact"][aria-busy="true"] [data-slot="skeleton"]').first().waitFor();
    await expect.poll(() => skills.requests).toEqual([{ workspaceId: 'roast', harness: 'claude' }]);
    expect(await page.evaluate(() => 'started' in window)).toBe(false);

    // No extra keystroke: the query response fills the already open picker.
    await skills.release();
    await page.locator('[data-slot="suggestion-menu"][data-density="compact"]').getByRole('button', { name: /first-principles-thinking/ }).waitFor();
    expect(await editor(page).innerText()).toBe('/f');
    await page.keyboard.press('Enter');
    expect(await page.evaluate(() => 'started' in window)).toBe(false);
    await editor(page).pressSequentially('Review this approach');
    await page.keyboard.press('Enter');
    await expect.poll(() => page.evaluate(() => (window as unknown as { started?: { message: { content: string } } }).started?.message.content)).toBe('[[skill:first-principles-thinking]] Review this approach');
    expect(errors).toEqual([]);
  } finally { await context.close(); }
}, 60_000);

it('changes the skill list with the chosen agent and harness and opens it from +', async () => {
  const context = await fixture.browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  testTimeouts(page, 5_000);
  const skills = await skillRequests(page);
  try {
    await page.goto(fixture.url);
    await page.keyboard.press('Escape');
    await page.evaluate(() => (window as unknown as { openLauncher: (seed: { workspaceId: null }) => void }).openLauncher({ workspaceId: null }));
    await editor(page).pressSequentially('/');
    await page.locator('[data-slot="suggestion-menu"][data-density="compact"]').getByRole('button', { name: /weekly-review/ }).waitFor();
    await page.getByRole('button', { name: /Pick an agent/ }).click();
    await page.getByRole('option', { name: /Roast lab/ }).click();
    await expect.poll(() => skills.requests.at(-1)).toEqual({ workspaceId: 'roast', harness: 'claude' });
    await page.locator('[data-slot="suggestion-menu"][data-density="compact"]').getByRole('button', { name: /first-principles-thinking/ }).waitFor();
    expect(await page.locator('[data-slot="suggestion-menu"][data-density="compact"]').getByText(/weekly-review/).count()).toBe(0);

    await page.getByRole('button', { name: /Model and settings:/ }).click();
    await page.getByRole('option', { name: 'Test model, Codex', exact: true }).click();
    await page.getByRole('menuitemradio', { name: /^High/ }).click();
    await expect.poll(() => skills.requests.at(-1)).toEqual({ workspaceId: 'roast', harness: 'codex' });
    expect(await editor(page).innerText()).toBe('/');

    await editor(page).click();
    await page.getByRole('button', { name: 'Add to this chat' }).click();
    await page.getByRole('menuitem', { name: 'Skills' }).click();
    await page.locator('[data-slot="suggestion-menu"][data-density="compact"]').getByRole('button', { name: /first-principles-codex/ }).click();
    await editor(page).locator('[data-slash-command="first-principles-codex"]').waitFor();
    expect(await editor(page).textContent()).toBe('/first-principles-codex ');
    expect(await page.evaluate(() => 'started' in window)).toBe(false);
  } finally { await context.close(); }
}, 60_000);

it.each([
  { label: 'Tasks', prefix: 'task:', result: 'Chart roast curves', marker: '[[task:roast-task]]' },
  { label: 'Notes', prefix: 'note:', result: 'Roast checklist', marker: '[[note:roast-note]]' },
  { label: 'Agents', prefix: 'agent:', result: 'Household', marker: '[[agent:home]]' },
])('adds $label to the first message from + before an agent or chat exists', async ({ label, prefix, result, marker }) => {
  const { context, page } = await phone();
  try {
    await page.getByRole('button', { name: /New chat/ }).tap();
    await page.getByRole('button', { name: /Pick an agent/ }).waitFor();
    await editor(page).pressSequentially('Use this');
    await page.getByRole('button', { name: 'Add to this chat' }).tap();
    const menu = (await page.getByRole('menu').boundingBox())!;
    expect(menu.y).toBeGreaterThanOrEqual(0);
    expect(menu.y + menu.height).toBeLessThanOrEqual(664);
    await page.getByRole('menuitem', { name: label, exact: true }).tap();
    await expect.poll(() => editor(page).innerText()).toBe(`Use this @${prefix}`);
    await page.locator('.slash-command-popup').getByText(result, { exact: true }).tap();
    expect(await page.evaluate(() => 'started' in window)).toBe(false);
    await page.getByRole('button', { name: /^Start/ }).tap();
    await page.getByRole('option', { name: /Roast lab/ }).tap();
    await page.getByRole('button', { name: /^Start/ }).tap();
    await expect.poll(() => page.evaluate(() => (window as unknown as { started?: { message: { content: string } } }).started?.message.content)).toBe(`Use this ${marker}`);
  } finally { await context.close(); }
}, 60_000);

it('keeps the launch menu focused on context and omits unavailable agents', async () => {
  const context = await fixture.browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  testTimeouts(page, 5_000);
  await skillRequests(page);
  try {
    await page.goto(`${fixture.url}?noAgents`);
    await page.getByRole('button', { name: /New chat/ }).click();
    // Skills has loaded, so all available rows can be inspected together.
    await page.getByRole('button', { name: 'Add to this chat' }).click();
    await page.getByRole('menuitem', { name: 'Skills' }).waitFor();
    expect(await page.getByRole('menuitem').allTextContents()).toEqual(['Files and photos', 'Tasks', 'Notes', 'Mention anything@', 'Skills/']);
    expect(await page.getByRole('button', { name: /Browse/ }).count()).toBe(1);
  } finally { await context.close(); }
}, 60_000);
