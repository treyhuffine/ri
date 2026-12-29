/**
 * Signing a browser in with a pairing link, on the real page in a real
 * browser. The Home is played here: a code works once, as it does there
 * (src/lib/devices/pairing.test.ts), so a second use of one shows up as a
 * refusal instead of passing unnoticed.
 */
import { afterAll, beforeAll, expect, it } from 'vitest';
import type { Page } from 'playwright-core';
import { browserFixture } from '@/test/fixtures/browser-fixture';
import { BROWSER_SETUP_MS, testTimeouts } from '@/test/fixtures/browser-timeouts';
import { AUTH_TOKEN_STORAGE_KEY } from '@/lib/api/client';

let fixture: Awaited<ReturnType<typeof browserFixture>>;
beforeAll(async () => {
  // In StrictMode, which runs the page's effects twice, as development does.
  fixture = await browserFixture(`
    import React from 'react';import {createRoot} from 'react-dom/client';
    import {TipProvider} from './src/components/ui/tip';
    import {ApiClient} from './src/lib/api/client';
    import PairPage from './src/app/pair/page';
    window.askWithoutKey=()=>new ApiClient().get('/api/refused').catch(()=>{});
    const root=document.getElementById('root');
    if(location.pathname==='/pair')createRoot(root).render(<React.StrictMode><TipProvider><PairPage/></TipProvider></React.StrictMode>);
    else root.textContent='Ri is open';
  `, [], { css: true });
}, BROWSER_SETUP_MS);
afterAll(async () => { await fixture?.close(); });

interface Home {
  /** Codes that still work, and the key each gives. */
  codes: Record<string, string>;
  redeemed: string[];
  offline?: boolean;
}

async function browser(home: Home, signedInWith?: string): Promise<Page> {
  const context = await fixture.browser.newContext({ viewport: { width: 390, height: 844 } });
  if (signedInWith) await context.addInitScript(([name, key]) => localStorage.setItem(name!, key!), [AUTH_TOKEN_STORAGE_KEY, signedInWith]);
  const page = testTimeouts(await context.newPage(), 10_000);
  await page.route('**/api/**', route => route.fulfill({ status: 401, json: { error: 'unauthorized' } }));
  await page.route('**/api/session', route => route.fulfill({ status: 200, json: { ok: true } }));
  await page.route('**/api/devices/pair', route => {
    if (home.offline) return route.abort();
    const { code } = route.request().postDataJSON() as { code: string };
    home.redeemed.push(code);
    const token = home.codes[code];
    delete home.codes[code];
    return token
      ? route.fulfill({ status: 201, json: { token, device: { id: 'phone', name: 'My phone', kind: 'phone' } } })
      : route.fulfill({ status: 410, json: { error: 'used', message: 'That pairing link was already used. Make a new one.' } });
  });
  return page;
}
const storedKey = (page: Page) => page.evaluate(name => localStorage.getItem(name), AUTH_TOKEN_STORAGE_KEY);
const opened = (page: Page) => page.getByText('Ri is open').waitFor();
const box = (page: Page) => page.getByRole('textbox', { name: 'Pairing link or code' });

it('signs in from an opened link at once, using it once, and leaves no code in the address or history', async () => {
  const home: Home = { codes: { rg_first: 'ri_live_phone' }, redeemed: [] };
  const page = await browser(home);
  try {
    await page.goto(`${fixture.url}/pair#pair=rg_first`);
    await opened(page);
    expect(home.redeemed).toEqual(['rg_first']);
    expect(await storedKey(page)).toBe('ri_live_phone');
    expect(page.url()).toBe(`${fixture.url}/`);
    await page.goBack().catch(() => null);
    expect(page.url()).not.toContain('rg_first');
  } finally { await page.context().close(); }
});

it('says a link was already used, and takes a new one pasted whole or as its code', async () => {
  for (const paste of [`${'https://ri.example'}/pair#pair=rg_second`, 'rg_second']) {
    const home: Home = { codes: { rg_second: 'ri_live_second' }, redeemed: [] };
    const page = await browser(home);
    try {
      await page.goto(`${fixture.url}/pair#pair=rg_old`);
      await page.getByText('That pairing link was already used. Make a new one.').waitFor();
      expect(new URL(page.url()).hash).toBe('');
      expect(await storedKey(page)).toBeNull();
      await box(page).fill(paste);
      await page.getByRole('button', { name: 'Connect' }).click();
      await opened(page);
      expect(home.redeemed).toEqual(['rg_old', 'rg_second']);
      expect(await storedKey(page)).toBe('ri_live_second');
    } finally { await page.context().close(); }
  }
});

it('opens Ri when the used link is opened again in a browser that is already signed in', async () => {
  const page = await browser({ codes: {}, redeemed: [] }, 'ri_live_mine');
  try {
    await page.goto(`${fixture.url}/pair#pair=rg_old`);
    await opened(page);
    expect(await storedKey(page)).toBe('ri_live_mine');
  } finally { await page.context().close(); }
});

it('uses a link opened in a tab already on this page', async () => {
  const home: Home = { codes: { rg_later: 'ri_live_later' }, redeemed: [] };
  const page = await browser(home);
  try {
    await page.goto(`${fixture.url}/pair`);
    await box(page).waitFor();
    await page.evaluate(() => { location.hash = '#pair=rg_later'; });
    await opened(page);
    expect(await storedKey(page)).toBe('ri_live_later');
  } finally { await page.context().close(); }
});

it('keeps the code to try again when Ri was not reached', async () => {
  const home: Home = { codes: { rg_patient: 'ri_live_patient' }, redeemed: [], offline: true };
  const page = await browser(home);
  try {
    await page.goto(`${fixture.url}/pair#pair=rg_patient`);
    await page.getByRole('alert').filter({ hasText: "Couldn't reach Ri" }).waitFor();
    expect(await box(page).inputValue()).toBe('rg_patient');
    home.offline = false;
    await page.getByRole('button', { name: 'Connect' }).click();
    await opened(page);
    expect(await storedKey(page)).toBe('ri_live_patient');
  } finally { await page.context().close(); }
});

it('keeps the key it was just given when a request made before it is refused', async () => {
  const page = await browser({ codes: {}, redeemed: [] }, 'ri_live_new');
  try {
    await page.goto(`${fixture.url}/pair`);
    await box(page).waitFor();
    await page.evaluate(() => (window as unknown as { askWithoutKey(): Promise<void> }).askWithoutKey());
    expect(await storedKey(page)).toBe('ri_live_new');
    expect(new URL(page.url()).pathname).toBe('/pair');
  } finally { await page.context().close(); }
});

it('says so when what was pasted is neither a link nor a code', async () => {
  const home: Home = { codes: {}, redeemed: [] };
  const page = await browser(home);
  try {
    await page.goto(`${fixture.url}/pair`);
    await box(page).fill('hello');
    await page.keyboard.press('Enter');
    await page.getByText("That isn't a pairing link or code.").waitFor();
    expect(home.redeemed).toEqual([]);
  } finally { await page.context().close(); }
});
