/**
 * Settings, Backups in a real browser: the status line, the places backups
 * go with each one's result, adding folders and cloud storage, removing a
 * place, backing up now, the recovery key, a check and showing a backup in
 * the file manager. The real section runs against an in-page fake of the
 * backups router.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import type { Page } from 'playwright-core';
import { browserFixture } from '@/test/fixtures/browser-fixture';
import { testTimeouts } from '@/test/fixtures/browser-timeouts';

const shots = process.env.RI_ARTIFACT_SCREENSHOTS ?? path.join(os.tmpdir(), 'ri-backups-section');

let fixture: Awaited<ReturnType<typeof browserFixture>>;
beforeAll(async () => {
  fs.mkdirSync(shots, { recursive: true });
  fixture = await browserFixture(`
    import React from 'react';import {createRoot} from 'react-dom/client';
    import {QueryClient,QueryClientProvider} from '@tanstack/react-query';
    import {Toaster} from 'sonner';
    import {TipProvider} from '@/components/ui/tip';
    import {BackupsSection} from '@/components/settings/sections/backups-section';
    const q=new URLSearchParams(location.search);
    document.documentElement.classList.toggle('dark',q.get('theme')==='dark');
    createRoot(document.getElementById('root')).render(<QueryClientProvider client={new QueryClient({defaultOptions:{queries:{retry:false},mutations:{retry:false}}})}><TipProvider><div data-settings-scroll style={{padding:16,maxWidth:680}}><BackupsSection/></div><Toaster/></TipProvider></QueryClientProvider>);
  `, [{ name: 'backups-state', setup(build) {
    const server = `
      const q=new URLSearchParams(location.search);
      const HOME='/Users/me/ri-backups', ICLOUD='/Users/me/Library/Mobile Documents/com~apple~CloudDocs/Ri Backups';
      // Days from today, so "yesterday" and "tomorrow" read the same whenever this runs.
      const day=(d,h,m)=>{const t=new Date();t.setDate(t.getDate()+d);t.setHours(h,m,0,0);return t.toISOString();};
      const backup=(dir,name,created,bytes,check=null)=>({name,dir:dir+'/'+name,homeId:'h',root:'/Users/me/ri',createdAt:created,totalBytes:bytes,keyId:'k',check});
      const place=(id,kind,label,location,patch={})=>({id,kind,label,location,isThisComputer:id==='this-computer',offComputer:id!=='this-computer',keep:7,ownKeep:false,lastAttempt:null,lastSuccess:null,backups:[],...patch});
      const has=q.get('backups')==='1', partial=q.get('partial')==='1';
      const ok=(id,label)=>({id,label,ok:true});
      const done={startedAt:day(-1,3,30),finishedAt:day(-1,3,34),ok:true,by:'schedule',bytes:5.2*1024**3,seconds:240,name:'ri-20261207-033000',places:[ok('this-computer','This computer'),ok('a1','iCloud Drive')]};
      const missed={startedAt:day(0,3,30),finishedAt:day(0,3,35),ok:false,by:'schedule',bytes:5.2*1024**3,seconds:300,name:'ri-20261208-033000',
        error:"Saved to iCloud Drive, but not to Backup Drive (Can't reach /Volumes/Backup Drive. If it's a drive, connect it.)",
        places:[ok('a1','iCloud Drive'),{id:'d1',label:'Backup Drive',ok:false,error:"Can't reach /Volumes/Backup Drive. If it's a drive, connect it."}]};
      const saved=(id)=>({lastAttempt:{at:day(-1,3,34),ok:true},lastSuccess:{at:day(-1,3,34),name:'ri-20261207-033000'}});
      const places=has?[
        place('this-computer','folder','This computer',HOME,{...saved(),backups:[backup(HOME,'ri-20261207-033000',day(-1,3,30),5.2*1024**3),backup(HOME,'ri-20261206-033000',day(-2,3,30),5.1*1024**3,{at:day(-2,9,0),ok:true,problems:[]})]}),
        place('a1','folder','iCloud Drive',ICLOUD,{...saved(),backups:[backup(ICLOUD,'ri-20261207-033000',day(-1,3,30),5.2*1024**3)]}),
      ]:partial?[
        place('a1','folder','iCloud Drive',ICLOUD,{lastAttempt:{at:day(0,3,35),ok:true},lastSuccess:{at:day(0,3,35),name:'ri-20261208-033000'}}),
        place('d1','folder','Backup Drive','/Volumes/Backup Drive/Ri Backups',{lastAttempt:{at:day(0,3,35),ok:false,error:"Can't reach /Volumes/Backup Drive. If it's a drive, connect it."}}),
      ]:[place('this-computer','folder','This computer',HOME)];
      if(q.get('cloud')==='1')places.push(place('c9','cloud','Backblaze','b2:my-ri-backups',{...saved(),backups:[backup('b2:my-ri-backups','ri-20261207-033000',day(-1,3,30),5.2*1024**3)]}));
      const rclone=q.get('rclone')==='none'?{installed:false,remotes:[]}:q.get('rclone')==='empty'?{installed:true,remotes:[]}:{installed:true,remotes:['b2:','mini:']};
      export const state=window.backupServer??={calls:[],key:'ABCD-EFGH-IJKL-MNOP-QRST-UVWX-YZ23-4567-ABCD-EFGH-IJKL-MNOP-QRST',
        places:q.get('problem')==='1'
          ?{suggestions:[{kind:'this-computer',label:'This computer',path:HOME,offComputer:false}],rclone,problem:"Ri couldn't look for drives and cloud folders here. It didn't answer within 20 seconds. If a drive isn't answering, disconnect it and try again."}
          :{suggestions:[{kind:'this-computer',label:'This computer',path:HOME,offComputer:false},{kind:'icloud',label:'iCloud Drive',path:ICLOUD,offComputer:true},{kind:'drive',label:'Backup Drive',path:'/Volumes/Backup Drive/Ri Backups',offComputer:true}],rclone},
        overview:{places,homeFolder:null,onlyThisComputer:!places.some(p=>p.offComputer),placeChosen:has||partial,keep:7,running:null,lastAttempt:has?done:partial?missed:null,lastSuccess:has?done:null,failingSince:partial?missed.startedAt:null,nextAt:day(1,3,30),enabled:true}};
      export const settle=()=>{state.overview.onlyThisComputer=!state.overview.places.some(p=>p.offComputer);};
      export const newPlace=place;
      export const later=(ms=120)=>new Promise(resolve=>setTimeout(resolve,ms));`;
    const stubs: Record<string, string> = {
      '@/test/backup-server': server,
      '@/lib/trpc/client': `
        import {state,later,settle,newPlace} from '@/test/backup-server';
        const options=(name,fn)=>(input,o={})=>({queryKey:[['backups',name],{type:'query'}],queryFn:fn,...o});
        const view=()=>structuredClone(state.overview);
        const refuse=message=>{throw new Error(message);};
        export const trpc={backups:{
          overview:{queryKey:()=>[['backups','overview'],{type:'query'}],queryOptions:options('overview',async()=>view())},
          places:{queryOptions:options('places',async()=>structuredClone(state.places))},
          recoveryKey:{queryOptions:options('recoveryKey',async()=>{state.calls.push(['recoveryKey']);return {key:state.key};})}}};
        export const trpcClient={backups:{
          addFolder:{mutate:async({folder,label})=>{state.calls.push(['addFolder',folder]);await later();
            if(folder&&!folder.startsWith('/'))refuse('Give the full path to a folder.');
            if(folder&&folder.startsWith('/Volumes/Gone'))refuse("/Volumes/Gone doesn't exist. If it's a drive, connect it first.");
            const known=state.places.suggestions.find(s=>s.path===folder);
            const p=folder===null?newPlace('this-computer','folder','This computer','/Users/me/ri-backups'):newPlace('f'+state.overview.places.length,'folder',label??known?.label??folder.split('/').pop(),folder);
            state.overview.places.push(p);state.overview.placeChosen=true;settle();return view();}},
          addCloud:{mutate:async({remote,label})=>{state.calls.push(['addCloud',remote,label??null]);await later();
            state.overview.places.push(newPlace('c'+state.overview.places.length,'cloud',label??remote,remote));state.overview.placeChosen=true;settle();return view();}},
          removePlace:{mutate:async({id})=>{state.calls.push(['removePlace',id]);await later();
            if(state.overview.places.length===1)refuse('Backups need somewhere to go. Add another place before removing this one.');
            state.overview.places=state.overview.places.filter(p=>p.id!==id);state.overview.placeChosen=true;settle();return view();}},
          confirmPlaces:{mutate:async()=>{state.calls.push(['confirmPlaces']);state.overview.placeChosen=true;return view();}},
          setKeep:{mutate:async({keep})=>{state.calls.push(['setKeep',keep]);Object.assign(state.overview,{keep});for(const p of state.overview.places)if(!p.ownKeep)p.keep=keep;return view();}},
          setPlaceKeep:{mutate:async({id,keep})=>{state.calls.push(['setPlaceKeep',id,keep]);const p=state.overview.places.find(p=>p.id===id);
            Object.assign(p,keep===null?{keep:state.overview.keep,ownKeep:false}:{keep,ownKeep:true});return view();}},
          backUpNow:{mutate:async()=>{state.calls.push(['backUpNow']);const started=new Date().toISOString();
            state.overview.running={pid:1,startedAt:started,kind:'backup',by:'person'};
            setTimeout(()=>{const placesRun=state.overview.places.map(p=>({id:p.id,label:p.label,ok:true}));
              const run={startedAt:started,finishedAt:new Date().toISOString(),ok:true,by:'person',bytes:5.3*1024**3,seconds:2,name:'ri-20261208-100000',places:placesRun};
              Object.assign(state.overview,{running:null,lastAttempt:run,lastSuccess:run});
              for(const p of state.overview.places){p.lastAttempt={at:run.finishedAt,ok:true};p.lastSuccess={at:run.finishedAt,name:run.name};
                p.backups.unshift({name:run.name,dir:p.location+'/'+run.name,homeId:'h',root:'/Users/me/ri',createdAt:started,totalBytes:5.3*1024**3,keyId:'k',check:null});}},600);
            return {started:true};}},
          check:{mutate:async({placeId,name})=>{state.calls.push(['check',placeId,name]);state.overview.running={pid:1,startedAt:new Date().toISOString(),kind:'check',by:'person',target:placeId+'/'+name};
            setTimeout(()=>{state.overview.running=null;const b=state.overview.places.find(p=>p.id===placeId).backups.find(b=>b.name===name);b.check={at:new Date().toISOString(),ok:true,problems:[]};},600);return {started:true};}},
          reveal:{mutate:async(input,opts)=>{state.calls.push(['reveal',input.placeId,input.name??null,opts?.context?.headers?.['x-ri-host']??null]);return {ok:true};}}}};`,
      '@/lib/api/client': 'export const apiErrorText=error=>error instanceof Error?error.message:String(error);',
      '@/lib/api/fs': "export const clientIsHost=()=>new URLSearchParams(location.search).get('host')!=='0';",
    };
    const filter = new RegExp(`^(?:${Object.keys(stubs).map(key => key.replace(/[/@-]/g, '\\$&')).join('|')})$`);
    build.onResolve({ filter }, args => ({ path: args.path, namespace: 'backups-state' }));
    build.onLoad({ filter: /.*/, namespace: 'backups-state' }, args => ({ loader: 'js', contents: stubs[args.path], resolveDir: process.cwd() }));
  } }], { css: true });
}, 120_000);
afterAll(async () => { await fixture?.close(); });

async function open(params: Record<string, string> = {}, width = 680, theme = 'light'): Promise<Page> {
  const page = await fixture.browser.newPage({ viewport: { width, height: 900 } });
  testTimeouts(page, 3000);
  page.on('pageerror', error => { throw error; });
  // Headless Chromium has no clipboard to grant, so keep what's copied.
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (text: string) => { (window as unknown as { copied: string }).copied = text; } } });
  });
  await page.goto(`${fixture.url}/?${new URLSearchParams({ theme, ...params })}`);
  await page.getByRole('list', { name: 'Where backups go' }).waitFor();
  return page;
}

type Server = { calls: unknown[][]; overview: { placeChosen: boolean; places: { id: string; label: string }[] } };
const server = (page: Page) => page.evaluate(() => (window as unknown as { backupServer: Server }).backupServer);
const statusLine = (page: Page) => page.getByRole('status').first().textContent();
const places = (page: Page) => page.getByRole('list', { name: 'Where backups go' }).locator(':scope > li');
const row = (page: Page, label: string) => page.getByRole('list', { name: 'Where backups go' }).getByRole('listitem', { name: label, exact: true });
const addPlace = (page: Page) => page.getByRole('group', { name: 'Add a place' });
const REVEAL = /^(Reveal in Finder|Show in Files|Show in Explorer)$/;

it('says plainly that backups on this computer die with it, and fits light, dark and narrow', async () => {
  for (const [width, theme] of [[680, 'light'], [680, 'dark'], [360, 'light']] as const) {
    const page = await open({}, width, theme);
    try {
      expect(await statusLine(page)).toMatch(/^No backups yet\. The first one runs .*, or back up now\.$/);
      await page.getByText('Your backups stay on this computer. If its disk dies, they go with it.').waitFor();
      expect(await places(page).count()).toBe(1);
      expect(await row(page, 'This computer').textContent()).toContain("on this computer's own disk");
      await page.getByRole('button', { name: 'Add a place' }).click();
      await addPlace(page).getByRole('radio', { name: /Cloud storage/ }).waitFor();
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await page.screenshot({ path: path.join(shots, `default-${width}-${theme}.png`), fullPage: true });
    } finally { await page.close(); }
  }
});

it('lists every place with its own result, and the top line names them all', async () => {
  for (const [width, theme] of [[680, 'light'], [680, 'dark'], [360, 'light']] as const) {
    const page = await open({ backups: '1' }, width, theme);
    try {
      expect(await statusLine(page)).toMatch(/^Last backup yesterday at 3:34.*, 5\.2 GB, saved to this computer and iCloud Drive\.$/);
      expect(await places(page).count()).toBe(2);
      expect(await row(page, 'This computer').textContent()).toMatch(/Saved yesterday at 3:34.*\. 2 backups here\./);
      expect(await row(page, 'iCloud Drive').textContent()).toMatch(/Saved yesterday at 3:34.*\. 1 backup here\./);
      // Somewhere off this computer, so no warning.
      expect(await page.getByText('Your backups stay on this computer.').count()).toBe(0);
      await row(page, 'iCloud Drive').getByRole('button', { name: 'Show 1 backup' }).click();
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await page.screenshot({ path: path.join(shots, `places-${width}-${theme}.png`), fullPage: true });
    } finally { await page.close(); }
  }
});

it('says which place a backup missed, on top and on that place', async () => {
  const page = await open({ partial: '1' });
  try {
    expect(await statusLine(page)).toMatch(/^The last backup today at 3:35.* reached iCloud Drive, but not Backup Drive\. Ri tries again tomorrow at 3:30/);
    expect(await row(page, 'iCloud Drive').textContent()).toMatch(/Saved today at 3:35/);
    expect(await row(page, 'Backup Drive').textContent()).toMatch(/Missed today at 3:35.*\. Can't reach \/Volumes\/Backup Drive\. If it's a drive, connect it\./);
    await page.screenshot({ path: path.join(shots, 'partial.png'), fullPage: true });
  } finally { await page.close(); }
});

it('adds a place it offers, keeps the one already there, and only offers what is not added', async () => {
  const page = await open();
  try {
    await page.getByRole('button', { name: 'Add a place' }).click();
    // This computer is already a place, so it isn't offered again.
    expect(await addPlace(page).getByRole('radio').allTextContents()).toEqual([
      expect.stringContaining('iCloud Drive'), expect.stringContaining('Backup Drive'), expect.stringContaining('Another folder'), expect.stringContaining('Cloud storage'),
    ]);
    await addPlace(page).getByRole('radio', { name: /Backup Drive/ }).click();
    await page.getByText('Backups go to Backup Drive too').waitFor();
    expect(await places(page).count()).toBe(2);
    await row(page, 'Backup Drive').waitFor();
    expect(await addPlace(page).count()).toBe(0);
    expect(await page.getByText('Your backups stay on this computer.').count()).toBe(0);
    expect((await server(page)).calls).toEqual([['addFolder', '/Volumes/Backup Drive/Ri Backups']]);
  } finally { await page.close(); }
});

it('counts keeping them on this computer as a choice', async () => {
  const page = await open();
  try {
    await page.getByRole('button', { name: 'Keep them on this computer' }).click();
    await expect.poll(async () => (await server(page)).overview.placeChosen).toBe(true);
    await page.getByText('Your backups stay on this computer.').waitFor();
    await page.getByRole('button', { name: 'Keep them on this computer' }).waitFor({ state: 'detached' });
    expect((await server(page)).calls).toEqual([['confirmPlaces']]);
  } finally { await page.close(); }
});

it("adds another folder, and shows why a folder won't do", async () => {
  const page = await open();
  try {
    await page.getByRole('button', { name: 'Add a place' }).click();
    await addPlace(page).getByRole('radio', { name: /Another folder/ }).click();
    const folder = page.getByRole('textbox', { name: 'Folder' });
    await folder.fill('/Volumes/Gone/Ri Backups');
    await addPlace(page).getByRole('button', { name: 'Add', exact: true }).click();
    await page.getByText("/Volumes/Gone doesn't exist. If it's a drive, connect it first.").waitFor();
    await folder.fill('/Volumes/NAS/Ri Backups');
    await addPlace(page).getByRole('button', { name: 'Add', exact: true }).click();
    await page.getByText('Backups go to /Volumes/NAS/Ri Backups too').waitFor();
    await row(page, 'Ri Backups').waitFor();
    expect((await server(page)).calls).toEqual([['addFolder', '/Volumes/Gone/Ri Backups'], ['addFolder', '/Volumes/NAS/Ri Backups']]);
  } finally { await page.close(); }
});

it('adds cloud storage that rclone has set up, as many as you like', async () => {
  const page = await open({ backups: '1' });
  try {
    await page.getByRole('button', { name: 'Add a place' }).click();
    await addPlace(page).getByRole('radio', { name: /Cloud storage/ }).click();
    expect(await page.getByRole('link', { name: 'Send backups to cloud storage' }).getAttribute('href')).toBe('https://ri.app/docs/guides/cloud-backups');
    await page.getByRole('textbox', { name: 'Bucket or folder' }).fill('my-ri-backups');
    await page.getByRole('textbox', { name: 'Name (optional)' }).fill('Backblaze');
    await page.screenshot({ path: path.join(shots, 'cloud-form.png'), fullPage: true });
    await addPlace(page).getByRole('button', { name: 'Add', exact: true }).click();
    await page.getByText('Backups go to Backblaze too').waitFor();
    expect(await row(page, 'Backblaze').textContent()).toContain('b2:my-ri-backups');

    // A second one, on another remote.
    await page.getByRole('button', { name: 'Add a place' }).click();
    await addPlace(page).getByRole('radio', { name: /Cloud storage/ }).click();
    await page.getByRole('combobox', { name: 'Storage' }).click();
    await page.getByRole('option', { name: 'mini:' }).click();
    await page.getByRole('textbox', { name: 'Bucket or folder' }).fill('Ri Backups');
    await addPlace(page).getByRole('button', { name: 'Add', exact: true }).click();
    await row(page, 'mini:Ri Backups').waitFor();
    expect(await places(page).count()).toBe(4);
    expect((await server(page)).calls).toEqual([['addCloud', 'b2:my-ri-backups', 'Backblaze'], ['addCloud', 'mini:Ri Backups', null]]);
  } finally { await page.close(); }
});

it('points to the guide when rclone is missing or has no storage yet', async () => {
  for (const rclone of ['none', 'empty']) {
    const page = await open({ rclone });
    try {
      await page.getByRole('button', { name: 'Add a place' }).click();
      await addPlace(page).getByRole('radio', { name: /Cloud storage/ }).click();
      await page.getByText(rclone === 'none' ? "Cloud storage goes through rclone, a free tool that isn't on this computer yet." : 'rclone is here but has no storage set up yet.').waitFor();
      expect(await page.getByRole('link', { name: 'Send backups to cloud storage' }).getAttribute('href')).toBe('https://ri.app/docs/guides/cloud-backups');
      expect(await page.getByRole('textbox', { name: 'Bucket or folder' }).count()).toBe(0);
    } finally { await page.close(); }
  }
});

it('removes a place, but never the last one', async () => {
  const page = await open({ backups: '1' });
  try {
    await row(page, 'iCloud Drive').getByRole('button', { name: 'Remove iCloud Drive' }).click();
    await page.getByText('Backups no longer go to iCloud Drive. The ones already there stay.').waitFor();
    expect(await places(page).count()).toBe(1);
    // Only this computer is left, so the warning is back and Remove explains why it's off.
    await page.getByText('Your backups stay on this computer.').waitFor();
    const remove = row(page, 'This computer').getByRole('button', { name: 'Remove This computer' });
    expect(await remove.isDisabled()).toBe(true);
    const box = (await remove.boundingBox())!;
    await page.mouse.move(box.x - 40, box.y - 40);
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 8 });
    await page.getByRole('tooltip').filter({ hasText: 'Backups need somewhere to go. Add another place first.' }).waitFor();
    expect((await server(page)).calls).toEqual([['removePlace', 'a1']]);
  } finally { await page.close(); }
});

it('backs up now to every place, follows the run, and lists the new backup in each', async () => {
  const page = await open({ backups: '1' });
  try {
    await page.getByRole('button', { name: 'Back up now' }).click();
    await expect.poll(() => statusLine(page)).toMatch(/^(Starting a backup|Backing up now)\.$/);
    expect(await page.getByRole('button', { name: 'Backing up…' }).isDisabled()).toBe(true);
    await expect.poll(() => statusLine(page), { timeout: 8000 }).toMatch(/^Last backup today at .*, 5\.3 GB, saved to this computer and iCloud Drive\.$/);
    expect(await row(page, 'This computer').textContent()).toMatch(/Saved today at .*\. 3 backups here\./);
    expect(await row(page, 'iCloud Drive').textContent()).toMatch(/Saved today at .*\. 2 backups here\./);
    expect(await page.getByRole('button', { name: 'Back up now' }).isEnabled()).toBe(true);
  } finally { await page.close(); }
});

it("checks a folder's backup and says it would restore", async () => {
  const page = await open({ backups: '1' });
  try {
    await row(page, 'This computer').getByRole('button', { name: 'Show 2 backups' }).click();
    const list = page.getByRole('list', { name: 'Backups in This computer' });
    const newest = list.getByRole('listitem').first();
    await newest.getByRole('button', { name: 'Check' }).click();
    await expect.poll(() => newest.textContent(), { timeout: 8000 }).toMatch(/Checked today at .*, it would restore/);
    // The older one was checked before.
    expect(await list.getByRole('listitem').nth(1).textContent()).toMatch(/Checked \w+, \w+ \d+ at 9:00/);
    expect((await server(page)).calls).toEqual([['check', 'this-computer', 'ri-20261207-033000']]);
  } finally { await page.close(); }
});

it('lists cloud backups without Check, since checking reads a backup back in full', async () => {
  const page = await open({ backups: '1', cloud: '1' });
  try {
    expect(await row(page, 'Backblaze').textContent()).toMatch(/b2:my-ri-backups.*Saved yesterday at 3:34.*\. 1 backup here\./);
    await row(page, 'Backblaze').getByRole('button', { name: 'Show 1 backup' }).click();
    await page.getByText('Checking reads a whole backup back, so it works on folders.', { exact: false }).waitFor();
    expect(await page.getByRole('list', { name: 'Backups in Backblaze' }).getByRole('button').count()).toBe(0);
    expect(await row(page, 'Backblaze').getByRole('button', { name: REVEAL }).count()).toBe(0);
  } finally { await page.close(); }
});

it('keeps the recovery key hidden until asked, and copies it', async () => {
  const page = await open();
  try {
    expect((await server(page)).calls).toEqual([]);
    expect(await page.getByText('ABCD-EFGH').count()).toBe(0);
    await page.getByRole('button', { name: 'Show' }).click();
    await page.getByText('ABCD-EFGH-IJKL-MNOP-QRST-UVWX-YZ23-4567-ABCD-EFGH-IJKL-MNOP-QRST').waitFor();
    await page.getByRole('button', { name: 'Copy' }).click();
    await page.getByText('Recovery key copied').waitFor();
    expect(await page.evaluate(() => (window as unknown as { copied: string }).copied)).toBe('ABCD-EFGH-IJKL-MNOP-QRST-UVWX-YZ23-4567-ABCD-EFGH-IJKL-MNOP-QRST');
    await page.getByRole('button', { name: 'Hide' }).click();
    expect(await page.getByText('ABCD-EFGH').count()).toBe(0);
  } finally { await page.close(); }
});

it('keeps how many each place holds', async () => {
  const page = await open();
  try {
    await page.getByRole('combobox', { name: 'Keep', exact: true }).click();
    await page.getByRole('option', { name: '14 backups' }).click();
    await expect.poll(async () => (await server(page)).calls).toEqual([['setKeep', 14]]);
    expect(await page.getByText('each place removes its oldest past this many', { exact: false }).count()).toBe(1);
  } finally { await page.close(); }
});

it("says when it couldn't look for drives, and still offers another folder and cloud storage", async () => {
  const page = await open({ problem: '1', backups: '1' });
  try {
    await page.getByRole('button', { name: 'Add a place' }).click();
    await page.getByText("Ri couldn't look for drives and cloud folders here.", { exact: false }).waitFor();
    expect(await page.getByText('Another folder', { exact: true }).count()).toBe(1);
    expect(await page.getByText('Cloud storage', { exact: true }).count()).toBe(1);
  } finally { await page.close(); }
});

it('lets one place keep its own number, and go back to the others', async () => {
  const page = await open({ backups: '1' });
  try {
    const icloud = page.getByRole('combobox', { name: 'How many backups iCloud Drive keeps' });
    expect(await icloud.textContent()).toContain('7, like the others');
    await icloud.click();
    await page.getByRole('option', { name: '3 here' }).click();
    await expect.poll(async () => (await server(page)).calls).toEqual([['setPlaceKeep', 'a1', 3]]);
    await expect.poll(async () => icloud.textContent()).toContain('3 here');
    // The others follow the shared number, and iCloud keeps its own.
    await page.getByRole('combobox', { name: 'Keep', exact: true }).click();
    await page.getByRole('option', { name: '14 backups' }).click();
    await expect.poll(async () => page.getByRole('combobox', { name: 'How many backups This computer keeps' }).textContent()).toContain('14, like the others');
    expect(await icloud.textContent()).toContain('3 here');
    await icloud.click();
    await page.getByRole('option', { name: '14, like the others' }).click();
    await expect.poll(async () => (await server(page)).calls.at(-1)).toEqual(['setPlaceKeep', 'a1', null]);
  } finally { await page.close(); }
});

it('shows folders and their backups in the file manager only on the computer running Ri', async () => {
  let page = await open({ backups: '1' });
  try {
    await row(page, 'iCloud Drive').getByRole('button', { name: REVEAL }).click();
    await row(page, 'This computer').getByRole('button', { name: 'Show 2 backups' }).click();
    await page.getByRole('list', { name: 'Backups in This computer' }).getByRole('listitem').first().getByRole('button', { name: REVEAL }).click();
    await expect.poll(async () => (await server(page)).calls).toEqual([['reveal', 'a1', null, '1'], ['reveal', 'this-computer', 'ri-20261207-033000', '1']]);
  } finally { await page.close(); }
  page = await open({ backups: '1', host: '0' });
  try {
    expect(await page.getByRole('button', { name: REVEAL }).count()).toBe(0);
  } finally { await page.close(); }
});
