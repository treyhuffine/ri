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
    import PairPage from './src/interface/pages/pair';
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
  /** Keys Ri accepts. */
  keys?: string[];
}

async function browser(home: Home, signedInWith?: string): Promise<Page> {
  const context = await fixture.browser.newContext({ viewport: { width: 390, height: 844 } });
  if (signedInWith) await context.addInitScript(([name, key]) => localStorage.setItem(name!, key!), [AUTH_TOKEN_STORAGE_KEY, signedInWith]);
  const page = testTimeouts(await context.newPage(), 10_000);
  await page.route('**/api/**', route => route.fulfill({ status: 401, json: { error: 'unauthorized' } }));
  await page.route('**/api/session', route => route.fulfill({ status: 200, json: { ok: true } }));
  await page.route('**/api/trpc/userState.list**', route => {
    if (home.offline) return route.abort();
    const key = route.request().headers().authorization?.replace('Bearer ', '');
    return key && home.keys?.includes(key)
      ? route.fulfill({ status: 200, json: { result: { data: {} } } })
      : route.fulfill({ status: 401, json: { error: { message: 'unauthorized', code: -32001, data: { code: 'UNAUTHORIZED', httpStatus: 401 } } } });
  });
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
const box = (page: Page) => page.getByRole('textbox', { name: 'Pairing link' });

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

it('never takes the box away again once it shows', async () => {
  const page = await browser({ codes: {}, redeemed: [] });
  // Whether anything on the page waits, already on screen, to start moving.
  await page.addInitScript(() => document.addEventListener('animationstart', (event) => {
    const { animationDelay, animationFillMode } = getComputedStyle(event.target as Element);
    if (parseFloat(animationDelay) > 0 && !/both|backwards/.test(animationFillMode)) document.documentElement.dataset.blinked = 'yes';
  }, true));
  try {
    await page.goto(`${fixture.url}/pair`);
    await page.locator('.animate-in', { has: box(page) }).evaluate(async (card) => { await Promise.all(card.getAnimations().map((each) => each.finished)); });
    expect(await page.locator('html').getAttribute('data-blinked')).toBeNull();
  } finally { await page.context().close(); }
});

it('says a link was already used, and takes a new one pasted', async () => {
  const home: Home = { codes: { rg_second: 'ri_live_second' }, redeemed: [] };
  const page = await browser(home);
  try {
    await page.goto(`${fixture.url}/pair#pair=rg_old`);
    await page.getByText('That pairing link was already used. Make a new one.').waitFor();
    expect(new URL(page.url()).hash).toBe('');
    expect(await storedKey(page)).toBeNull();
    await box(page).fill('https://ri.example/pair#pair=rg_second');
    await page.getByRole('button', { name: 'Connect' }).click();
    await opened(page);
    expect(home.redeemed).toEqual(['rg_old', 'rg_second']);
    expect(await storedKey(page)).toBe('ri_live_second');
  } finally { await page.context().close(); }
});

it('only opens Ri in a browser that is already signed in, leaving the link for the device it is for', async () => {
  const home: Home = { codes: { rg_phone: 'ri_live_phone' }, redeemed: [], keys: ['ri_live_mine'] };
  const page = await browser(home, 'ri_live_mine');
  try {
    await page.goto(`${fixture.url}/pair#pair=rg_phone`);
    await opened(page);
    expect(home.redeemed).toEqual([]);
    expect(await storedKey(page)).toBe('ri_live_mine');
  } finally { await page.context().close(); }
});

it('uses the link when the key this browser holds no longer works', async () => {
  const home: Home = { codes: { rg_back: 'ri_live_back' }, redeemed: [], keys: [] };
  const page = await browser(home, 'ri_live_removed');
  // The init script puts the old key back on each load, so read it as it was stored.
  const stored: string[] = [];
  await page.exposeFunction('sawKey', (key: string) => { stored.push(key); });
  await page.addInitScript(() => {
    const set = Storage.prototype.setItem;
    Storage.prototype.setItem = function (name: string, value: string) {
      if (value.startsWith('ri_live_')) void (window as unknown as { sawKey(key: string): void }).sawKey(value);
      return set.call(this, name, value);
    };
  });
  try {
    await page.goto(`${fixture.url}/pair#pair=rg_back`);
    await opened(page);
    expect(home.redeemed).toEqual(['rg_back']);
    expect(stored).toContain('ri_live_back');
  } finally { await page.context().close(); }
});

it('uses a link pasted here even when this browser is signed in, since that is deliberate', async () => {
  const home: Home = { codes: { rg_paste: 'ri_live_paste' }, redeemed: [], keys: ['ri_live_mine'] };
  const page = await browser(home, 'ri_live_mine');
  try {
    await page.goto(`${fixture.url}/pair`);
    await box(page).fill(`${fixture.url}/pair#pair=rg_paste`);
    await page.getByRole('button', { name: 'Connect' }).click();
    await opened(page);
    expect(home.redeemed).toEqual(['rg_paste']);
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

it('keeps the link to try again when Ri was not reached', async () => {
  const home: Home = { codes: { rg_patient: 'ri_live_patient' }, redeemed: [], offline: true };
  const page = await browser(home);
  try {
    await page.goto(`${fixture.url}/pair#pair=rg_patient`);
    await page.getByRole('alert').filter({ hasText: "Couldn't reach Ri" }).waitFor();
    expect(await box(page).inputValue()).toBe(`${fixture.url}/pair#pair=rg_patient`);
    home.offline = false;
    await page.getByRole('button', { name: 'Connect' }).click();
    await opened(page);
    expect(await storedKey(page)).toBe('ri_live_patient');
  } finally { await page.context().close(); }
});

it('keeps the key it was just given when a request made before it is refused after', async () => {
  const home: Home = { codes: { rg_race: 'ri_live_race' }, redeemed: [] };
  const page = await browser(home);
  let refuse = () => {};
  const asked = new Promise<void>(resolve => {
    void page.route('**/api/refused', async route => {
      resolve();
      await new Promise<void>(release => { refuse = release; });
      await route.fulfill({ status: 401, json: { error: 'unauthorized' } });
    });
  });
  // Held open so the page is still here, with its new key stored, when the refusal lands.
  let finish = () => {};
  await page.route('**/api/session', async route => {
    await new Promise<void>(release => { finish = release; });
    await route.fulfill({ status: 200, json: { ok: true } });
  });
  try {
    await page.goto(`${fixture.url}/pair`);
    await box(page).waitFor();
    await page.evaluate(() => {
      const w = window as unknown as { askWithoutKey(): Promise<void>; refused?: boolean };
      void w.askWithoutKey().then(() => { w.refused = true; });
    });
    await asked;
    await box(page).fill(`${fixture.url}/pair#pair=rg_race`);
    await page.getByRole('button', { name: 'Connect' }).click();
    await expect.poll(() => storedKey(page), { timeout: 10_000 }).toBe('ri_live_race');
    refuse();
    await page.waitForFunction(() => (window as unknown as { refused?: boolean }).refused);
    expect(await storedKey(page)).toBe('ri_live_race');
    finish();
    await opened(page);
    expect(await storedKey(page)).toBe('ri_live_race');
  } finally { await page.context().close(); }
});

it('says so when what was pasted is not a pairing link', async () => {
  const home: Home = { codes: {}, redeemed: [] };
  const page = await browser(home);
  try {
    await page.goto(`${fixture.url}/pair`);
    await box(page).fill('hello');
    await page.keyboard.press('Enter');
    await page.getByText("That isn't a pairing link.").waitFor();
    expect(home.redeemed).toEqual([]);
  } finally { await page.context().close(); }
});
