/** Settings, General, Interface in a real browser, with the Home's answers played here (src/service/interface.test.ts has the real ones). */
import { afterAll, beforeAll, expect, it } from 'vitest';
import type { Page } from 'playwright-core';
import { browserFixture } from '@/test/fixtures/browser-fixture';
import { BROWSER_SETUP_MS, testTimeouts } from '@/test/fixtures/browser-timeouts';

const OWN = 'own-0123456789ab';
let fixture: Awaited<ReturnType<typeof browserFixture>>;
beforeAll(async () => {
  fixture = await browserFixture(`
    import React from 'react';import {createRoot} from 'react-dom/client';
    import {QueryClient,QueryClientProvider} from '@tanstack/react-query';
    import {Toaster} from '@/components/ui/sonner';
    import {TipProvider} from '@/components/ui/tip';
    import {InterfaceSetting} from '@/components/settings/interface-setting';
    import {openSettings} from '@/components/settings/settings-store';
    import {registerAppChatComposer} from '@/lib/client/app-chat-intent';
    registerAppChatComposer('main',text=>{document.title=text;});
    if(location.search.includes('settings'))openSettings('general');
    createRoot(document.getElementById('root')).render(<QueryClientProvider client={new QueryClient()}><TipProvider><InterfaceSetting/><Toaster/></TipProvider></QueryClientProvider>);
  `, [], { css: true });
}, BROWSER_SETUP_MS);
afterAll(async () => { await fixture?.close(); });

/** The section for someone with one version of their own, and what the browser asked for. */
async function open(refuses = false, address = '/notes?id=1'): Promise<{ page: Page; asked: string[]; loads: () => number }> {
  const page = testTimeouts(await fixture.browser.newPage({ viewport: { width: 390, height: 844 } }), 10_000);
  const asked: string[] = [];
  let loads = 0;
  page.on('load', () => { loads += 1; });
  await page.route('**/api/trpc/interfaces.*', route => {
    const name = /interfaces\.(\w+)/.exec(route.request().url())![1];
    if (name !== 'list') asked.push(`${name} ${route.request().postData()}`);
    return route.fulfill({ json: { result: { data: name === 'list' ? { own: [{ id: OWN, name: 'my-ri', folder: `/home/me/${'a-long-folder-name/'.repeat(6)}my-ri`, about: 'Live. Changes show as they’re saved.' }] } : {} } } });
  });
  await page.route('**/interface', route => {
    const use = new URLSearchParams(route.request().postData()!).get('use')!;
    asked.push(`use ${use}`);
    return refuses ? route.fulfill({ status: 403 }) : route.fulfill({ status: 303, headers: { Location: '/', 'Set-Cookie': `ri_interface=${use}; Path=/` } });
  });
  await page.goto(`${fixture.url}${address}`);
  await page.getByText('my-ri', { exact: true }).waitFor();
  return { page, asked, loads: () => loads };
}
const row = (page: Page, name: string) => page.getByRole('listitem').filter({ has: page.getByText(name, { exact: true }) });

it('changes the interface and comes back to the same page', async () => {
  const { page, asked, loads } = await open();
  try {
    await row(page, 'Standard').getByText('In use').waitFor();
    // Long folders stay inside a phone's screen.
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
    await page.getByRole('button', { name: 'Use my-ri' }).click();
    await row(page, 'my-ri').getByText('In use').waitFor();
    expect(asked).toEqual([`use ${OWN}`]);
    expect(loads()).toBe(2);
    expect(page.url()).toBe(`${fixture.url}/notes?id=1`);
  } finally { await page.close(); }
});

it('says when it couldn’t change, and removes a version', async () => {
  const { page, asked, loads } = await open(true);
  try {
    await page.getByRole('button', { name: 'Use my-ri' }).click();
    await page.getByText('Ri couldn’t change the interface. Try again.').waitFor();
    await row(page, 'Standard').getByText('In use').waitFor();
    await page.getByRole('button', { name: 'Remove my-ri' }).click();
    await expect.poll(() => asked).toEqual([`use ${OWN}`, `remove ${JSON.stringify({ id: OWN })}`]);
    expect(loads()).toBe(1);
  } finally { await page.close(); }
});

it('puts the request for a new version in the main chat’s message box, unsent', async () => {
  const { page, asked } = await open(false, '/notes?id=1&settings=general');
  try {
    await page.route('**/api/trpc/coordinatorChat.list*', route => route.fulfill({ json: { result: { data: { session: { id: 'main' } } } } }));
    await page.getByRole('button', { name: 'Make your own version' }).click();
    await expect.poll(() => page.title()).toMatch(/^Make me my own version of Ri’s screens .*`pnpm interface:dev`.* What I want to change first:$/);
    expect(asked).toEqual([]);
    // Settings has closed, and the address no longer opens it.
    expect(page.url()).toBe(`${fixture.url}/notes?id=1`);
  } finally { await page.close(); }
});
