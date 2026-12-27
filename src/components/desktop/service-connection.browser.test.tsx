/**
 * The update card in a real browser, on a Home that takes three seconds to
 * answer. Every press shows on the spot, and pressing again and again where
 * Update now was never ends a running chat.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import type { Page } from 'playwright-core';
import { browserFixture } from '@/test/fixtures/browser-fixture';
import { testTimeouts } from '@/test/fixtures/browser-timeouts';

const shots = process.env.RI_ARTIFACT_SCREENSHOTS ?? path.join(os.tmpdir(), 'ri-update-card');
const HOME_MS = 3000;

let fixture: Awaited<ReturnType<typeof browserFixture>>;
beforeAll(async () => {
  fs.mkdirSync(shots, { recursive: true });
  fixture = await browserFixture(`
    import React from 'react';import {createRoot} from 'react-dom/client';
    import {QueryClient,QueryClientProvider} from '@tanstack/react-query';
    import {Toaster} from 'sonner';
    import {TipProvider} from '@/components/ui/tip';
    import {ServiceConnection} from '@/components/desktop/service-connection';
    import {RailUpdateRow} from '@/components/workspaces/rail-update-row';
    const q=new URLSearchParams(location.search);
    document.documentElement.classList.toggle('dark',q.get('theme')==='dark');
    const client=window.client=new QueryClient();
    createRoot(document.getElementById('root')).render(<QueryClientProvider client={client}><TipProvider><aside style={{width:240,padding:8}}><RailUpdateRow collapsed={false}/></aside><ServiceConnection/><Toaster position="bottom-left"/></TipProvider></QueryClientProvider>);
  `, [{ name: 'update-card-home', setup(build) {
    const stubs: Record<string, string> = {
      '@/lib/trpc/client': `
        const q=new URLSearchParams(location.search);
        const home=window.home={calls:[],work:q.get('idle')?[]:['2 chats','3 background tasks'],update:{format:1,phase:'waiting',changedAt:'',configured:true,busy:false,waitingLong:false,policy:null,origin:{source:'published'},approved:true,automatic:true,reason:'2 chats, 3 background tasks',
          release:{version:'0.2.0',runtime:{id:'a'.repeat(64)},notes:'Chats that ended in a lot of background work open on their messages again.\\nEmail drafts keep their spacing.'}}};
        if(q.get('idle'))home.update.reason='a quiet moment';
        const later=ms=>new Promise(resolve=>setTimeout(resolve,ms));
        export const trpcClient={service:{
          list:{query:async()=>structuredClone({phase:'running',version:'0.1.0',canManage:true,canUseUpdates:true,platform:'darwin',update:home.update})},
          holdingGet:{query:async()=>({work:home.work,chats:[]})},
          touchPost:{mutate:async()=>({})},
          updatePost:{mutate:async({body:{action}})=>{home.calls.push(action);await later(${HOME_MS});
            if(q.get('refuse'))throw new Error('The update has already started');
            home.update={...home.update,automatic:false,now:action!=='when-idle',reason:action==='when-idle'?'a quiet moment':'Getting ready to update'};
            const answer=structuredClone(home.update);
            if(action==='apply')setTimeout(()=>{home.update={...home.update,reason:'2 chats, 3 background tasks'};},200);
            return {update:answer};}}}};`,
      '@/lib/api/client': `export const api={get:async()=>({release:{build:'one'},apiProtocols:[1,2,3,4,5,6,7,8,9]})};export const apiErrorText=error=>error.message;`,
      '@/components/home/use-personal-services': 'export const usePersonalServices=()=>true;',
      '@/lib/client/version-reload': 'export const reloadVersion=async()=>{};',
      '@/lib/releases/api-contract': `export const API_PROTOCOL=1;export const apiCompatibilityIssue=()=>null;`,
    };
    const filter = new RegExp(`^(?:${Object.keys(stubs).map(key => key.replace(/[/@-]/g, '\\$&')).join('|')})$`);
    build.onResolve({ filter }, args => ({ path: args.path, namespace: 'update-card-home' }));
    build.onLoad({ filter: /.*/, namespace: 'update-card-home' }, args => ({ loader: 'js', contents: stubs[args.path], resolveDir: process.cwd() }));
  } }], { css: true });
}, 120_000);
afterAll(async () => { await fixture?.close(); });

async function open(params: Record<string, string> = {}, width = 900): Promise<Page> {
  const page = await fixture.browser.newPage({ viewport: { width, height: 420 } });
  testTimeouts(page, 8000);
  page.on('pageerror', error => { throw error; });
  await page.goto(`${fixture.url}/?${new URLSearchParams(params)}`);
  await card(page).getByRole('button', { name: 'Update now' }).waitFor();
  return page;
}
const card = (page: Page) => page.locator('[data-corner-card]');
const calls = (page: Page) => page.evaluate(() => (window as unknown as { home: { calls: string[] } }).home.calls);
const shot = (page: Page, name: string) => page.screenshot({ path: path.join(shots, `${name}.png`), animations: 'disabled' });
/** Presses, and reads the card two frames later: what a person sees at once. */
const seenAfterPressing = (page: Page, name: string) => page.evaluate(async label => {
  const button = [...document.querySelectorAll<HTMLElement>('[data-corner-card] button')].find(element => element.textContent === label)!;
  button.click();
  await new Promise(resolve => setTimeout(resolve, 50));
  return document.querySelector('[data-corner-card]')?.textContent ?? null;
}, name);

/** The card's buttons are inside it, on one line. */
async function fits(page: Page) {
  const box = (await card(page).boundingBox())!;
  const tops = new Set<number>();
  for (const button of await card(page).locator('.mt-4 button').all()) {
    const { x, y, width } = (await button.boundingBox())!;
    expect(x).toBeGreaterThanOrEqual(box.x);
    expect(x + width).toBeLessThanOrEqual(box.x + box.width);
    tops.add(Math.round(y));
  }
  expect(tops.size).toBe(1);
}
const looks = [['wide', {}, 900], ['dark', { theme: 'dark' }, 900], ['phone', {}, 360]] as const;

it('goes away on Update when idle at once, and says what it waits for beside the chats', async () => {
  const page = await open();
  try {
    expect(await seenAfterPressing(page, 'Update when idle')).toBeNull();
    expect(await page.locator('aside').textContent()).toContain('Waiting for a quiet moment');
    await shot(page, 'when-idle');
    await page.waitForTimeout(HOME_MS + 500);
    expect(await card(page).count()).toBe(0);
    expect(await calls(page)).toEqual(['when-idle']);
  } finally { await page.close(); }
}, 30_000);

it('says at once what Update now would end, then that it was heard', async () => {
  for (const [name, params, width] of looks) {
    const page = await open(params, width);
    try {
      await fits(page);
      await shot(page, `ready-${name}`);
      expect(await seenAfterPressing(page, 'Update now')).toContain('This ends 2 chats and 3 background tasks. Chats pick up where they left off after the update.');
      expect(await calls(page)).toEqual([]);
      await fits(page);
      await shot(page, `confirm-${name}`);
      expect(await seenAfterPressing(page, 'End them and update')).toContain('Updating to Ri 0.2.0');
      await shot(page, `asked-${name}`);
      expect(await calls(page)).toEqual(['apply-now']);
    } finally { await page.close(); }
  }
}, 60_000);

it('updates on the first press when nothing runs, and offers to end a chat that started meanwhile', async () => {
  const page = await open({ idle: '1' });
  try {
    expect(await seenAfterPressing(page, 'Update now')).toContain('Updating to Ri 0.2.0');
    await card(page).getByText('Waiting for 2 chats, 3 background tasks to finish').waitFor();
    await fits(page);
    await shot(page, 'waiting');
    expect(await seenAfterPressing(page, 'End them and update')).toContain('Updating to Ri 0.2.0');
    expect(await calls(page)).toEqual(['apply', 'apply-now']);
  } finally { await page.close(); }
}, 30_000);

it('asks only about the work running when Update now was pressed', async () => {
  const page = await open();
  /** Coming back to the window asks the Home what runs, ahead of the next check. */
  const runs = async (work: string[]) => {
    await page.evaluate(work => {
      (window as unknown as { home: { work: string[] } }).home.work = work;
      window.dispatchEvent(new Event('visibilitychange'));
    }, work);
    await page.waitForFunction(work => (window as unknown as { client: { getQueryData(key: string[]): { work: string[] } } }).client
      .getQueryData(['local-service', 'holding']).work.join() === work, work.join());
    await page.waitForTimeout(250);
  };
  try {
    expect(await seenAfterPressing(page, 'Update now')).toContain('End running work and update?');
    await runs([]);
    expect(await card(page).textContent()).toContain('Ri 0.2.0 is ready to update');
    await runs(['1 chat']);
    expect(await card(page).textContent()).toContain('Ri 0.2.0 is ready to update');
    expect(await seenAfterPressing(page, 'Update now')).toContain('This ends 1 chat.');
    expect(await calls(page)).toEqual([]);
  } finally { await page.close(); }
}, 30_000);

it('never ends a chat, however often someone presses where Update now is', async () => {
  for (const width of [900, 360]) for (const params of [{}, { idle: '1' }] as Record<string, string>[]) {
    const page = await open(params, width);
    try {
      const spot = (await card(page).getByRole('button', { name: 'Update now' }).boundingBox())!;
      for (const across of [2, spot.width / 2, spot.width - 2]) for (let press = 0; press < 3; press++) await page.mouse.click(spot.x + across, spot.y + spot.height / 2);
      if (params.idle) {
        // The button that ends chats comes up once it says what it waits for.
        await page.waitForTimeout(HOME_MS + 1500);
        for (const across of [2, spot.width / 2, spot.width - 2]) await page.mouse.click(spot.x + across, spot.y + spot.height / 2);
      }
      expect(await calls(page)).not.toContain('apply-now');
    } finally { await page.close(); }
  }
}, 60_000);

it('comes back with the reason when the Home refuses', async () => {
  const page = await open({ refuse: '1' });
  try {
    expect(await seenAfterPressing(page, 'Update when idle')).toBeNull();
    await page.getByText('The update has already started').waitFor();
    expect(await card(page).textContent()).toContain('Ri 0.2.0 is ready to update');
    await shot(page, 'refused');
  } finally { await page.close(); }
}, 30_000);
