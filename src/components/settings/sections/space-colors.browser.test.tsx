/**
 * Picking colors in a real browser: My Ri's and a personal pick for each team
 * in My Ri's Settings, and the team's own color in its Team settings. The
 * real hooks run against an in-page fake of the server.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import type { Page } from 'playwright-core';
import { browserFixture } from '@/test/fixtures/browser-fixture';
import { testTimeouts } from '@/test/fixtures/browser-timeouts';

const shots = process.env.RI_ARTIFACT_SCREENSHOTS ?? path.join(os.tmpdir(), 'ri-space-colors');

let fixture: Awaited<ReturnType<typeof browserFixture>>;
beforeAll(async () => {
  fs.mkdirSync(shots, { recursive: true });
  fixture = await browserFixture(`
    import React from 'react';import {createRoot} from 'react-dom/client';
    import {QueryClient,QueryClientProvider} from '@tanstack/react-query';
    import {Toaster} from 'sonner';
    import {TipProvider} from '@/components/ui/tip';
    import {SpaceColors} from '@/components/settings/sections/space-colors';
    import {TeamColor} from '@/components/team/team-color';
    import {useConnectedTeams} from '@/components/spaces/space-selector';
    const q=new URLSearchParams(location.search);
    document.documentElement.classList.toggle('dark',q.get('theme')==='dark');
    function Settings(){const teams=useConnectedTeams();return teams.data?<SpaceColors teams={teams.data}/>:null;}
    createRoot(document.getElementById('root')).render(<QueryClientProvider client={new QueryClient({defaultOptions:{queries:{retry:false},mutations:{retry:false}}})}><TipProvider><div style={{padding:16,maxWidth:640}}>{q.get('view')==='team'?<TeamColor/>:<Settings/>}</div><Toaster/></TipProvider></QueryClientProvider>);
  `, [{ name: 'space-colors-state', setup(build) {
    const server = `
      const q=new URLSearchParams(location.search);const team=q.get('view')==='team';
      export const state=window.colorServer??={calls:[],
        home:{home:{id:team?'team-1':'my-ri',kind:team?'team':'personal',name:team?'Acme':'Trey',color:q.get('own')||null},viewer:{id:'local',name:'Trey',role:'personal'},capabilities:{administerMembers:q.get('owner')!=='0',privatePlanning:!team}},
        teams:[{id:'team-1',name:'Acme',url:'https://acme.example',memberId:'m',memberName:'Trey',role:'member',status:'active',connectedAt:'',lastSyncedAt:null,lastError:null,lastErrorAt:null,teamColor:q.get('theirs')||null,colorOverride:q.get('override')||null}]};
      export const later=value=>new Promise((resolve,reject)=>setTimeout(()=>q.get('fail')==='1'?reject(new Error('Ri is offline')):resolve(value),150));`;
    const stubs: Record<string, string> = {
      '@/test/color-server': server,
      '@/lib/trpc/client': `
        import {state,later} from '@/test/color-server';
        export const trpc={homeContext:{queryKey:()=>[['homeContext'],{type:'query'}]}};
        export const trpcClient={
          setHomeColor:{mutate:async({color})=>{state.calls.push(['home',color]);const saved=await later({color});state.home={...state.home,home:{...state.home.home,color}};return saved;}},
          spaces:{setColor:{mutate:async({id,color})=>{state.calls.push(['team',id,color]);await later(null);state.teams=state.teams.map(t=>t.id===id?{...t,colorOverride:color}:t);return state.teams.find(t=>t.id===id);}}}};`,
      '@/components/home/home-context': `
        import {useQuery} from '@tanstack/react-query';import {state} from '@/test/color-server';
        export function useOptionalHomeContext(){return useQuery({queryKey:[['homeContext'],{type:'query'}],queryFn:async()=>structuredClone(state.home)}).data;}
        export function useHomeContext(){return useOptionalHomeContext()??state.home;}
        export const useHomeStorageScope=()=>null;`,
      '@/lib/spaces/my-ri-client': `import {state} from '@/test/color-server';export const myRiClient={spaces:{list:{query:async()=>structuredClone(state.teams)},identity:{query:async()=>({logoFileName:null})},personalContext:{query:async()=>structuredClone(state.home)}}};`,
      '@/lib/spaces/client-cache': `export const teamConnectionsKey=()=>['teams'];export const teamIdentityKey=id=>['identity',id];export const myRiContextKey=()=>['my-ri'];`,
      '@/lib/spaces/document': `export const currentSpaceId=()=>null;export const spacePath=id=>'/space/'+id;export const spaceApiBase=id=>'/space/'+id+'/api';export const spacePlaceKey=id=>'place:'+id;`,
      '@/lib/home/navigation': 'export const restoredHomeNavigation=()=>null;',
      '@/hooks/use-user-state': 'export const useCoordinatorIdentity=()=>({imageUrl:null});',
      '@/lib/api/client': 'export const apiErrorText=error=>error instanceof Error?error.message:String(error);',
    };
    const filter = new RegExp(`^(?:${Object.keys(stubs).map(key => key.replace(/[/@-]/g, '\\$&')).join('|')})$`);
    build.onResolve({ filter }, args => ({ path: args.path, namespace: 'space-colors-state' }));
    build.onLoad({ filter: /.*/, namespace: 'space-colors-state' }, args => ({ loader: 'js', contents: stubs[args.path], resolveDir: process.cwd() }));
  } }], { css: true });
}, 120_000);
afterAll(async () => { await fixture?.close(); });

async function open(params: Record<string, string>, width = 640, theme = 'light'): Promise<Page> {
  const page = await fixture.browser.newPage({ viewport: { width, height: 360 } });
  testTimeouts(page, 3000);
  page.on('pageerror', error => { throw error; });
  await page.goto(`${fixture.url}/?${new URLSearchParams({ theme, ...params })}`);
  return page;
}

const group = (page: Page, name: string) => page.getByRole('radiogroup', { name });
const checked = (page: Page, name: string) => group(page, name).locator('[aria-checked="true"]').getAttribute('aria-label');
const markOf = (page: Page, name: string) => page.getByRole('listitem').filter({ hasText: name }).locator('[data-space-color]');

it("lists My Ri and each team, following the team's color until this person picks", async () => {
  for (const [width, theme] of [[640, 'light'], [640, 'dark'], [360, 'light']] as const) {
    const page = await open({ theirs: '#e8664f', own: '#8b6cf0' }, width, theme);
    try {
      await group(page, 'Color for Acme').waitFor();
      expect(await checked(page, 'Color for My Ri')).toBe('Violet');
      expect(await checked(page, 'Color for Acme')).toBe("The team's color, Coral");
      expect(await markOf(page, 'Acme').getAttribute('data-space-color')).toBe('#e8664f');
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await page.screenshot({ path: path.join(shots, `settings-${width}-${theme}.png`), fullPage: true });
    } finally { await page.close(); }
  }
});

it("saves a personal pick for a team, shows it at once, and goes back to the team's", async () => {
  const page = await open({ theirs: '#e8664f' });
  try {
    await group(page, 'Color for Acme').getByRole('radio', { name: 'Blue' }).click();
    // Shown before the save returns (the fake server takes 150 ms).
    await expect.poll(() => checked(page, 'Color for Acme'), { timeout: 120 }).toBe('Blue');
    expect(await markOf(page, 'Acme').getAttribute('data-space-color')).toBe('#4f7cf0');
    await expect.poll(() => page.evaluate(() => (window as unknown as { colorServer: { teams: { colorOverride: string | null }[] } }).colorServer.teams[0]!.colorOverride)).toBe('#4f7cf0');
    await group(page, 'Color for Acme').getByRole('radio', { name: "The team's color, Coral" }).click();
    await expect.poll(() => markOf(page, 'Acme').getAttribute('data-space-color')).toBe('#e8664f');
    // My Ri's own color, then back to the plain mark.
    await group(page, 'Color for My Ri').getByRole('radio', { name: 'Green' }).click();
    await expect.poll(() => markOf(page, 'My Ri').getAttribute('data-space-color'), { timeout: 120 }).toBe('#2fb67c');
    await group(page, 'Color for My Ri').getByRole('radio', { name: 'No color' }).click();
    await expect.poll(() => markOf(page, 'My Ri').count()).toBe(0);
    expect(await page.evaluate(() => (window as unknown as { colorServer: { calls: unknown[] } }).colorServer.calls)).toEqual([
      ['team', 'team-1', '#4f7cf0'], ['team', 'team-1', null], ['home', '#2fb67c'], ['home', null],
    ]);
  } finally { await page.close(); }
});

it("puts a pick back and says so when it isn't saved", async () => {
  const page = await open({ theirs: '#e8664f', own: '#8b6cf0', fail: '1' });
  try {
    await group(page, 'Color for My Ri').getByRole('radio', { name: 'Teal' }).click();
    await expect.poll(() => checked(page, 'Color for My Ri'), { timeout: 120 }).toBe('Teal');
    await page.getByText('Could not save the color').waitFor();
    expect(await checked(page, 'Color for My Ri')).toBe('Violet');
    await group(page, 'Color for Acme').getByRole('radio', { name: 'Pink' }).click();
    await expect.poll(() => checked(page, 'Color for Acme')).toBe("The team's color, Coral");
  } finally { await page.close(); }
});

it("lets a team's owner pick its color, and shows members the team's mark only", async () => {
  let page = await open({ view: 'team', own: '' });
  try {
    await group(page, 'Team color').getByRole('radio', { name: 'Amber' }).click();
    expect(await page.locator('[data-space-color]').getAttribute('data-space-color')).toBe('#f2a93b');
    await expect.poll(() => page.evaluate(() => (window as unknown as { colorServer: { home: { home: { color: string | null } } } }).colorServer.home.home.color)).toBe('#f2a93b');
    await page.screenshot({ path: path.join(shots, 'team-owner.png') });
  } finally { await page.close(); }
  page = await open({ view: 'team', own: '#22b5c9', owner: '0' });
  try {
    await page.getByText('Team color').waitFor();
    expect(await page.getByRole('radiogroup').count()).toBe(0);
    expect(await page.locator('[data-space-color]').getAttribute('data-space-color')).toBe('#22b5c9');
  } finally { await page.close(); }
});
