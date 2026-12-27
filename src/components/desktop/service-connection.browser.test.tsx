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
    createRoot(document.getElementById('root')).render(<QueryClientProvider client={new QueryClient()}><TipProvider><aside style={{width:240,padding:8}}><RailUpdateRow collapsed={false}/></aside><ServiceConnection/><Toaster position="bottom-left"/></TipProvider></QueryClientProvider>);
  `, [{ name: 'update-card-home', setup(build) {
    const stubs: Record<string, string> = {
      '@/lib/trpc/client': `
        const q=new URLSearchParams(location.search);
        const home=window.home={calls:[],update:{format:1,phase:'waiting',changedAt:'',configured:true,busy:false,waitingLong:false,policy:null,origin:{source:'published'},approved:true,automatic:true,reason:'2 chats, 3 background tasks',
          release:{version:'0.2.0',runtime:{id:'a'.repeat(64)},notes:'Chats that ended in a lot of background work open on their messages again.\\nEmail drafts keep their spacing.'}}};
        const later=ms=>new Promise(resolve=>setTimeout(resolve,ms));
        export const trpcClient={service:{
          list:{query:async()=>structuredClone({phase:'running',version:'0.1.0',canManage:true,canUseUpdates:true,platform:'darwin',update:home.update})},
          touchPost:{mutate:async()=>({})},
          updatePost:{mutate:async({body:{action}})=>{home.calls.push(action);await later(${HOME_MS});
            if(q.get('refuse'))throw new Error('The update has already started');
            home.update=action==='later'?{...home.update,heldUntil:new Date(Date.now()+3600000).toISOString()}:{...home.update,automatic:false,now:true,reason:'Getting ready to update'};
            const answer=structuredClone(home.update);
            if(action==='apply')setTimeout(()=>{home.update={...home.update,reason:'2 chats, 3 background tasks'};},200);
            return {update:answer};}}}};`,
      '@/lib/api/client': `export const api={get:async()=>({release:{build:'one'},apiProtocols:[1,2,3,4,5,6,7,8,9]})};export const apiErrorText=error=>error.message;`,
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

it('hides on Not now at once, and says so beside the chats', async () => {
  const page = await open();
  try {
    await shot(page, 'ready');
    expect(await seenAfterPressing(page, 'Not now')).toBeNull();
    expect(await page.locator('aside').textContent()).toContain('You asked to update later');
    await page.waitForTimeout(HOME_MS + 500);
    expect(await card(page).count()).toBe(0);
    expect(await calls(page)).toEqual(['later']);
  } finally { await page.close(); }
}, 30_000);

it('changes on Update now at once, then says what it waits for', async () => {
  for (const [name, params, width] of [['wide', {}, 900], ['dark', { theme: 'dark' }, 900], ['phone', {}, 360]] as const) {
    const page = await open(params, width);
    try {
      expect(await seenAfterPressing(page, 'Update now')).toContain('Updating to Ri 0.2.0');
      await shot(page, `asked-${name}`);
      await card(page).getByText('Waiting for 2 chats, 3 background tasks to finish').waitFor();
      await shot(page, `waiting-${name}`);
      const box = (await card(page).boundingBox())!;
      for (const button of await card(page).getByRole('button').all()) {
        const { x, width: wide } = (await button.boundingBox())!;
        expect(x).toBeGreaterThanOrEqual(box.x);
        expect(x + wide).toBeLessThanOrEqual(box.x + box.width);
      }
      expect(await seenAfterPressing(page, 'Update now and end them')).toContain('Updating to Ri 0.2.0');
      expect(await calls(page)).toEqual(['apply', 'apply-now']);
    } finally { await page.close(); }
  }
}, 60_000);

it('never ends a chat, however often someone presses where Update now was', async () => {
  for (const width of [900, 360]) {
    const page = await open({}, width);
    try {
      const spot = (await card(page).getByRole('button', { name: 'Update now' }).boundingBox())!;
      await page.mouse.click(spot.x + 2, spot.y + spot.height / 2);
      // Once it says what it waits for, the button that ends chats is on the card too.
      await card(page).getByRole('button', { name: 'Update now and end them' }).waitFor();
      for (const across of [2, spot.width / 2, spot.width - 2]) await page.mouse.click(spot.x + across, spot.y + spot.height / 2);
      expect(await card(page).count()).toBe(0);
      expect(await calls(page)).toEqual(['apply']);
    } finally { await page.close(); }
  }
}, 60_000);

it('comes back with the reason when the Home refuses', async () => {
  const page = await open({ refuse: '1' });
  try {
    expect(await seenAfterPressing(page, 'Not now')).toBeNull();
    await page.getByText('The update has already started').waitFor();
    expect(await card(page).textContent()).toContain('Ri 0.2.0 is ready to update');
    await shot(page, 'refused');
  } finally { await page.close(); }
}, 30_000);
