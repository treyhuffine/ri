import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { browserFixture } from '@/test/fixtures/browser-fixture';
import { testTimeouts } from '@/test/fixtures/browser-timeouts';

const output = process.env.RI_ARTIFACT_SCREENSHOTS ?? path.join(os.tmpdir(), 'ri-harness-sign-in');
let fixture: Awaited<ReturnType<typeof browserFixture>>;

beforeAll(async () => {
  await fs.mkdir(output, { recursive: true });
  fixture = await browserFixture(`
    import React from 'react';
    import {createRoot} from 'react-dom/client';
    import {QueryClient,QueryClientProvider} from '@tanstack/react-query';
    import {HarnessSignInPill} from '@/components/dashboard/harness-sign-in-pill';
    import {RateLimitsPill} from '@/components/dashboard/rate-limits-pill';
    import {TopHud} from '@/components/dashboard/top-hud';
    import {MobileTopBar} from '@/components/mobile/mobile-top-bar';
    import {SettingsModal} from '@/components/settings/settings-modal';
    import {useClaudeAuthStatus,useClaudeLogin} from '@/hooks/use-claude-login';
    import {useSettingsStore} from '@/components/settings/settings-store';
    import {TipProvider} from '@/components/ui/tip';
    const q=new URLSearchParams(location.search);
    document.documentElement.classList.toggle('dark',q.get('theme')!=='light');
    if(q.has('hidden'))Object.defineProperty(document,'visibilityState',{configurable:true,value:'hidden'});
    if(q.has('hud'))document.documentElement.dataset.riDesktop='darwin';
    const client=new QueryClient({defaultOptions:{queries:{retry:false},mutations:{retry:false}}});
    window.refreshHarnessAuth=()=>client.invalidateQueries({queryKey:['fixture-auth']});
    window.riDesktop={setupHarness:async input=>{authFixture.logins.push(input);authFixture.states[input.harness].hasSubscription=true;}};
    function ChatAuth(){const status=useClaudeAuthStatus(),login=useClaudeLogin();return <div><p data-chat-auth>{status.data?.loggedIn?'connected':status.data?.loggedIn===false?'disconnected':'unknown'}</p><button onClick={()=>login.mutate()}>Sign in from chat</button></div>;}
    function App(){
      const settings=useSettingsStore();
      return <TipProvider>
        {q.has('hud')?<TopHud/>:q.has('phone')?<MobileTopBar/>:<header className="flex h-10 items-center gap-2 border-b border-border px-4"><HarnessSignInPill/><RateLimitsPill/></header>}
        <SettingsModal/>{q.has('chat')&&<ChatAuth/>}
      </TipProvider>;
    }
    createRoot(document.getElementById('root')).render(<QueryClientProvider client={client}><App/></QueryClientProvider>);
  `, [{ name: 'auth-fixture', setup(build) {
    const stubs: Record<string, string> = {
      '@/contexts/dashboard-context': `export const useDashboard=()=>({activeView:{kind:'execution'},goHome:()=>{},setActiveView:()=>{},openExecution:()=>{}});`,
      '@/lib/trpc/client': `
        import {HARNESS_IDS} from '@/lib/harness/registry';
        const q=new URLSearchParams(location.search), out=(q.get('out')??'').split(',');
        const f=window.authFixture={calls:[],logins:[],revision:1,ever:new Set(),required:new Set(q.has('unused')?[]:['claude','codex',...out]),hold:false,pending:[],fail:new Set(q.has('error')?['claude']:[]),states:Object.fromEntries(HARNESS_IDS.map(h=>[h,{binary:{installed:h==='claude'||h==='codex'||(q.has('hud')&&h==='cursor')},hasSubscription:!out.includes(h)}]))};
        const key=({body:{harness}})=>['fixture-auth',harness];
        async function read({body}){f.calls.push(body);if(f.fail.has(body.harness))throw new Error('Auth check unavailable');const v=structuredClone(f.states[body.harness]);const state=v.authState??(v.hasSubscription||v.hasApiKey||v.hasBedrock||v.hasConfiguredUpstream?'connected':'disconnected');if(state==='connected')f.ever.add(body.harness);const result={...v,authState:state,revision:f.revision++,checkedAt:new Date().toISOString(),needsSignIn:state==='disconnected'&&v.binary.installed&&(f.required.has(body.harness)||f.ever.has(body.harness))};if(f.hold&&body.harness==='claude'&&!body.fresh)return new Promise((resolve,reject)=>f.pending.push(()=>f.fail.has(body.harness)?reject(new Error('Auth unavailable')):resolve(result)));return result;}
        export const trpc={harness:{authGet:{queryKey:key}},homeExecutionChoices:{queryKey:()=>['fixture-choices']}};
        export const trpcClient={harness:{authGet:{query:read},authPost:{mutate:read}},claudeAuth:{loginPost:{mutate:async()=>{f.states.claude.hasSubscription=true;return {ok:true,status:{loggedIn:true,authentication:await read({body:{harness:'claude',fresh:true}})}};}}}};
      `,
      '@/hooks/use-activity-buckets': `export const useActivityBuckets=()=>({});`,
      '@/hooks/use-latest-execution': `export const useLatestExecutionId=()=>null;`,
      './rail-status-pills': `import React from 'react';import{StatusPill}from'@/components/dashboard/status-pill';import{Boxes,MessageCircle,CheckCircle}from'lucide-react';export const RailStatusPills=()=> <div className="flex items-center gap-1">{[['Needs you',3,MessageCircle],['Working',4,CheckCircle],['Unread',2,MessageCircle],['Background tasks',6,Boxes]].map(([label,count,Icon])=><StatusPill key={label} label={label} count={count} icon={<Icon/>} accentClass="">{()=>null}</StatusPill>)}</div>;`,
      './create-menu': `import React from 'react';import{Button}from'@/components/system/button';import{Plus}from'lucide-react';export const CreateMenu=()=> <Button aria-label="Create" variant="primary" size="sm" className="flex shrink-0 items-center gap-1" onClick={()=>window.created=true}><Plus/><span className="hud-create-label">Create</span></Button>;`,
      '@/hooks/use-desktop-app':`export const useDesktopApp=()=>true;`,
      '@/lib/client/history-navigation':`export const goBack=()=>{},goForward=()=>{},useHistoryNavigation=()=>({canGoBack:true,canGoForward:true});`,
      '@/hooks/use-work': `export const useWorkRange=start=>({data:{start,dayList:[{stats:{personHours:32,handsOnMinutes:50,agentMinutes:300}}]}});`,
      '@/lib/client/calendar-work':`export const useHudWork=()=>({on:true});`,
      '@/components/calendar/hud-day-button': `import React from 'react';import{Button}from'@/components/system/button';import{Calendar}from'lucide-react';export const HudDayButton=()=> <Button className="flex min-w-0 max-w-full items-center gap-1.5"><Calendar/><span className="truncate">Product discussion with the team</span><span className="shrink-0">in 14m</span></Button>;`,
      '@/hooks/use-runs-stats': `export const useRunsStats=()=>({data:{budgetState:new URLSearchParams(location.search).has('budget')?'warn':'ok',budgetFraction:0.87,budget:50}});`,
      '@/hooks/use-user-state': `
        const off=new URLSearchParams(location.search).has('usage-off');
        export const useUserState=()=>({isSuccess:true,data:{defaultHarness:'claude',usageWarning50:!off,usageWarning80:!off,usageWarning90:!off}});
      `,
      '@/hooks/use-harness-rate-limits': `
        const observedAt=new Date(Date.now()-3600000).toISOString();
        const data={harnesses:[{harness:'claude',name:'Claude Code',observedAt,buckets:[{id:'seven_day',observedAt,usedPercent:97,resetAt:new Date(Date.now()+86400000).toISOString(),owner:{kind:'account'},applicability:{kind:'all_models'}}]}]};
        if(new URLSearchParams(location.search).has('hud'))for(const [harness,name,usedPercent] of [['codex','Codex',64],['antigravity','Antigravity',89]])data.harnesses.push({harness,name,observedAt,buckets:[{id:'seven_day',observedAt,usedPercent,owner:{kind:'account'},applicability:{kind:'all_models'}}]});
        export const useHarnessRateLimits=()=>({data,isPending:false,isError:new URLSearchParams(location.search).has('usage-error'),updating:false});
      `,
      '@/hooks/use-harnesses': `
        import {HARNESS_IDS,HARNESS_REGISTRY} from '@/lib/harness/registry';import{useEffect,useState}from'react';
        const data={harnesses:HARNESS_IDS.map(id=>({...HARNESS_REGISTRY[id],runtime:{binary:{status:'supported',version:'test'}},settings:{updatedAt:'test',enabledModels:[],knownModels:[],defaultModel:null,defaultVariant:null,defaultEffort:null,defaultServiceTier:null}}))};
        const mutation=()=>({isPending:false,mutateAsync:async()=>{}});
        export const useHarnesses=()=>{const [ready,setReady]=useState(!new URLSearchParams(location.search).has('delay'));useEffect(()=>{if(!ready){const timer=setTimeout(()=>setReady(true),500);return()=>clearTimeout(timer)}},[]);return {data:ready?data:undefined,isLoading:!ready}};export const useSaveHarnessModels=mutation;export const useRemoveCustomModel=mutation;export const useAddCustomModel=mutation;
      `,
      '@/hooks/use-harness-models': `export const useRefreshHarnessModels=()=>({isPending:false,mutate(){}}); export const harnessModelsQueryOptions=(harness,options={})=>({queryKey:["fixture-models",harness,options.catalog],enabled:options.enabled,queryFn:async()=>{const result=useHarnessModels(harness,options);return {...result.data,models:result.models,enabledModelIds:result.data?.enabledModelIds??result.models.map(row=>row.id)}}}); export const useHarnessModels=()=>({models:[],isLoading:false,data:{enabledModelIds:[],defaultModel:null,defaultVariant:null,defaultEffort:null,defaultServiceTier:null},refresh:async()=>{}});`,
      '@/components/home/home-context': `export const useOptionalHomeContext=()=>({home:{kind:'personal'},capabilities:{privatePlanning:true,manageSignIns:!new URLSearchParams(location.search).has('read-only')}});`,
      '@/components/home/execution-runtime-context': `export const useExecutionRuntimeScope=()=>({personalControls:true,canConfigureModels:!new URLSearchParams(location.search).has('read-only')});`,
      '@/components/settings/usage-warnings-setting': `export const UsageWarningsSetting=()=>null;`,
      '@/components/spaces/space-selector': `export const SpaceSelector=()=>null;`,
      '@/components/scratchpad/scratchpad-host': `
        import React from 'react';import{IconButton}from'@/components/system/icon-button';import{NotebookPen}from'lucide-react';
        export const DeckBesideButton=()=> <IconButton label="Open deck" size="sm" variant="ghost"><NotebookPen/><span>9</span></IconButton>;
        export const ScratchpadButton=()=> <IconButton label="Scratchpad" size="touch" variant="secondary"><NotebookPen/></IconButton>;
      `,
    };
    const filter = new RegExp(`^(?:${Object.keys(stubs).map(key => key.replace(/[/@-]/g, '\\$&')).join('|')})$`);
    build.onResolve({filter:/^\.\/use-setup-checklist$/},()=>({path:'checklist',namespace:'auth-extra'}));
    build.onResolve({filter:/^\.\/sections\/.*-section$/},args=>({path:args.path,namespace:'auth-extra'}));
    build.onLoad({filter:/.*/,namespace:'auth-extra'},args=>({loader:'tsx',resolveDir:process.cwd(),contents:args.path==='checklist'?'export const useSetupChecklist=()=>({ready:true,showGetStarted:false,doneCount:0,total:0});':args.path.endsWith('/models-section')?`import React from 'react';import{HarnessSettingsPanel}from'@/components/settings/harness-settings-panel';export const ModelsSection=()=> <HarnessSettingsPanel/>;`:'export const GetStartedSection=()=>null,ProfileSection=()=>null,GeneralSection=()=>null,HeartbeatSection=()=>null,VoiceSection=()=>null,SearchSection=()=>null,BrowserSection=()=>null,PluginsSection=()=>null,NotificationsSection=()=>null,DevicesSettingsSection=()=>null,ExternalAiSection=()=>null,ConversationsSection=()=>null,TeamsSection=()=>null,RemotePreviewSection=()=>null,UpdatesSection=()=>null,BackupsSection=()=>null,ThisComputerSection=()=>null,ImportsSection=()=>null;'}));
    build.onResolve({ filter }, args => ({ path: args.path, namespace: 'auth-fixture' }));
    build.onLoad({ filter: /.*/, namespace: 'auth-fixture' }, args => ({ loader: 'tsx', resolveDir: process.cwd(), contents: stubs[args.path] }));
  } }], { css: true });
}, 120_000);

afterAll(async () => { await fixture?.close(); });

async function open(query = '', width = 760) {
  const page = await fixture.browser.newPage({ viewport: { width, height: 760 } });
  await page.clock.install();
  testTimeouts(page, 5000);
  page.on('pageerror', error => { throw error; });
  await page.goto(`${fixture.url}/?${query}`);
  await page.getByRole('button', { name: /^Usage/ }).waitFor();
  if (!query.includes('read-only')&&!query.includes('hidden')) await page.waitForFunction('authFixture.calls.length===5');
  return page;
}

it('keeps connected, uninstalled and failed auth checks out of the warning, regardless of usage failure', async () => {
  for (const query of ['', 'error', 'usage-error', 'read-only&out=claude']) {
    const page = await open(query);
    await page.clock.runFor(100);
    expect(await page.getByRole('button', { name: /^Sign in required/ }).count(), query).toBe(0);
    if (query.includes('read-only')) expect(await page.evaluate('authFixture.calls.length')).toBe(0);
    await page.close();
  }
});

it.each(['light', 'dark'])('opens the signed-out harness directly and clears after signing in (%s)', async theme => {
  const page = await open(`out=claude&theme=${theme}`);
  const warning = page.getByRole('button', { name: 'Sign in required: Claude Code' });
  await warning.waitFor();
  // The saved usage reading stays beside the sign-in warning.
  expect(await page.getByRole('button', { name: /^Usage/ }).innerText()).toContain('97%');
  await page.screenshot({ path: path.join(output, `sign-in-top-bar-${theme}.png`), clip: { x: 0, y: 0, width: 340, height: 60 } });
  await warning.focus();
  await page.keyboard.press('Enter');
  await page.clock.runFor(100);
  const row = page.locator('[data-harness-row="claude"]');
  expect(await row.locator('[data-slot="accordion-trigger"]').getAttribute('aria-expanded')).toBe('true');
  expect(await page.locator('[data-harness-row="codex"] [data-slot="accordion-trigger"]').getAttribute('aria-expanded')).toBe('false');
  await row.getByText('claude login', { exact: true }).waitFor();
  await row.getByRole('button', { name: 'Sign in to Claude Code', exact: true }).waitFor();
  await page.screenshot({ path: path.join(output, `sign-in-recovery-${theme}.png`) });
  await row.getByRole('button', { name: 'Sign in to Claude Code', exact: true }).click();
  await page.getByRole('button', { name: 'Close', exact: true }).click();
  await warning.waitFor({ state: 'hidden' });
  expect(await page.evaluate('authFixture.logins')).toEqual([{ harness: 'claude', action: 'login' }]);
  expect(await page.evaluate('authFixture.calls.some(c=>c.harness==="claude"&&c.fresh===true)')).toBe(true);
  await page.close();
});

it('polls visible auth independently of usage thresholds, pauses while hidden and recovers on return', async () => {
  const page = await open('usage-off');
  await page.evaluate('authFixture.states.claude.hasSubscription=false');
  await page.clock.fastForward(120100);
  const warning = page.getByRole('button', { name: 'Sign in required: Claude Code' });
  await warning.waitFor();
  expect(await page.getByRole('button', { name: 'Usage', exact: true }).count()).toBe(1);
  await page.evaluate("Object.defineProperty(document,'visibilityState',{configurable:true,value:'hidden'});document.dispatchEvent(new Event('visibilitychange',{bubbles:true}))");
  const reads = await page.evaluate('authFixture.calls.length');
  await page.clock.fastForward(240000);
  expect(await page.evaluate('authFixture.calls.length')).toBe(reads);
  await page.evaluate("authFixture.states.claude.hasSubscription=true;Object.defineProperty(document,'visibilityState',{configurable:true,value:'visible'});document.dispatchEvent(new Event('visibilitychange',{bubbles:true}))");
  await page.clock.runFor(50);
  await warning.waitFor({ state: 'hidden' });
  expect(await page.evaluate('authFixture.calls.length')).toBeGreaterThan(reads as number);
  await page.close();
});

it('groups all missing sign-ins and accepts subscription, API key, Bedrock and configured upstream connections', async () => {
  const page = await open('out=claude,codex');
  const warning = page.getByRole('button', { name: 'Sign in required: Codex, Claude Code' });
  await warning.waitFor();
  await page.evaluate(`
    authFixture.states.claude.hasBedrock=true;
    authFixture.states.codex.hasApiKey=true;
    authFixture.states.opencode={binary:{installed:true},hasConfiguredUpstream:true};
    refreshHarnessAuth();
  `);
  await warning.waitFor({ state: 'hidden' });
  await page.close();
});

it('keeps the phone warning touch-sized and Search usable at 360px', async () => {
  const page = await open('phone&out=claude', 360);
  const warning = page.getByRole('button', { name: 'Sign in required: Claude Code' });
  const box = await warning.boundingBox();
  expect(box?.width).toBe(40);
  expect(box?.height).toBe(40);
  const search = await page.getByRole('button', { name: /^Search tasks/ }).boundingBox();
  expect(search!.width).toBeGreaterThan(120);
  const last = await page.getByRole('button', { name: 'Scratchpad', exact: true }).boundingBox();
  expect(last!.x + last!.width).toBeLessThanOrEqual(348);
  await page.screenshot({ path: path.join(output, 'sign-in-phone.png'), clip: { x: 0, y: 0, width: 360, height: 70 } });
  await warning.click();
  expect(await page.locator('[data-harness-row="claude"] [data-slot="accordion-trigger"]').getAttribute('aria-expanded')).toBe('true');
  await page.close();
});

it('does not probe a hidden mount, and shares a check when it becomes visible', async () => {
  const page = await open('hidden&out=claude&chat');
  await page.clock.runFor(200);
  expect(await page.evaluate('authFixture.calls.length')).toBe(0);
  await page.evaluate("Object.defineProperty(document,'visibilityState',{configurable:true,value:'visible'});document.dispatchEvent(new Event('visibilitychange'))");
  await page.clock.runFor(100);
  await page.getByRole('button', { name: 'Sign in required: Claude Code' }).waitFor();
  expect(await page.evaluate('authFixture.calls.filter(c=>c.harness==="claude").length')).toBe(1);
  await page.close();
});

it('keeps an unused installation in Models rather than demanding sign-in', async () => {
  const page = await open('out=claude&unused');
  await page.clock.runFor(100);
  expect(await page.getByRole('button', { name: /^Sign in required/ }).count()).toBe(0);
  await page.close();
});

it('shows unknown consistently after a failed read of a previously disconnected harness', async () => {
  const page = await open('out=claude&chat');
  await page.getByRole('button', { name: 'Sign in required: Claude Code' }).waitFor();
  await page.evaluate("authFixture.fail.add('claude');void refreshHarnessAuth()");
  await page.clock.runFor(100);
  await expect.poll(() => page.locator('[data-chat-auth]').textContent()).toBe('unknown');
  expect(await page.getByRole('button', { name: /^Sign in required/ }).count()).toBe(0);
  await page.close();
});

it.each(['', 'phone&'])('focuses the requested harness after delayed data in the real settings dialog (%s)', async phone => {
  const page = await open(`${phone}out=claude&delay`, phone ? 360 : 900);
  await page.getByRole('button', { name: 'Sign in required: Claude Code' }).click();
  await page.getByRole('dialog').waitFor();
  await page.clock.runFor(700);
  const trigger = page.locator('[data-harness-row="claude"] [data-slot="accordion-trigger"]');
  await expect.poll(() => trigger.evaluate(el => el === document.activeElement)).toBe(true);
  await page.keyboard.press('Tab');
  expect(await page.evaluate('document.activeElement.closest("[data-harness-row]")?.getAttribute("data-harness-row")')).toBe('claude');
  await page.close();
});

it('updates chat and the top bar on a plain window focus after external sign-in', async () => {
  const page = await open('out=claude&chat');
  await page.getByRole('button', { name: 'Sign in required: Claude Code' }).waitFor();
  expect(await page.locator('[data-chat-auth]').textContent()).toBe('disconnected');
  await page.clock.runFor(1500);
  await page.evaluate("authFixture.states.claude.hasSubscription=true;dispatchEvent(new Event('focus'))");
  await page.clock.runFor(100);
  await expect.poll(() => page.locator('[data-chat-auth]').textContent()).toBe('connected');
  expect(await page.getByRole('button', { name: /^Sign in required/ }).count()).toBe(0);
  expect(await page.evaluate('authFixture.calls.some(c=>c.recheckDisconnected===true)')).toBe(true);
  await page.close();
});

it('refreshes on external-login return even while an older signed-out read is pending', async () => {
  const page = await open('out=claude&chat');
  await page.getByRole('button', { name: 'Sign in required: Claude Code' }).waitFor();
  await page.clock.runFor(1500);
  await page.evaluate('authFixture.hold=true;void refreshHarnessAuth()');
  await page.waitForFunction('authFixture.pending.length===1');
  await page.evaluate("authFixture.hold=false;authFixture.states.claude.hasSubscription=true;dispatchEvent(new Event('focus'))");
  await page.clock.runFor(100);
  await expect.poll(() => page.locator('[data-chat-auth]').textContent()).toBe('connected');
  await page.evaluate('authFixture.pending.splice(0).forEach(resolve=>resolve())');
  await page.clock.runFor(100);
  expect(await page.getByRole('button', { name: /^Sign in required/ }).count()).toBe(0);
  await page.close();
});

it('does not discard a successful chat login when an older poll rejects', async () => {
  const page = await open('out=claude&chat');
  await page.evaluate('authFixture.hold=true;void refreshHarnessAuth()');
  await page.waitForFunction('authFixture.pending.length===1');
  await page.getByRole('button', { name: 'Sign in from chat' }).click();
  await expect.poll(() => page.locator('[data-chat-auth]').textContent()).toBe('connected');
  await page.evaluate("authFixture.fail.add('claude');authFixture.pending.splice(0).forEach(release=>release())");
  await page.clock.runFor(100);
  expect(await page.locator('[data-chat-auth]').textContent()).toBe('connected');
  await page.close();
});

it('leaves an unused installation cached across repeated focus events', async () => {
  const page = await open('unused&out=claude');
  for (let i = 0; i < 5; i++) {
    await page.clock.fastForward(2000);
    await page.evaluate("window.dispatchEvent(new Event('focus'))");
    await page.clock.runFor(100);
  }
  expect(await page.evaluate('authFixture.calls.length')).toBe(5);
  await page.close();
});

it.each(['manual', 'desktop', 'chat'])('does not let a delayed signed-out poll undo %s recovery', async recovery => {
  const page = await open('out=claude&chat');
  if (recovery !== 'chat') {
    await page.getByRole('button', { name: 'Sign in required: Claude Code' }).click();
    await page.clock.runFor(100);
  }
  await page.evaluate('authFixture.hold=true;void refreshHarnessAuth()');
  await page.waitForFunction('authFixture.pending.length===1');
  if (recovery === 'chat') await page.getByRole('button', { name: 'Sign in from chat' }).click();
  else {
    const row = page.locator('[data-harness-row="claude"]');
    if (recovery === 'manual') {
      await page.evaluate('authFixture.states.claude.hasSubscription=true');
      await row.getByRole('button', { name: 'Check again', exact: true }).click();
    } else await row.getByRole('button', { name: 'Sign in to Claude Code', exact: true }).click();
    await expect.poll(() => row.innerText()).toContain('Subscription');
    await page.getByRole('button', { name: 'Close', exact: true }).click();
  }
  await expect.poll(() => page.locator('[data-chat-auth]').textContent()).toBe('connected');
  // The chat and the warning hear of it one after the other, not in the same paint.
  await expect.poll(() => page.getByRole('button', { name: /^Sign in required/ }).count()).toBe(0);
  await page.evaluate('authFixture.hold=false;authFixture.pending.splice(0).forEach(resolve=>resolve())');
  await page.clock.runFor(100);
  expect(await page.locator('[data-chat-auth]').textContent()).toBe('connected');
  expect(await page.getByRole('button', { name: /^Sign in required/ }).count()).toBe(0);
  await page.close();
});

for (const width of [800, 832, 900]) for (const budget of [false, true]) {
  it(`keeps Create reachable with Mac chrome, status counts, three usage plans and a sign-in warning (${width}px, budget ${budget})`, async () => {
    const page = await open(`hud&out=cursor${budget ? '&budget' : ''}`, width);
    const warning = page.getByRole('button', { name: 'Sign in required: Cursor' });
    await warning.waitFor();
    const create = page.getByRole('button', { name: 'Create', exact: true });
    const box = await create.boundingBox();
    expect(box!.x + box!.width).toBeLessThanOrEqual(width - 16);
    expect(await create.evaluate(button => {
      const r=button.getBoundingClientRect(), at=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);
      return at===button||button.contains(at);
    })).toBe(true);
    expect(await warning.locator('.harness-sign-in-label').first().isVisible()).toBe(false);
    expect(await page.locator('.usage-hud-badge').first().isVisible()).toBe(false);
    expect(await page.locator('.usage-hud-gauge').evaluate(icon => {
      const sample = document.createElement('span');
      sample.style.color = 'var(--danger)';
      document.body.append(sample);
      const matches = getComputedStyle(icon).color === getComputedStyle(sample).color;
      sample.remove();
      return matches;
    })).toBe(true);
    expect(await page.getByRole('button', { name: /^Usage/ }).getAttribute('aria-label')).toContain('97 percent');
    await create.click();
    expect(await page.evaluate('window.created')).toBe(true);
    await page.screenshot({ path: path.join(output, `sign-in-header-${width}-${budget ? 'budget' : 'normal'}.png`), clip: { x: 0, y: 0, width, height: 64 } });
    await page.close();
  });
}

it.each(['cursor', 'claude,codex,cursor'])('reserves space for calendar and Create as the header expands with %s', async out => {
  const page = await open(`hud&out=${out}&budget`, 1080);
  await page.getByRole('button', { name: /^Sign in required/ }).waitFor();
  for (const width of [768, 800, 832, 900, 1050, 1060, 1080, 1100, 1120, 1160, 1280, 1320, 1440, 1600]) {
    await page.setViewportSize({ width, height: 760 });
    if ([800, 1080, 1440].includes(width)) {
      await page.screenshot({ path: path.join(output, `header-${out.split(',').length}-${width}.png`), clip: { x: 0, y: 0, width, height: 52 } });
    }
    const problems = await page.locator('.top-hud-row').evaluate(row => {
      const bounds = row.getBoundingClientRect();
      let right = bounds.left;
      const issues = [];
      for (const button of row.querySelectorAll('button')) {
        const box = button.getBoundingClientRect();
        if (box.width === 0) continue;
        if (box.left < right - 1 || box.right > bounds.right + 1 || button.scrollWidth > button.clientWidth + 1) {
          issues.push(button.getAttribute('aria-label') ?? button.textContent);
        }
        right = box.right;
      }
      return issues;
    });
    expect(problems, `At ${width} px`).toEqual([]);
  }
  await page.close();
});
