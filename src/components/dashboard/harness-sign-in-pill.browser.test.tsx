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
    import {MobileTopBar} from '@/components/mobile/mobile-top-bar';
    import {HarnessSettingsPanel} from '@/components/settings/harness-settings-panel';
    import {useSettingsStore} from '@/components/settings/settings-store';
    import {TipProvider} from '@/components/ui/tip';
    const q=new URLSearchParams(location.search);
    document.documentElement.classList.toggle('dark',q.get('theme')!=='light');
    const client=new QueryClient({defaultOptions:{queries:{retry:false},mutations:{retry:false}}});
    window.refreshHarnessAuth=()=>client.invalidateQueries({queryKey:['fixture-auth']});
    window.riDesktop={setupHarness:async input=>{authFixture.logins.push(input);authFixture.states[input.harness].hasSubscription=true;}};
    function App(){
      const settings=useSettingsStore();
      return <TipProvider>
        {q.has('phone')?<MobileTopBar/>:<header className="flex h-10 items-center gap-2 border-b border-border px-4"><HarnessSignInPill/><RateLimitsPill/></header>}
        {settings.open&&<main className="mx-auto max-w-lg p-4"><HarnessSettingsPanel/></main>}
      </TipProvider>;
    }
    createRoot(document.getElementById('root')).render(<QueryClientProvider client={client}><App/></QueryClientProvider>);
  `, [{ name: 'auth-fixture', setup(build) {
    const stubs: Record<string, string> = {
      '@/lib/trpc/client': `
        import {HARNESS_IDS} from '@/lib/harness/registry';
        const q=new URLSearchParams(location.search), out=(q.get('out')??'').split(',');
        const f=window.authFixture={calls:[],logins:[],fail:new Set(q.has('error')?['claude']:[]),states:Object.fromEntries(HARNESS_IDS.map(h=>[h,{binary:{installed:h==='claude'||h==='codex'},hasSubscription:!out.includes(h)}]))};
        const key=({body:{harness}})=>['fixture-auth',harness];
        export const trpc={harness:{authGet:{queryKey:key}},homeExecutionChoices:{queryKey:()=>['fixture-choices']}};
        export const trpcClient={harness:{authPost:{mutate:async({body})=>{f.calls.push(body);if(f.fail.has(body.harness))throw new Error('Auth check unavailable');return structuredClone(f.states[body.harness]);}}}};
      `,
      '@/hooks/use-user-state': `
        const off=new URLSearchParams(location.search).has('usage-off');
        export const useUserState=()=>({isSuccess:true,data:{defaultHarness:'claude',usageWarning50:!off,usageWarning80:!off,usageWarning90:!off}});
      `,
      '@/hooks/use-harness-rate-limits': `
        const observedAt=new Date(Date.now()-3600000).toISOString();
        const data={harnesses:[{harness:'claude',name:'Claude Code',observedAt,buckets:[{id:'seven_day',observedAt,usedPercent:97,resetAt:new Date(Date.now()+86400000).toISOString(),owner:{kind:'account'},applicability:{kind:'all_models'}}]}]};
        export const useHarnessRateLimits=()=>({data,isPending:false,isError:new URLSearchParams(location.search).has('usage-error'),updating:false});
      `,
      '@/hooks/use-harnesses': `
        import {HARNESS_IDS,HARNESS_REGISTRY} from '@/lib/harness/registry';
        const data={harnesses:HARNESS_IDS.map(id=>({...HARNESS_REGISTRY[id],runtime:{binary:{status:'supported',version:'test'}},settings:{updatedAt:'test',enabledModels:[],knownModels:[],defaultModel:null,defaultVariant:null,defaultEffort:null,defaultServiceTier:null}}))};
        const mutation=()=>({isPending:false,mutateAsync:async()=>{}});
        export const useHarnesses=()=>({data,isLoading:false});export const useSaveHarnessModels=mutation;export const useRemoveCustomModel=mutation;export const useAddCustomModel=mutation;
      `,
      '@/hooks/use-harness-models': `export const useHarnessModels=()=>({models:[],isLoading:false,data:{enabledModelIds:[],defaultModel:null,defaultVariant:null,defaultEffort:null,defaultServiceTier:null},refresh:async()=>{}});`,
      '@/components/home/home-context': `export const useOptionalHomeContext=()=>({home:{kind:'personal'},capabilities:{privatePlanning:true,manageSignIns:!new URLSearchParams(location.search).has('read-only')}});`,
      '@/components/home/execution-runtime-context': `export const useExecutionRuntimeScope=()=>({personalControls:true,canConfigureModels:!new URLSearchParams(location.search).has('read-only')});`,
      '@/components/settings/usage-warnings-setting': `export const UsageWarningsSetting=()=>null;`,
      '@/components/spaces/space-selector': `export const SpaceSelector=()=>null;`,
      '@/components/scratchpad/scratchpad-host': `
        import React from 'react';import{IconButton}from'@/components/system/icon-button';import{NotebookPen}from'lucide-react';
        export const ScratchpadButton=()=> <IconButton label="Scratchpad" size="touch" variant="secondary"><NotebookPen/></IconButton>;
      `,
    };
    const filter = new RegExp(`^(?:${Object.keys(stubs).map(key => key.replace(/[/@-]/g, '\\$&')).join('|')})$`);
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
  if (!query.includes('read-only')) await page.waitForFunction('authFixture.calls.length===5');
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
  const row = page.locator('[data-harness-row="claude"]');
  expect(await row.locator('[data-slot="accordion-trigger"]').getAttribute('aria-expanded')).toBe('true');
  expect(await page.locator('[data-harness-row="codex"] [data-slot="accordion-trigger"]').getAttribute('aria-expanded')).toBe('false');
  await row.getByText('claude login', { exact: true }).waitFor();
  await row.getByRole('button', { name: 'Sign in to Claude Code', exact: true }).waitFor();
  await page.screenshot({ path: path.join(output, `sign-in-recovery-${theme}.png`), clip: { x: 130, y: 50, width: 500, height: 430 } });
  await row.getByRole('button', { name: 'Sign in to Claude Code', exact: true }).click();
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
    authFixture.states.claude.hasApiKey=true;
    authFixture.states.codex.hasBedrock=true;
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
