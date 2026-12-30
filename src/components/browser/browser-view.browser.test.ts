/**
 * The Browser view as a person uses it: the real screen, the real socket with a
 * network's delay on it, and a real browser on the other side. What it shows
 * and what reaches the page are checked in that other browser, not in the state.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { by } from '@/test/fixtures/browser-home';
import { devices, type Page } from 'playwright-core';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { BROWSER_SETUP_MS } from '@/test/fixtures/browser-timeouts';
import { setLocalApps } from '@/lib/local-apps/list';
import { startTestSite, type TestSite } from '@/test/fixtures/browser-site';
import { startBrowserViewPage, type BrowserViewPage } from '@/test/fixtures/browser-view-page';
import { testChromiumPath } from '@/test/fixtures/test-chromium';
import { askPerson, setBrowserHandBack, tabControl, withAgentTurn } from '@/lib/browser/control';
import { performAct } from '@/lib/browser/act';
import { getSession, moveTo, newTab, tabOf, workFor } from '@/lib/browser/runtime';
import { captureSnapshot } from '@/lib/browser/snapshot';
import { lock, makeChromium, makeFirefox } from '@/lib/browser/import/fixtures';
import type { Computer } from '@/lib/browser/import/sources';
import { closeBrowser, isBrowserOpen } from '@/lib/browser/session';
import { INCOGNITO } from '@/lib/browser/agent-profile';
import { getDefaultProfile } from '@/lib/browser/config';
import { createProfile, deleteProfile } from '@/lib/browser/manage-profiles';
import { createWorkspace } from '@/lib/db/queries';
import { listNamedBrowserProfiles } from '@/lib/db/browser-profile-queries';

// The browsers it can import from are made up. Whoever runs this has their own.
const computer = vi.hoisted((): Computer => ({ platform: 'linux', home: '/nowhere', env: {} }));
vi.mock('@/lib/browser/import/sources', async original => {
  const real = await original<typeof import('@/lib/browser/import/sources')>();
  return { ...real, thisComputer: () => computer, listImportSources: () => real.listImportSources(computer) };
});

const chromium = testChromiumPath();
const { viewport, userAgent, deviceScaleFactor, isMobile, hasTouch } = devices['iPhone 14'];
const IPHONE = { viewport, userAgent, deviceScaleFactor, isMobile, hasTouch };
const planning = { name: 'Planning', chat: 'chat-planning' };

// Once in hundreds of pages, on a busy computer, Chromium is handed the first click on one and never gives it to the page.
// It's within a quarter of a second of the page being there, so a person isn't that quick, and an agent's clicks weren't lost.
describe.skipIf(!chromium)('the Browser view, from the screen to the page', { retry: 1 }, () => {
  let view: BrowserViewPage;
  let site: TestSite;
  const pages: Page[] = [];

  beforeAll(async () => {
    [view, site] = await Promise.all([startBrowserViewPage(chromium!, { delayMs: 40 }), startTestSite()]);
    setBrowserHandBack(() => {});
  }, BROWSER_SETUP_MS);
  afterEach(async () => {
    await Promise.all(pages.splice(0).map(page => page.context().close()));
    await view.closeBrowsers();
    expect(view.complaints.splice(0)).toEqual([]);
  }, 30_000);
  afterAll(async () => { await view?.close(); await site?.close(); }, 60_000);

  const surface = (page: Page) => page.locator('.ri-browser-page');
  const notice = (page: Page) => page.locator('.ri-browser-notice');
  const pickBar = (page: Page) => page.getByRole('toolbar', { name: 'Pick something for the chat' });
  const tap = (page: Page, x: number, y: number) => surface(page).tap({ position: { x, y } });
  const click = (page: Page, x: number, y: number) => surface(page).click({ position: { x, y } });
  const remote = (profile: string) => view.remote(profile);
  const box = async (profile: string) => (await remote(profile)).locator('#box').inputValue();

  async function open(profile: string, path?: string, options: Parameters<BrowserViewPage['open']>[0] = {}): Promise<Page> {
    const page = await view.open({ profile, ...options });
    pages.push(page);
    await page.getByRole('button', { name: /^(Search or enter an address|Address:)/ }).waitFor();
    await page.locator('[data-browser-page="ready"]').waitFor({ timeout: 25_000 });
    if (path) await go(page, profile, path);
    return page;
  }
  async function go(page: Page, profile: string, path: string): Promise<void> {
    await page.getByRole('button', { name: /^(Search or enter an address|Address:)/ }).click();
    await page.getByRole('combobox', { name: 'Search or enter an address' }).fill(site.origin + path);
    await page.keyboard.press('Enter');
    await expect.poll(async () => (await remote(profile)).url()).toBe(site.origin + path);
    await (await remote(profile)).waitForLoadState();
    // Its first picture, and where things are on it.
    await page.getByRole('img', { name: `The page: ${await (await remote(profile)).title()}` }).waitFor();
  }
  /** Longer than a double click, which is all a box that just came up doesn't listen to. */
  const settled = () => new Promise(resolve => setTimeout(resolve, 600));
  /** Look away from Ri, or back at it. */
  const look = (page: Page, state: 'visible' | 'hidden') => page.evaluate(state => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
    document.dispatchEvent(new Event('visibilitychange'));
  }, state);
  /** The colour of one point of the picture. */
  const pixel = (page: Page, x: number, y: number) => page.locator('.ri-browser-page canvas').evaluate((canvas: HTMLCanvasElement, at) => {
    const ratio = canvas.width / canvas.clientWidth;
    return [...canvas.getContext('2d')!.getImageData(Math.round(at.x * ratio), Math.round(at.y * ratio), 1, 1).data].slice(0, 3);
  }, { x, y });

  it('opens on a new tab, and types straight into the page it goes to', async () => {
    const page = await open('ui-type');
    await page.getByRole('heading', { name: 'Your browser' }).waitFor({ state: 'detached' }).catch(() => {});
    await go(page, 'ui-type', '/keys');
    await click(page, 100, 60);
    const words = 'Review the plan before Thursday, all of it. (Sam & Ana) #42';
    await page.keyboard.type(words);
    await expect.poll(() => box('ui-type')).toBe(words);
    const mod = process.platform === 'darwin' ? 'Meta' : 'Control';
    await page.keyboard.press(`${mod}+a`);
    await page.keyboard.type('Done');
    await expect.poll(() => box('ui-type')).toBe('Done');
    // Nothing is left held down on the page after a shortcut.
    await page.keyboard.type('x');
    await expect.poll(() => box('ui-type')).toBe('Donex');
    // Space on a box ticks it, which only a real key does.
    await page.keyboard.press('Tab');
    await page.keyboard.press('Space');
    await expect.poll(async () => (await remote('ui-type')).locator('#tick').isChecked()).toBe(true);
  });

  it('keeps every click of a quick run, and a double click is two', async () => {
    const page = await open('ui-click', '/clicks');
    for (let i = 0; i < 8; i++) await click(page, 100, 44);
    await expect.poll(async () => (await remote('ui-click')).title()).toBe('8');
    await go(page, 'ui-click', '/keys');
    await click(page, 100, 60);
    await page.keyboard.type('plan');
    await surface(page).dblclick({ position: { x: 45, y: 45 } });
    await page.keyboard.type('review');
    await expect.poll(() => box('ui-click')).toBe('review');
  });

  it('shows the last thing that changed, even when nothing moves after it', async () => {
    const page = await open('ui-last', '/still');
    await (await remote('ui-last')).evaluate(() => { document.body.style.background = 'rgb(0, 128, 0)'; });
    await expect.poll(() => pixel(page, 400, 400)).toEqual([expect.closeTo(0, -1), expect.closeTo(128, -1), expect.closeTo(0, -1)]);
    // On a screen with two pixels per point, a page at rest is drawn with both.
    const sharp = await open('ui-sharp', '/still', { deviceScaleFactor: 2 });
    const drawn = () => sharp.locator('.ri-browser-page canvas').evaluate((canvas: HTMLCanvasElement) => [canvas.width, canvas.clientWidth, canvas.style.transform]);
    await expect.poll(drawn).toEqual([1920, 960, '']);
    // And stays that way, whatever taking the picture did to the page.
    await sharp.waitForTimeout(1_500);
    expect(await drawn()).toEqual([1920, 960, '']);
  });

  it('shows the last thing that changed when the window changed size under it', async () => {
    // Chromium's own bars do this in the seconds after it starts, on a screen nobody sees.
    const page = await open('ui-window', '/still');
    const there = await remote('ui-window');
    const cdp = await there.context().newCDPSession(there);
    const { windowId } = await cdp.send('Browser.getWindowForTarget');
    for (const [height, green] of [[700, 90], [900, 200], [760, 160]]) {
      // At rest, so no sharp picture is on its way to put it right.
      await page.waitForTimeout(1_200);
      void cdp.send('Browser.setWindowBounds', { windowId, bounds: { width: 1100, height } });
      await page.waitForTimeout(15);
      await there.evaluate(green => { document.body.style.background = `rgb(0, ${green}, 0)`; }, green);
      await expect.poll(() => pixel(page, 400, 400), { timeout: 2_500 }).toEqual([expect.closeTo(0, -1), expect.closeTo(green, -1), expect.closeTo(0, -1)]);
    }
  });

  it('answers a box the page opened, with the keyboard or the mouse', async () => {
    const page = await open('ui-box', '/confirm');
    await click(page, 100, 44);
    const box = page.getByRole('alertdialog');
    await box.getByText('Delete the plan?').waitFor();
    await settled();
    await page.keyboard.press('Escape');
    await expect.poll(async () => (await remote('ui-box')).title()).toBe('Kept');
    await box.waitFor({ state: 'detached' });
    await click(page, 100, 44);
    await box.waitFor();
    await settled();
    await box.getByRole('button', { name: 'OK' }).click();
    await expect.poll(async () => (await remote('ui-box')).title()).toBe('Deleted');
    await box.waitFor({ state: 'detached' });
    await click(page, 100, 100);
    await box.getByRole('textbox', { name: 'Your name?' }).fill('Ana');
    await settled();
    await page.keyboard.press('Enter');
    await expect.poll(async () => (await remote('ui-box')).title()).toBe('Hello Ana');
  });

  it('answers one box with a double click, not the next one too', async () => {
    const page = await open('ui-twice', '/twice');
    await click(page, 100, 44);
    const box = page.getByRole('alertdialog');
    await box.getByText('Archive the plan?').waitFor();
    await settled();
    await box.getByRole('button', { name: 'OK' }).dblclick({ delay: 60 });
    await box.getByText('Delete everything?').waitFor();
    await settled();
    expect(await box.getByText('Delete everything?').count()).toBe(1);
    await page.keyboard.press('Escape');
    await expect.poll(async () => (await remote('ui-twice')).title()).toBe('Kept');
  });

  it('asks for the name and password a site wants, and the browser remembers them', async () => {
    const page = await open('ui-members');
    const visit = async (path: string) => {
      await page.getByRole('button', { name: /^(Search or enter an address|Address:)/ }).click();
      await page.getByRole('combobox', { name: 'Search or enter an address' }).fill(site.origin + path);
      await page.keyboard.press('Enter');
    };
    const asked = page.getByRole('alertdialog', { name: /wants a name and password$/ });
    const title = async () => (await remote('ui-members')).title();
    await visit('/members');
    await asked.waitFor();
    expect(await asked.innerText()).toContain('Members');
    // Straight into the box, and a mistake asks again.
    await page.keyboard.type('sam');
    await page.keyboard.press('Tab');
    await page.keyboard.type('plam');
    await page.keyboard.press('Enter');
    await expect.poll(() => page.getByRole('textbox', { name: 'Username' }).inputValue()).toBe('');
    await page.keyboard.type('sam');
    await page.keyboard.press('Tab');
    await page.keyboard.type('plan');
    await page.keyboard.press('Enter');
    await expect.poll(title).toBe('Members');
    await asked.waitFor({ state: 'detached' });
    await go(page, 'ui-members', '/members/team');
    expect(await asked.count()).toBe(0);
  });

  it('lets them leave a site that wants a name and password', async () => {
    const page = await open('ui-visitor', '/keys');
    const asked = page.getByRole('alertdialog', { name: /wants a name and password$/ });
    await (await remote('ui-visitor')).goto(`${site.origin}/members`).catch(() => { /* it asks first */ });
    await asked.waitFor();
    await page.getByRole('button', { name: 'Back', exact: true }).click();
    await asked.waitFor({ state: 'detached' });
    await expect.poll(async () => (await remote('ui-visitor')).title()).toBe('Keys');
  });

  it('says when a page is slow or stuck, and gets out of both', async () => {
    const page = await open('ui-slow', '/still');
    await page.getByRole('button', { name: /^Address:/ }).click();
    await page.getByRole('combobox').fill(`${site.origin}/slow`);
    await page.keyboard.press('Enter');
    await page.getByRole('button', { name: 'Stop loading' }).click();
    await page.getByRole('button', { name: 'Reload' }).waitFor();
    await go(page, 'ui-slow', '/freeze');
    await click(page, 100, 44);
    await notice(page).getByText('This page isn\'t responding').waitFor();
    await notice(page).getByRole('button', { name: 'Reload' }).click();
    await notice(page).waitFor({ state: 'detached' });
    await expect.poll(async () => (await remote('ui-slow')).title()).toBe('Freeze');
  });

  it('offers a dropdown\'s choices itself, since no picture has them', async () => {
    const page = await open('ui-list', '/plan');
    await expect.poll(async () => { await surface(page).hover({ position: { x: 100, y: 44 } }); return surface(page).evaluate(element => element.style.cursor); }).toBe('pointer');
    await click(page, 100, 44);
    await expect.poll(async () => page.getByRole('menuitemradio').allTextContents()).toEqual(['Design', 'Research', 'Sales']);
    await page.getByRole('menuitemradio', { name: 'Research' }).click();
    await expect.poll(async () => (await remote('ui-list')).title()).toBe('Chose Research');
  });

  it('clicks where they clicked, when a dropdown was there a moment ago', async () => {
    const page = await open('ui-rows', '/rows');
    await expect.poll(async () => { await surface(page).hover({ position: { x: 100, y: 44 } }); return surface(page).evaluate(element => element.style.cursor); }).toBe('pointer');
    await page.mouse.wheel(0, 240);
    await expect.poll(async () => (await remote('ui-rows')).evaluate(() => scrollY), { interval: 20 }).toBe(240);
    await click(page, 100, 44);
    await expect.poll(async () => (await remote('ui-rows')).title()).toMatch(/^Open \d+$/);
  });

  it('still opens a dropdown on a page that never stops moving', async () => {
    const page = await open('ui-moving', '/moving');
    await (await remote('ui-moving')).locator('#team').waitFor();
    await page.waitForTimeout(1_500);
    await click(page, 100, 44);
    await page.getByRole('menuitemradio', { name: 'Research' }).click();
    await expect.poll(async () => (await remote('ui-moving')).title()).toBe('Chose Research');
  });

  it('shows a page as wide as a phone, and wide again', async () => {
    const page = await open('ui-phone-size', '/keys', { viewport: { width: 1101, height: 1000 } });
    const wide = () => remote('ui-phone-size').then(page => page.evaluate(() => [innerWidth, innerHeight]));
    const more = () => page.getByRole('button', { name: 'More' }).click();
    const [, tall] = await wide();
    await more();
    await page.getByRole('menuitem', { name: 'Phone size' }).click();
    await expect.poll(wide).toEqual([390, Math.min(844, tall)]);
    // In the middle, on whole pixels, and a click lands where it looks like it will.
    expect(await surface(page).boundingBox()).toMatchObject({ x: 355, width: 390 });
    await expect.poll(() => surface(page).locator('canvas').evaluate((canvas: HTMLCanvasElement) => canvas.width)).toBe(390);
    await click(page, 100, 60);
    await page.keyboard.type('plan');
    await expect.poll(() => box('ui-phone-size')).toBe('plan');
    // It stays that way for this browser, and a new tab has nothing to show smaller.
    await page.getByRole('button', { name: 'New tab' }).click();
    await expect.poll(async () => (await surface(page).boundingBox())!.width).toBeGreaterThan(700);
    await more();
    await expect.poll(() => page.getByRole('menuitem', { name: 'Find on page' }).isVisible()).toBe(true);
    expect(await page.getByRole('menuitem', { name: 'Phone size' }).count()).toBe(0);
    await page.keyboard.press('Escape');
    await page.getByRole('tab', { name: 'Keys' }).click();
    await expect.poll(async () => (await surface(page).boundingBox())!.width).toBe(390);
    await page.getByRole('button', { name: 'Phone size', pressed: true }).click();
    await expect.poll(async () => (await wide())[0]).toBeGreaterThan(700);
    expect(await page.getByRole('button', { name: 'Phone size' }).count()).toBe(0);
    // There's no room for it to be any smaller.
    await page.setViewportSize({ width: 420, height: 700 });
    await more();
    await page.getByRole('menuitem', { name: 'Find on page' }).waitFor();
    expect(await page.getByRole('menuitem', { name: 'Phone size' }).count()).toBe(0);
  });

  it('puts text on the clipboard and takes it off', async () => {
    const page = await open('ui-copy', '/keys', { permissions: ['clipboard-read', 'clipboard-write'] });
    const mod = process.platform === 'darwin' ? 'Meta' : 'Control';
    await click(page, 100, 60);
    await page.keyboard.type('Northwind');
    await page.keyboard.press(`${mod}+a`);
    await page.keyboard.press(`${mod}+x`);
    await expect.poll(() => box('ui-copy')).toBe('');
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe('Northwind');
    await page.keyboard.press(`${mod}+v`);
    await page.keyboard.press(`${mod}+v`);
    await expect.poll(() => box('ui-copy')).toBe('NorthwindNorthwind');
  });

  it('keeps tabs, their addresses and where they\'ve been', async () => {
    const page = await open('ui-tabs', '/login');
    await page.getByRole('button', { name: 'New tab', exact: true }).click();
    // A new tab is ready for an address, and offers the last ones.
    await page.getByRole('combobox', { name: 'Search or enter an address' }).waitFor();
    await page.getByRole('button', { name: /^Sign in/ }).click();
    await expect.poll(async () => (await remote('ui-tabs')).url()).toBe(`${site.origin}/login`);
    expect(await page.getByRole('tab').count()).toBe(2);
    await go(page, 'ui-tabs', '/still');
    // Typing part of a place finds it.
    await page.getByRole('button', { name: /^Address:/ }).click();
    await page.getByRole('combobox').fill('sign');
    await page.getByRole('option', { name: /^Sign in/ }).waitFor();
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Back' }).click();
    await expect.poll(async () => (await remote('ui-tabs')).url()).toBe(`${site.origin}/login`);
    await page.getByRole('button', { name: 'Forward' }).click();
    await expect.poll(async () => (await remote('ui-tabs')).url()).toBe(`${site.origin}/still`);
    await page.getByRole('button', { name: 'Close Still' }).click();
    await expect.poll(() => page.getByRole('tab').allTextContents()).toEqual(['Sign in']);
    // Cleared, they're gone from in front of them too.
    await page.getByRole('button', { name: 'New tab', exact: true }).click();
    await page.getByRole('combobox', { name: 'Search or enter an address' }).waitFor();
    await page.keyboard.press('Escape');
    await page.getByText('Recently here').waitFor();
    await page.getByRole('button', { name: 'More' }).click();
    await page.getByRole('menuitem', { name: 'Clear browsing history' }).click();
    await page.getByText('Recently here').waitFor({ state: 'detached' });
  });

  it('keeps a crowd of tabs readable, and never closes one they meant to look at', async () => {
    const page = await open('ui-many-tabs', '/login', { viewport: { width: 620, height: 700 } });
    const long = 'Everything to plant this spring, bed by bed';
    await (await remote('ui-many-tabs')).evaluate(title => { document.title = title; }, long);
    const tabs = page.getByRole('tab');
    const add = async () => { const count = await tabs.count(); await page.getByRole('button', { name: 'New tab', exact: true }).click(); await expect.poll(() => tabs.count()).toBe(count + 1); };
    await add(); await add(); await add();
    await page.getByRole('tab', { name: long }).waitFor();
    // The long name makes the room. The short ones are still whole.
    const cut = () => tabs.locator('.truncate').evaluateAll(names => names.map(name => name.scrollWidth > name.clientWidth));
    expect(await cut()).toEqual([true, false, false, false]);
    for (let more = 0; more < 5; more++) await add();
    // The middle of a tab is where people press.
    const box = (await page.locator('.ri-browser-tab').first().boundingBox())!;
    expect(box.width).toBeLessThan(64);
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await page.getByRole('tab', { name: long, selected: true }).waitFor();
    expect(await tabs.count()).toBe(9);
    // The one in front can always be closed.
    await page.getByRole('button', { name: `Close ${long}` }).click();
    await expect.poll(() => tabs.count()).toBe(8);
  });

  it('lists the apps running on the Home on a new tab, and opens one', async () => {
    const app = { url: `${site.origin}/`, port: Number(new URL(site.origin).port), name: 'Shop', runBy: 'Fix the checkout' };
    setLocalApps({ computer: 'Studio Mac', apps: [app] });
    try {
      const page = await view.open({ profile: 'ui-apps' });
      pages.push(page);
      await page.getByRole('region', { name: 'Running on this computer' }).getByRole('button', { name: /^Shop.*Fix the checkout$/ }).click();
      await expect.poll(async () => (await remote('ui-apps')).url()).toBe(`${site.origin}/`);
      // It's in one list, not both, and leaves when it stops.
      await page.getByRole('button', { name: 'New tab', exact: true }).click();
      await page.getByRole('region', { name: 'Running on this computer' }).waitFor();
      expect(await page.getByText('Recently here').count()).toBe(0);
      setLocalApps({ computer: 'Studio Mac', apps: [] });
      await page.getByRole('region', { name: 'Recently here' }).getByRole('button', { name: /^Northwind/ }).waitFor();
      expect(await page.getByText('Shop').count()).toBe(0);
    } finally { setLocalApps({ computer: 'Studio Mac', apps: [] }); }
  });

  it('has a profile for another set of accounts, and goes back when it\'s deleted', async () => {
    const page = await view.open();
    pages.push(page);
    // Without the other tests' own.
    const menu = async () => (await page.getByRole('menuitem').allTextContents()).filter(name => !name.startsWith('ui-'));
    const switcher = (name: string) => page.getByRole('button', { name: `Browser: ${name}`, exact: true });
    await switcher('Your browser').click();
    expect(await menu()).toEqual(['Your browser', 'Incognito', 'New profile…']);
    await page.evaluate(() => { const left: string[] = []; Object.assign(window, { left }); document.addEventListener('focusout', event => { if (event.target instanceof HTMLInputElement) left.push(event.target.value); }, true); });
    await page.getByRole('menuitem', { name: 'New profile…' }).click();
    // Ready for a name, with the keyboard on it.
    const name = page.getByRole('textbox', { name: 'Name' });
    await expect.poll(() => name.evaluate(field => field === document.activeElement)).toBe(true);
    await page.keyboard.type('incognito');
    // And it stays there. The menu that opened it took it back once, and the next letter replaced what was typed.
    await page.waitForTimeout(300);
    expect(await page.evaluate(() => (window as unknown as { left: string[] }).left)).toEqual([]);
    await page.keyboard.press('Enter');
    await page.getByText('You already have a profile called incognito.').waitFor();
    view.complaints.splice(0);
    await name.fill('Work');
    await page.keyboard.press('Enter');
    await switcher('Work').waitFor();
    await page.getByRole('heading', { name: 'Work' }).waitFor();
    await page.getByText('Sites you sign in to here stay signed in.').waitFor();
    const work = listNamedBrowserProfiles().find(({ name }) => name === 'Work')!.id;
    await go(page, work, '/login');
    // Two browsers, so two sets of tabs and sign-ins.
    expect((await remote(getDefaultProfile())).context()).not.toBe((await remote(work)).context());
    expect((await remote(getDefaultProfile())).url()).toBe('about:blank');

    // A narrow panel has no room for a name, except for one they aren't usually in.
    await page.setViewportSize({ width: 420, height: 700 });
    await switcher('Work').click();
    expect(await menu()).toEqual(['Your browser', 'Work', 'Incognito', 'New profile…', 'Manage profiles…']);
    await page.getByRole('menuitem', { name: 'Your browser' }).click();
    await page.getByRole('heading', { name: 'Your browser' }).waitFor();
    expect(await switcher('Your browser').count()).toBe(0);
    await page.getByRole('button', { name: 'More' }).click();
    await page.getByRole('menuitem', { name: 'Work' }).click();
    await switcher('Work').waitFor();
    await page.getByRole('tab', { name: 'Sign in' }).waitFor();

    // Deleted on another device.
    await page.setViewportSize({ width: 960, height: 700 });
    await deleteProfile(work);
    await switcher('Your browser').waitFor();
    await switcher('Your browser').click();
    expect(await menu()).toEqual(['Your browser', 'Incognito', 'New profile…']);
    view.complaints.splice(0);
  });

  it('says which profile an agent is on, from its first page', async () => {
    const work = createProfile('Work').profile;
    const [billing, writing] = [work, null].map((browserProfileId, i) => createWorkspace({ name: ['Billing', 'Writing'][i], cwd: view.home.root, isGit: false, browserProfileId }).id);
    const page = await view.open({ agent: billing });
    pages.push(page);
    await page.getByRole('button', { name: 'Browser: Billing · Work' }).click();
    await page.getByRole('menuitem', { name: 'Billing · Work' }).getByLabel('Showing').waitFor();
    const other = await view.open({ agent: writing });
    pages.push(other);
    await other.getByRole('button', { name: 'Browser: Writing', exact: true }).waitFor();
    await deleteProfile(work);
    // It carries on in the person's own.
    await page.getByRole('button', { name: 'Open it again' }).click();
    await page.getByRole('button', { name: 'Browser: Billing', exact: true }).waitFor();
  });

  it('brings in sign-ins from another browser, all of them or only the site they\'re on', async () => {
    computer.home = fs.mkdtempSync(path.join(os.tmpdir(), 'ri-import-view-'));
    const chrome = path.join(computer.home, '.config', 'google-chrome', 'Default', 'Cookies');
    const has = (who: string) => { fs.rmSync(chrome, { force: true }); makeChromium(chrome, ['127.0.0.1', '.northwind.example'].map(domain => ({ domain, name: 'who', value: '', secure: false, httpOnly: false, locked: lock(who, { secret: 'peanuts', rounds: 1, host: domain }) }))).close(); };
    const { profile } = createProfile('Fresh');
    const cookies = async () => (await (await remote(profile)).context().cookies()).filter(({ name }) => name === 'who').map(({ domain, value }) => `${domain} ${value}`).sort();
    try {
      has('Robin');
      const page = await view.open({ profile });
      pages.push(page);
      const dialog = page.getByRole('dialog', { name: 'Import sign-ins' });
      // Offered where there's nothing yet, which is when they'd want it.
      await page.getByRole('button', { name: 'Import sign-ins from another browser' }).click();
      await dialog.getByRole('radio', { name: 'Chrome' }).waitFor();
      expect(await dialog.getByRole('radio').count()).toBe(1);
      await dialog.getByRole('button', { name: 'Import' }).click();
      await page.getByText('Your sign-ins from Chrome are here.').waitFor();
      await dialog.waitFor({ state: 'detached' });
      expect(await cookies()).toEqual(['.northwind.example Robin', '127.0.0.1 Robin']);

      // Someone else in Chrome since. Only this site changes, and the page is asked for again as them.
      has('Sam');
      await go(page, profile, '/login');
      await (await remote(profile)).evaluate(() => { document.cookie = 'who=Kim'; });
      await page.getByRole('button', { name: 'More' }).click();
      await page.getByRole('menuitem', { name: 'Import sign-ins…' }).click();
      await dialog.getByRole('radio', { name: 'Only 127.0.0.1' }).click();
      const again = (await remote(profile)).waitForEvent('load');
      await dialog.getByRole('button', { name: 'Import' }).click();
      await page.getByText('Imported 127.0.0.1 from Chrome.').waitFor();
      await again;
      expect(await cookies()).toEqual(['.northwind.example Robin', '127.0.0.1 Sam']);

      // Every site, from a page of one of them. It's asked for again too.
      has('Pat');
      await page.getByRole('button', { name: 'More' }).click();
      await page.getByRole('menuitem', { name: 'Import sign-ins…' }).click();
      const oncemore = (await remote(profile)).waitForEvent('load');
      await dialog.getByRole('button', { name: 'Import' }).click();
      await oncemore;
      expect(await cookies()).toEqual(['.northwind.example Pat', '127.0.0.1 Pat']);

      // Said where they can try again.
      fs.writeFileSync(chrome, 'broken '.repeat(400));
      await page.getByRole('button', { name: 'More' }).click();
      await page.getByRole('menuitem', { name: 'Import sign-ins…' }).click();
      await dialog.getByRole('button', { name: 'Import' }).click();
      await dialog.getByText('Ri couldn\'t read what Chrome has.').waitFor();
      view.complaints.splice(0);
      await dialog.getByRole('button', { name: 'Cancel' }).click();
      await dialog.waitFor({ state: 'detached' });
      // And not the next time they look.
      await page.getByRole('button', { name: 'More' }).click();
      await page.getByRole('menuitem', { name: 'Import sign-ins…' }).click();
      await dialog.getByRole('button', { name: 'Import' }).waitFor();
      expect(await dialog.getByText('Ri couldn\'t read what Chrome has.').count()).toBe(0);
      await dialog.getByRole('button', { name: 'Cancel' }).click();

      // On a Mac it can wait for them to answer. Changing their mind then stops it, so nothing comes in later.
      computer.platform = 'darwin';
      const firefox = path.join(computer.home, 'Library', 'Application Support', 'Firefox', 'Profiles', 'a.default', 'cookies.sqlite');
      makeFirefox(firefox, [{ domain: '.northwind.example', name: 'who', value: 'Kim' }]);
      execFileSync('mkfifo', [`${firefox}-wal`]);
      const waiting = () => execFileSync('ps', ['-Ao', 'command']).toString().includes(`cat ${firefox}-wal`);
      await page.getByRole('button', { name: 'More' }).click();
      await page.getByRole('menuitem', { name: 'Import sign-ins…' }).click();
      await dialog.getByRole('radio', { name: 'Firefox' }).click();
      await dialog.getByRole('button', { name: 'Import' }).click();
      await vi.waitFor(() => expect(waiting()).toBe(true), 5_000);
      await dialog.getByRole('button', { name: 'Cancel' }).click();
      await vi.waitFor(() => expect(waiting()).toBe(false), 5_000);
      await dialog.waitFor({ state: 'detached' });
      expect(await cookies()).toEqual(['.northwind.example Pat', '127.0.0.1 Pat']);
      view.complaints.splice(0);
    } finally {
      computer.platform = 'linux';
      await deleteProfile(profile);
      fs.rmSync(computer.home, { recursive: true, force: true });
      computer.home = '/nowhere';
    }
  });

  it('changes profile from the tabs on a phone', async () => {
    const page = await view.open(IPHONE);
    pages.push(page);
    // Everything in the bar is on the screen, with the most the address ever says.
    await page.getByRole('button', { name: 'Search or enter an address' }).waitFor();
    const more = (await page.getByRole('button', { name: 'More' }).boundingBox())!;
    expect(more.x + more.width).toBeLessThanOrEqual(viewport.width);
    await page.getByRole('button', { name: /^\d+ tabs?$/ }).tap();
    await page.getByRole('button', { name: 'New profile…' }).tap();
    await page.getByRole('textbox', { name: 'Name' }).fill('Side project');
    await page.getByRole('button', { name: 'Create' }).tap();
    await page.getByRole('heading', { name: 'Side project' }).waitFor();
    await page.getByRole('button', { name: /^\d+ tabs?$/ }).tap();
    await page.getByRole('button', { name: 'Your browser' }).tap();
    await page.getByRole('heading', { name: 'Your browser' }).waitFor();
    await deleteProfile(listNamedBrowserProfiles().find(({ name }) => name === 'Side project')!.id);
  });

  it('forgets Incognito once its last tab closes', async () => {
    const page = await view.open();
    pages.push(page);
    await page.getByRole('button', { name: 'Browser: Your browser' }).click();
    await page.getByRole('menuitem', { name: 'Incognito' }).click();
    await page.getByText('You start signed out everywhere.').waitFor();
    await go(page, INCOGNITO, '/login');
    await (await remote(INCOGNITO)).evaluate(() => { document.cookie = 'who=Kim; max-age=86400'; });
    await page.getByRole('button', { name: 'More' }).click();
    await page.getByRole('menuitem', { name: 'Find on page' }).waitFor();
    expect(await page.getByRole('menuitem', { name: 'Clear browsing history' }).count()).toBe(0);
    expect(await page.getByRole('menuitem', { name: 'Import sign-ins…' }).count()).toBe(0);
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Close Sign in' }).click();
    await page.getByText('Nothing from it was kept.').waitFor();
    await page.getByRole('button', { name: 'Open a new one' }).click();
    await page.getByText('You start signed out everywhere.').waitFor();
    expect(await page.getByText('Recently here').count()).toBe(0);
    await go(page, INCOGNITO, '/login');
    expect(await (await remote(INCOGNITO)).evaluate(() => document.cookie)).not.toContain('Kim');
    // Done with it, they're one click from where they were, by the button or the dropdown.
    await page.getByRole('button', { name: 'Close Sign in' }).click();
    await page.getByRole('button', { name: 'Browser: Incognito' }).waitFor();
    await page.getByRole('button', { name: 'Back to your browser' }).click();
    await page.getByRole('button', { name: 'Browser: Your browser' }).waitFor();
    expect(await page.getByText('Incognito is closed').count()).toBe(0);
  });

  it('leaves an agent to it, and takes over between its steps', async () => {
    const page = await open('ui-control', '/keys');
    let finish = () => {};
    const step = withAgentTurn('ui-control', planning, async () => ({ tab: tabOf(await remote('ui-control')) }), () => new Promise<void>(resolve => { finish = resolve; }));
    await notice(page).getByText('Planning is using this page').waitFor();
    await click(page, 100, 60);
    await page.keyboard.type('not now');
    await page.locator('.ri-browser-notice--nudge').waitFor();
    expect(await box('ui-control')).toBe('');
    await notice(page).getByRole('button', { name: 'Take over' }).click();
    await notice(page).getByText('Taking over once Planning finishes this step').waitFor();
    finish();
    await step;
    await notice(page).getByText('You have this page').waitFor();
    await click(page, 100, 60);
    await page.keyboard.type('mine');
    await expect.poll(() => box('ui-control')).toBe('mine');
    await notice(page).getByRole('button', { name: 'Hand back' }).click();
    // It was in the middle of something, so it's Planning's again.
    await notice(page).getByText('Planning is using this page').waitFor();
    expect(tabControl(tabOf(await remote('ui-control'))).state).toBe('agent');
  });

  it('shows where an agent is and what it clicks, at any zoom, and nothing once the person has the page', async () => {
    const page = await open('ui-pointer', '/clicks');
    const session = await getSession({ profile: 'ui-pointer' });
    const work = await workFor(session, by(null), 'look');
    const agent = page.locator('[data-agent-pointer]');
    const clickMore = () => withAgentTurn('ui-pointer', planning, async () => ({ tab: tabOf(work.page) }), async turn => {
      const ref = /\[ref=(\w+)\]/.exec((await captureSnapshot(work.page)).text.split('\n').find(line => line.includes('More'))!)![1];
      await performAct(work, { kind: 'click', ref }, { turn });
    });
    // The page they see and the one it clicks on are different sizes, so it's compared with the button in the picture.
    const at = () => page.evaluate(() => {
      const canvas = document.querySelector('.ri-browser-page canvas')!.getBoundingClientRect();
      const width = document.querySelector<HTMLElement>('.ri-browser-page canvas')!.offsetWidth;
      const { e, f } = new DOMMatrix(getComputedStyle(document.querySelector('[data-agent-pointer]')!).transform);
      const surface = document.querySelector('.ri-browser-page')!.getBoundingClientRect();
      const scale = canvas.width / width;
      return [Math.round((e - (canvas.left - surface.left)) / scale), Math.round((f - (canvas.top - surface.top)) / scale)];
    });
    await clickMore();
    await agent.waitFor({ state: 'attached' });
    await expect.poll(at).toEqual([154, 44]);
    expect(await agent.locator('.ri-browser-pointer__ring').count()).toBe(1);
    expect(await work.page.title()).toBe('1');
    await page.getByRole('button', { name: 'More' }).click();
    await page.getByRole('button', { name: 'Smaller' }).click();
    await page.keyboard.press('Escape');
    await work.page.evaluate(() => { document.body.style.paddingTop = '200px'; });
    await clickMore();
    await expect.poll(at).toEqual([154, 220]);
    await notice(page).getByRole('button', { name: 'Take over' }).click();
    await agent.waitFor({ state: 'detached' });
  });

  it('marks the tabs agents work in, and the one that needs them, wherever they are', async () => {
    const page = await open('ui-marks', '/still');
    const session = await getSession({ profile: 'ui-marks' });
    const [one, two] = [moveTo(session, 'chat-one', await newTab(session)), moveTo(session, 'chat-two', await newTab(session))];
    await one.page.goto(`${site.origin}/login`);
    await two.page.goto(`${site.origin}/plan`);
    let finish = () => {};
    const step = withAgentTurn('ui-marks', { name: 'Planning', chat: 'chat-one' }, async () => ({ tab: tabOf(one.page) }), () => new Promise<void>(resolve => { finish = resolve; }));
    askPerson(tabOf(two.page), { id: 'request-2', chat: 'chat-two', name: 'Planning', reason: 'Pick a team' });
    await page.getByRole('tab', { name: 'Sign in, an agent is using it' }).waitFor();
    await page.getByRole('tab', { name: 'Plan, needs you' }).waitFor();
    // Theirs is still theirs.
    expect(await notice(page).count()).toBe(0);
    await page.getByRole('tab', { name: 'Plan, needs you' }).click();
    await notice(page).getByText('Planning needs you to pick a team').waitFor();
    finish();
    await step;
  });

  it('says what an agent asked for, and hands back when it\'s done', async () => {
    const page = await open('ui-asked', '/login');
    askPerson(tabOf(await remote('ui-asked')), { ...planning, id: 'request-1', reason: 'Sign in to Northwind' });
    // Below the page, where it can't cover the site's own button.
    const below = () => page.evaluate(() => document.querySelector('.ri-browser-notice')!.getBoundingClientRect().top >= document.querySelector('.ri-browser-page')!.getBoundingClientRect().bottom);
    await notice(page).getByText('Planning needs you to sign in to Northwind').waitFor();
    expect(await below()).toBe(true);
    await notice(page).getByRole('button', { name: 'Take over' }).click();
    await notice(page).getByText('Planning is waiting').waitFor();
    expect(await below()).toBe(true);
    await click(page, 100, 100);
    await page.keyboard.type('a secret');
    await expect.poll(async () => (await remote('ui-asked')).locator('#password').inputValue()).toBe('a secret');
    await notice(page).getByRole('button', { name: 'Hand back' }).click();
    await notice(page).waitFor({ state: 'detached' });
  });

  /** What an added picture shows: its size, and the colour at a point of it. */
  const pictured = async (page: Page, x: number, y: number) => page.evaluate(async ({ data, x, y }) => {
    const image = await createImageBitmap(new Blob([Uint8Array.from(atob(data), char => char.charCodeAt(0))]));
    const canvas = Object.assign(document.createElement('canvas'), { width: image.width, height: image.height });
    const context = canvas.getContext('2d')!;
    context.drawImage(image, 0, 0);
    return { width: image.width, height: image.height, at: [...context.getImageData(x, y, 1, 1).data].slice(0, 3) };
  }, { data: Buffer.from(await view.uploads.at(-1)!.arrayBuffer()).toString('base64'), x, y });

  /** How dark anything gets in one part of an added picture, such as the words there. */
  const darkest = async (page: Page, area: { x: number; y: number; width: number; height: number }) => page.evaluate(async ({ data, x, y, width, height }) => {
    const image = await createImageBitmap(new Blob([Uint8Array.from(atob(data), char => char.charCodeAt(0))]));
    const context = Object.assign(document.createElement('canvas'), { width: image.width, height: image.height }).getContext('2d')!;
    context.drawImage(image, 0, 0);
    return context.getImageData(x, y, width, height).data.reduce((least, value, i) => (i % 4 === 3 ? least : Math.min(least, value)), 255);
  }, { data: Buffer.from(await view.uploads.at(-1)!.arrayBuffer()).toString('base64'), ...area });

  it('puts what they pick on a page in the chat, as a picture and words, without touching the page', async () => {
    const page = await open('ui-pick', '/keys', { beside: true });
    const button = page.getByRole('button', { name: 'Pick something for the chat' });
    const outline = page.locator('[data-outline]');
    await button.click();
    await pickBar(page).getByText('Click something, or drag over an area').waitFor();
    await surface(page).hover({ position: { x: 100, y: 45 } });
    await outline.waitFor();
    const field = (await (await remote('ui-pick')).locator('#box').boundingBox())!;
    expect(await outline.evaluate(({ style }) => [style.left, style.top, style.width, style.height].map(parseFloat))).toEqual([field.x, field.y, field.width, field.height].map(Math.round));
    await click(page, 100, 45);
    await expect.poll(() => view.added(page)).toHaveLength(1);
    expect((await view.added(page))[0]).toEqual([
      { type: 'snippet', title: expect.stringMatching(/field$/), text: expect.stringContaining(`(${site.origin}/keys).\nSelector: #box`), files: [expect.objectContaining({ mimeType: 'image/png' })] },
    ]);
    // The outline is in the picture, and picking is over.
    const [red, green, blue] = (await pictured(page, Math.round(field.x + 50), Math.round(field.y) - 2)).at;
    expect(blue - red).toBeGreaterThan(150);
    expect(green).toBeLessThan(blue);
    await button.waitFor();
    expect(await (await remote('ui-pick')).evaluate(() => document.activeElement?.tagName)).toBe('BODY');

    // Cancel, or Escape, and it's an ordinary page.
    await button.click();
    await pickBar(page).getByRole('button', { name: 'Cancel' }).click();
    await button.click();
    await page.keyboard.press('Escape');
    await pickBar(page).waitFor({ state: 'detached' });
    await click(page, 100, 45);
    await page.keyboard.type('Plan');
    await expect.poll(() => box('ui-pick')).toBe('Plan');
    expect(await view.added(page)).toHaveLength(1);
  });

  it('draws all of a button that changes shade when it\'s pressed, before the sharp picture comes', async () => {
    const page = await open('ui-press', '/quiet');
    const { x, y } = (await surface(page).boundingBox())!;
    // Its border changes a lot and its inside a little, and seven rows of it reach into tiles that have none of its sides.
    await (await remote('ui-press')).addStyleTag({ content: 'button{top:89px;width:200px;border:1px solid #d1d5db}button:hover{border-color:#111827}' });
    await page.waitForTimeout(2_000);
    const { x: left, y: top, width, height } = (await (await remote('ui-press')).locator('button').boundingBox())!;
    // The shades along the button above its word, and down it beside the word, for as long as it takes to be sharp again.
    await page.evaluate(strips => {
      const canvas = document.querySelector<HTMLCanvasElement>('.ri-browser-page canvas')!;
      const look = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!;
      const shades: number[][] = [];
      Object.assign(window, { shades });
      (function next() {
        const scale = canvas.width / canvas.getBoundingClientRect().width;
        shades.push(strips.flatMap(([left, top, right, bottom]) => {
          const down = right - left < bottom - top;
          const [width, height] = [right - left, bottom - top];
          look.canvas.width = width; look.canvas.height = height;
          look.drawImage(canvas, left * scale, top * scale, width * scale, height * scale, 0, 0, width, height);
          const { data } = look.getImageData(0, 0, width, height);
          const parts = Array.from({ length: Math.floor((down ? height : width) / 4) }, () => ({ sum: 0, of: 0 }));
          for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) { const part = parts[Math.floor((down ? y : x) / 4)]; if (part) { part.sum += data[(y * width + x) * 4]; part.of++; } }
          return parts.map(({ sum, of }) => Math.round(sum / of));
        }));
        if (shades.length < 90) requestAnimationFrame(next);
      })();
    }, [[4, 3, width - 4, 6], [40, 3, 44, height - 3]].map(([x0, y0, x1, y1]) => [left + x0, top + y0, left + x1, top + y1].map(Math.round)));
    await page.mouse.move(x + 120, y + 105);
    await page.waitForTimeout(1_600);
    const shades = await page.evaluate(() => (window as unknown as { shades: number[][] }).shades);
    expect(Math.max(...shades.at(-1)!)).toBeLessThan(240);
    expect(shades.filter(row => Math.max(...row) - Math.min(...row) > 10)).toEqual([]);
  });

  it('says passkeys don\'t work when a site wants one, and leaves the page to them', async () => {
    const page = await open('ui-passkey', '/passkey');
    expect(await notice(page).count()).toBe(0);
    await click(page, 100, 40);
    await notice(page).filter({ hasText: 'Passkeys don\'t work here yet.' }).waitFor();
    // The site hears it at once too, and can offer something else.
    await expect.poll(async () => (await remote('ui-passkey')).title()).toBe('NotAllowedError');
    expect(await page.evaluate(() => document.querySelector('.ri-browser-notice')!.getBoundingClientRect().top >= document.querySelector('.ri-browser-page')!.getBoundingClientRect().bottom)).toBe(true);
    await page.getByRole('button', { name: 'Close', exact: true }).click();
    await notice(page).waitFor({ state: 'detached' });

    // Each page is asked about on its own.
    await (await remote('ui-passkey')).reload();
    await expect.poll(async () => (await remote('ui-passkey')).title()).toBe('Sign in');
    await page.waitForTimeout(300);
    expect(await notice(page).count()).toBe(0);
    await click(page, 100, 40);
    await notice(page).filter({ hasText: 'Passkeys' }).waitFor();
  });

  it('says so too when an agent asked them to sign in, and they can still hand back', async () => {
    const page = await open('ui-passkey-asked', '/passkey', IPHONE);
    const asked = await remote('ui-passkey-asked');
    askPerson(tabOf(asked), { ...planning, id: 'request-key', reason: 'Sign in to Northwind' });
    await notice(page).getByRole('button', { name: 'Take over' }).tap();
    await notice(page).getByText('Planning is waiting').waitFor();
    await tap(page, 100, 40);
    const words = notice(page).getByText('Passkeys don\'t work here yet.');
    await words.waitFor();
    // All of it fits, next to both buttons.
    expect(await words.evaluate(text => text.scrollHeight - text.clientHeight)).toBeLessThanOrEqual(1);
    await notice(page).getByRole('button', { name: 'Hand back' }).tap();
    await expect.poll(() => tabControl(tabOf(asked)).state).toBe('free');
  });

  it('puts what they draw on a page in the chat, with what was under it', async () => {
    const page = await open('ui-draw', '/quiet', { beside: true });
    const { x, y } = (await surface(page).boundingBox())!;
    const line = async (...points: Array<[number, number]>) => {
      await page.mouse.move(x + points[0][0], y + points[0][1]);
      await page.mouse.down();
      for (const [left, top] of points.slice(1)) await page.mouse.move(x + left, y + top, { steps: 6 });
      await page.mouse.up();
    };
    const lines = () => page.locator('.ri-browser-ink path').count().then(count => count / 2);
    const bar = pickBar(page);
    await page.getByRole('button', { name: 'Pick something for the chat' }).click();
    // Nothing moved to make room for it.
    expect(await surface(page).boundingBox()).toMatchObject({ x, y });
    await bar.getByRole('button', { name: 'Draw' }).click();
    const add = bar.getByRole('button', { name: 'Add to chat' });
    expect(await add.isDisabled()).toBe(true);
    // Around the button, and a line they take back.
    await line([90, 90], [180, 90], [180, 142], [90, 142], [90, 92]);
    await line([300, 200], [500, 200]);
    expect(await lines()).toBe(2);
    await bar.getByRole('button', { name: 'Undo' }).click();
    expect(await lines()).toBe(1);
    await line([300, 200], [400, 240]);
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+z' : 'Control+z');
    expect(await lines()).toBe(1);
    // It didn't get there the first time, and what they drew is still here.
    await page.route('**/api/attachments', route => route.fulfill({ status: 500, json: { error: 'Try again in a moment.' } }), { times: 1 });
    await add.click();
    await page.getByText('Try again in a moment.').waitFor();
    expect([await lines(), (await view.added(page)).length]).toEqual([1, 0]);
    expect(view.complaints.splice(0)).toEqual([expect.stringContaining('500')]);
    // Changing their mind while it's on its way there is still changing their mind.
    let arrive = () => {};
    const slow = new Promise<void>(resolve => { arrive = resolve; });
    let arrived = () => {};
    const answered = new Promise<void>(resolve => { arrived = resolve; });
    await page.route('**/api/attachments', async route => { await slow; await route.fallback(); arrived(); }, { times: 1 });
    await add.click();
    await bar.getByText('Adding it to the chat').waitFor();
    await bar.getByRole('button', { name: 'Cancel' }).click();
    await bar.waitFor({ state: 'detached' });
    arrive(); await answered;
    await page.waitForTimeout(300);
    expect(await view.added(page)).toEqual([]);
    await page.getByRole('button', { name: 'Pick something for the chat' }).click();
    await bar.getByRole('button', { name: 'Draw' }).click();
    await line([90, 90], [180, 90], [180, 142], [90, 142], [90, 92]);
    await add.click();
    await expect.poll(() => view.added(page)).toHaveLength(1);
    expect((await view.added(page))[0]).toEqual([
      { type: 'snippet', title: 'Drawing on Quiet', text: `I drew on the page "Quiet" (${site.origin}/quiet). The blue lines in the picture are mine.\nUnder them: Edit button`, files: [expect.objectContaining({ mimeType: 'image/png' })] },
    ]);
    // The page itself is in it, however soon after it loaded they began.
    expect(await darkest(page, { x: 104, y: 104, width: 60, height: 24 })).toBeLessThan(150);
    const [red, , blue] = (await pictured(page, 135, 90)).at;
    expect(blue - red).toBeGreaterThan(150);
    expect(Math.min(...(await pictured(page, 400, 200)).at)).toBeGreaterThan(250);
    await bar.waitFor({ state: 'detached' });

    // Changed their mind. The page gets none of it.
    await page.getByRole('button', { name: 'Pick something for the chat' }).click();
    await bar.getByRole('button', { name: 'Draw' }).click();
    await line([10, 10], [200, 100]);
    await page.keyboard.press('Escape');
    await bar.waitFor({ state: 'detached' });
    expect(await view.added(page)).toHaveLength(1);
    expect(await (await remote('ui-draw')).evaluate(() => getSelection()?.toString())).toBe('');
  });

  it('sends the page as it is when they start, not as it was before the closer look on its way', async () => {
    const page = await open('ui-hold', '/quiet', { beside: true });
    const theirs = await remote('ui-hold');
    const row = theirs.locator('#row');
    await page.waitForTimeout(2_000);
    view.slow(150, 100);
    try {
      await row.evaluate(row => row.classList.add('on'));
      await expect.poll(async () => (await pixel(page, 190, 6))[0], { interval: 20 }).toBeLessThan(240);
      // It's asked for after 350 ms, and it takes 300 to come.
      await page.waitForTimeout(420);
      await row.evaluate(row => { row.style.background = '#000'; });
      await page.getByRole('button', { name: 'Pick something for the chat' }).click();
      await surface(page).hover({ position: { x: 300, y: 200 } });
      await page.locator('[data-outline="page"]').waitFor();
      await surface(page).click({ position: { x: 300, y: 200 } });
      await expect.poll(() => view.added(page)).toHaveLength(1);
      expect(await darkest(page, { x: 180, y: 8, width: 12, height: 12 })).toBeLessThan(30);
    } finally { view.slow(0, Infinity); }
  });

  it('takes an area they drag over, from a page that holds still for it', async () => {
    const page = await open('ui-area', '/moving', { beside: true });
    await page.getByRole('button', { name: 'Pick something for the chat' }).click();
    const { x, y } = (await surface(page).boundingBox())!;
    await page.mouse.move(x + 40, y + 50);
    // It's outlined once the page holds still, which waits for a sharp picture.
    await page.locator('.ri-browser-outline').waitFor();
    await page.mouse.down();
    await page.mouse.move(x + 260, y + 170, { steps: 5 });
    const picture = () => page.locator('.ri-browser-page canvas').evaluate((canvas: HTMLCanvasElement) => canvas.toDataURL());
    const before = await picture();
    await new Promise(resolve => setTimeout(resolve, 600));
    expect(await picture()).toBe(before);
    await page.mouse.up();
    await expect.poll(() => view.added(page)).toHaveLength(1);
    expect((await view.added(page))[0][0]).toMatchObject({ type: 'snippet', text: expect.stringContaining('220 by 120 pixels.') });
    // And moves again after.
    await expect.poll(picture).not.toBe(before);

    // Changed their mind before it held still, over and over. It goes on moving.
    const button = page.getByRole('button', { name: 'Pick something for the chat' });
    for (const ms of [0, 60, 120, 200, 300, 400]) {
      await button.click();
      await new Promise(resolve => setTimeout(resolve, ms));
      await page.keyboard.press('Escape');
      await new Promise(resolve => setTimeout(resolve, 900));
      const now = await picture();
      await expect.poll(picture, { message: `after ${ms} ms` }).not.toBe(now);
    }
  });

  it('records what they do on a page for the chat, as a video, its moments and words', async () => {
    const page = await open('ui-record', '/keys', { beside: true });
    const more = async (label: string) => { await page.getByRole('button', { name: 'More' }).click(); await page.getByRole('menuitem', { name: label }).click(); };
    await more('Record for the chat');
    const stop = page.getByRole('button', { name: 'Stop recording' });
    await stop.waitFor();
    // One thing at a time.
    expect(await page.getByRole('button', { name: 'Pick something for the chat' }).count()).toBe(0);
    await new Promise(resolve => setTimeout(resolve, 700));
    await click(page, 100, 45);
    await page.keyboard.type('Plan');
    await expect.poll(async () => (await remote('ui-record')).evaluate(() => (document.querySelector('#box') as HTMLInputElement).value)).toBe('Plan');
    await expect.poll(() => stop.textContent()).toContain('0:02');
    await stop.click();
    await expect.poll(() => view.added(page), { timeout: 10_000 }).toHaveLength(1);
    await stop.waitFor({ state: 'detached' });
    const [words, ...others] = (await view.added(page))[0];
    expect(others).toEqual([]);
    expect(words).toMatchObject({
      type: 'snippet', title: expect.stringMatching(/^Recording 0:0[2-4]$/),
      files: [{ originalName: expect.stringMatching(/recording\.(mp4|webm)$/) }, { mimeType: 'image/jpeg' }],
    });
    const { text } = words as { text: string };
    expect(text).toMatch(/1\. 0:00 The start, on the page .*\/keys\)\n2\. 0:0[01] I clicked\n3\. 0:0[2-4] The end$/);
    // Nothing they typed is in the words.
    expect(text).not.toContain('Plan');
    // It plays, and is as wide as the page. The picture is sent along with it, and can get there first.
    const film = view.uploads.findLast(({ type }) => type.startsWith('video/'))!;
    const seconds = await page.evaluate(async data => {
      const player = document.createElement('video');
      player.src = data;
      await new Promise((resolve, reject) => { player.onloadedmetadata = resolve; player.onerror = () => reject(new Error('It doesn\'t play')); });
      return [player.duration, player.videoWidth];
    }, `data:${film.type};base64,${Buffer.from(await film.arrayBuffer()).toString('base64')}`);
    if (film.type === 'video/mp4') expect(seconds[0]).toBeGreaterThan(1.8);
    expect(seconds[1]).toBe(960);
  });

  it('keeps a recording they walk away from', async () => {
    const page = await open('ui-record-left', '/moving', { beside: true });
    await page.getByRole('button', { name: 'More' }).click();
    await page.getByRole('menuitem', { name: 'Record for the chat' }).click();
    await new Promise(resolve => setTimeout(resolve, 900));
    await page.evaluate(() => (window as unknown as { leave: () => void }).leave());
    await expect.poll(() => view.added(page), { timeout: 10_000 }).toHaveLength(1);
  });

  it('picks from an agent\'s page while it works, and with a finger', async () => {
    const page = await open('ui-pick-phone', '/keys', { beside: true, ...IPHONE });
    let finish = () => {};
    const step = withAgentTurn('ui-pick-phone', planning, async () => ({ tab: tabOf(await remote('ui-pick-phone')) }), () => new Promise<void>(resolve => { finish = resolve; }));
    await notice(page).getByText('Planning is using this page').waitFor();
    await page.getByRole('button', { name: 'More' }).tap();
    await page.getByRole('menuitem', { name: 'Pick something for the chat' }).tap();
    await pickBar(page).getByText('Tap something, or drag').waitFor();
    await tap(page, 100, 45);
    await expect.poll(() => view.added(page)).toHaveLength(1);
    await notice(page).getByText('Planning is using this page').waitFor();
    // And draws with one.
    await page.getByRole('button', { name: 'More' }).tap();
    await page.getByRole('menuitem', { name: 'Pick something for the chat' }).tap();
    await pickBar(page).getByRole('button', { name: 'Draw' }).tap();
    await tap(page, 100, 45);
    await pickBar(page).getByRole('button', { name: 'Add to chat' }).tap();
    await expect.poll(() => view.added(page)).toHaveLength(2);
    finish();
    await step;
  });

  it('finds words on the page, from the keyboard or the menu, and marks them there', async () => {
    const page = await open('ui-find', '/still');
    const there = await remote('ui-find');
    await there.evaluate(() => { document.body.innerHTML = Array.from({ length: 30 }, (_, row) => `<p style="height:80px">Order ${row}${row % 10 ? '' : ', Harbor Cafe'}</p>`).join(''); });
    const marked = () => there.evaluate(() => ([...(CSS.highlights.get('ri-find-at') ?? [])] as Range[]).map(range => range.startContainer.parentElement!.textContent)[0] ?? null);
    const bar = page.getByRole('search', { name: 'Find on page' });
    const field = bar.getByRole('textbox');

    await click(page, 300, 300);
    await page.keyboard.press('ControlOrMeta+f');
    await expect.poll(() => field.evaluate(el => el === document.activeElement)).toBe(true);
    await page.keyboard.type('harbor');
    await bar.getByText('1 of 3').waitFor();
    await page.keyboard.press('Enter');
    await bar.getByText('2 of 3').waitFor();
    expect(await marked()).toBe('Order 10, Harbor Cafe');
    expect(await there.evaluate(() => scrollY)).toBeGreaterThan(100);
    await page.keyboard.press('Shift+Enter');
    await bar.getByText('1 of 3').waitFor();
    await bar.getByRole('button', { name: 'Previous match' }).click();
    await bar.getByText('3 of 3').waitFor();
    await field.fill('nowhere');
    await bar.getByText('No matches').waitFor();
    expect(await bar.getByRole('button', { name: 'Next match' }).isDisabled()).toBe(true);
    await field.press('Escape');
    await bar.waitFor({ state: 'detached' });
    await expect.poll(() => there.evaluate(() => CSS.highlights.size)).toBe(0);
    // The page has the keyboard again.
    await expect.poll(() => page.evaluate(() => document.activeElement?.getAttribute('aria-label'))).toBe('Type on the page');

    await page.getByRole('button', { name: 'More' }).click();
    await page.getByRole('menuitem', { name: 'Find on page' }).click();
    await expect.poll(() => field.evaluate(el => el === document.activeElement)).toBe(true);
    // Another page, and it's done with.
    await go(page, 'ui-find', '/keys');
    await bar.waitFor({ state: 'detached' });
  });

  it('leaves a page alone while an agent has it, and finds with a finger', async () => {
    const page = await open('ui-find-phone', '/still', IPHONE);
    let finish = () => {};
    const step = withAgentTurn('ui-find-phone', planning, async () => ({ tab: tabOf(await remote('ui-find-phone')) }), () => new Promise<void>(resolve => { finish = resolve; }));
    await notice(page).getByText('Planning is using this page').waitFor();
    await page.getByRole('button', { name: 'More' }).tap();
    expect(await page.getByRole('menuitem', { name: 'Find on page' }).getAttribute('aria-disabled')).toBe('true');
    await page.keyboard.press('Escape');
    finish();
    await step;
    await page.getByRole('button', { name: 'Take over' }).tap();
    await page.getByRole('button', { name: 'More' }).tap();
    await page.getByRole('menuitem', { name: 'Find on page' }).tap();
    const bar = page.getByRole('search', { name: 'Find on page' });
    await bar.getByRole('textbox').fill('moves');
    await bar.getByText(/^1 of \d+$/).waitFor();
    await bar.getByRole('button', { name: 'Close' }).tap();
    await bar.waitFor({ state: 'detached' });
  });

  it('has nothing to pick with when it isn\'t beside a chat, or there\'s no page', async () => {
    const alone = await open('ui-alone', '/keys');
    expect(await alone.getByRole('button', { name: 'Pick something for the chat' }).count()).toBe(0);
    const blank = await open('ui-blank', undefined, { beside: true });
    expect(await blank.getByRole('button', { name: 'Pick something for the chat' }).count()).toBe(0);
  });

  it('comes back by itself after the connection drops', async () => {
    const page = await open('ui-drop', '/keys');
    await click(page, 100, 60);
    await page.keyboard.type('before');
    await expect.poll(() => box('ui-drop')).toBe('before');
    view.drop();
    await expect.poll(async () => { await page.keyboard.type('.'); return box('ui-drop'); }, { timeout: 15_000, interval: 300 }).toMatch(/^before\.+$/);
    view.complaints.splice(0); // Chromium notes the dropped socket itself.
  });

  it('says when the browser was closed, and opens it again', async () => {
    const page = await open('ui-closed', '/still');
    await closeBrowser('ui-closed');
    await page.getByText('The browser is closed').waitFor();
    // Coming back to Ri isn't asking for it.
    await look(page, 'visible');
    await page.waitForTimeout(500);
    expect(await isBrowserOpen('ui-closed')).toBe(false);
    await page.getByRole('button', { name: 'Open it again' }).click();
    await page.locator('[data-browser-page="ready"]').waitFor({ timeout: 25_000 });
  });

  it('is there at once when they come back to Ri', async () => {
    const page = await open('ui-away', '/keys');
    await look(page, 'hidden');
    // The connection ends after a few seconds, and nothing tries again while nobody is looking.
    await page.waitForTimeout(9_000);
    const back = Date.now();
    await look(page, 'visible');
    await expect.poll(async () => { await click(page, 100, 60); await page.keyboard.type('x'); return box('ui-away'); }, { interval: 100 }).toMatch(/x/);
    expect(Date.now() - back).toBeLessThan(2_500);
    expect(await notice(page).count()).toBe(0);
  }, 60_000);

  it('works on a phone: a tap opens the keyboard on a field, and a swipe scrolls', async () => {
    const page = await open('ui-phone', '/login', IPHONE);
    const typing = () => page.evaluate(() => document.activeElement?.classList.contains('ri-browser-keys') ?? false);
    await expect.poll(async () => { await tap(page, 100, 44); return typing(); }).toBe(true);
    // What an on-screen keyboard sends: words, not keys.
    await page.locator('.ri-browser-keys').evaluate((field: HTMLTextAreaElement) => {
      const put = (value: string) => { field.value = value; field.dispatchEvent(new InputEvent('input', { bubbles: true })); };
      const start = field.value;
      put(`${start}s`); put(`${start}sa`); put(`${start}saw`); put(`${start}sam`); put(`${start}sam@northwind.test`);
      // Backspace, past what this field knows about.
      put(start.slice(0, -1));
    });
    await expect.poll(async () => (await remote('ui-phone')).locator('#email').inputValue()).toBe('');
    await page.locator('.ri-browser-keys').evaluate((field: HTMLTextAreaElement) => { field.value += 'ana'; field.dispatchEvent(new InputEvent('input', { bubbles: true })); });
    await expect.poll(async () => (await remote('ui-phone')).locator('#email').inputValue()).toBe('ana');
    await tap(page, 100, 400);
    await expect.poll(typing).toBe(false);

    await go(page, 'ui-phone', '/long');
    expect((await remote('ui-phone')).viewportSize() ?? await (await remote('ui-phone')).evaluate(() => innerWidth)).toBe(390);
    const at = (await surface(page).boundingBox())!;
    const finger = await page.context().newCDPSession(page);
    const move = (type: 'touchStart' | 'touchMove' | 'touchEnd', y: number) => finger.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x: 180, y: at.y + y }] });
    await move('touchStart', 400);
    for (let y = 390; y >= 100; y -= 29) await move('touchMove', y);
    await move('touchEnd', 100);
    await expect.poll(async () => (await remote('ui-phone')).evaluate(() => scrollY)).toBeGreaterThan(200);
  });

  it('puts the tabs, the address and everything else under the thumb', async () => {
    const page = await open('ui-bar', '/still', IPHONE);
    const bar = page.getByRole('navigation', { name: 'Browser controls' });
    await bar.getByRole('button', { name: '1 tab' }).tap();
    await page.getByRole('dialog', { name: 'Tabs' }).getByRole('button', { name: 'New tab' }).tap();
    await bar.getByRole('button', { name: '2 tabs' }).waitFor();
    await go(page, 'ui-bar', '/login');
    await bar.getByRole('button', { name: 'More' }).tap();
    await page.getByRole('menuitem', { name: 'Reload' }).tap();
    await bar.getByRole('button', { name: '2 tabs' }).tap();
    await page.getByRole('dialog', { name: 'Tabs' }).getByRole('button', { name: 'Close Still' }).tap();
    await expect.poll(async () => page.getByRole('dialog', { name: 'Tabs' }).getByRole('button', { name: /^Close / }).count()).toBe(1);
  });

  it('hands the page a file from this device, through this device\'s own picker', async () => {
    const page = await open('ui-files', '/attach');
    const [picker] = await Promise.all([page.waitForEvent('filechooser'), click(page, 100, 44)]);
    expect(picker.isMultiple()).toBe(false);
    expect(await picker.element().getAttribute('accept')).toBe('.pdf,text/plain');
    // More than one piece of it.
    await picker.setFiles({ name: 'Plan for Ada.txt', mimeType: 'text/plain', buffer: Buffer.alloc(2_000_000, 'a') });
    await page.getByText('Sending Plan for Ada.txt').waitFor();
    await expect.poll(async () => (await remote('ui-files')).title()).toBe('Got Plan for Ada.txt 2000000');
    await page.getByRole('alertdialog').waitFor({ state: 'detached' });
    // Then the keys go to the page again, or Escape would close the whole panel.
    const typing = () => page.evaluate(() => document.activeElement?.getAttribute('aria-label'));
    await expect.poll(typing).toBe('Type on the page');

    // Closing the picker is an answer too, and they can ask again.
    const [second] = await Promise.all([page.waitForEvent('filechooser'), click(page, 100, 100)]);
    expect(second.isMultiple()).toBe(true);
    await second.element().dispatchEvent('cancel');
    await page.getByRole('alertdialog').waitFor({ state: 'detached' });
    await expect.poll(typing).toBe('Type on the page');
    await click(page, 100, 156);
    await page.getByRole('alertdialog', { name: /wants a folder/ }).getByRole('button', { name: 'OK' }).click();
    await page.getByRole('alertdialog').waitFor({ state: 'detached' });
    await expect.poll(typing).toBe('Type on the page');

    const dropped = await page.evaluateHandle(() => { const data = new DataTransfer(); data.items.add(new File(['All good'], 'notes.txt')); return data; });
    const box = (await surface(page).boundingBox())!;
    const at = { clientX: box.x + 200, clientY: box.y + 280, dataTransfer: dropped };
    await surface(page).dispatchEvent('dragover', at);
    await page.locator('.ri-browser-drop').waitFor();
    await surface(page).dispatchEvent('drop', at);
    await expect.poll(async () => (await remote('ui-files')).title()).toBe('Got notes.txt 8 All good');
    expect(await page.locator('.ri-browser-drop').count()).toBe(0);
  });

  it('keeps waiting for a file through a lost connection', async () => {
    const page = await open('ui-files-away', '/attach', IPHONE);
    const [picker] = await Promise.all([page.waitForEvent('filechooser'), tap(page, 100, 44)]);
    view.drop();
    await picker.setFiles({ name: 'photo.txt', mimeType: 'text/plain', buffer: Buffer.from('From the phone') });
    await expect.poll(async () => (await remote('ui-files-away')).title(), { timeout: 15_000 }).toBe('Got photo.txt 14 From the phone');
    view.complaints.splice(0);
  });

  it('lists what was downloaded, with how far each one is', async () => {
    const page = await open('ui-downloads', '/export');
    const button = page.getByRole('button', { name: /^Downloads/ });
    expect(await button.count()).toBe(0);
    await click(page, 60, 44);
    await page.getByRole('button', { name: 'Downloads, 1 in progress' }).click();
    await page.getByText('195.3 KiB of 390.6 KiB').waitFor();
    site.release();
    await page.getByText(/^390\.6 KiB from 127\.0\.0\.1/).waitFor();
    const saved = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Save export.bin to this device' }).click();
    expect((await saved).url()).toMatch(/\.bin\?download=1&name=export\.bin$/);
    await page.getByRole('button', { name: 'Clear the list' }).click();
    await page.getByText('Nothing downloaded').waitFor();
    await page.keyboard.press('Escape');
    await button.waitFor({ state: 'detached' });
    await click(page, 60, 44);
    await page.getByRole('button', { name: 'Downloads, 1 in progress' }).waitFor();
    site.release();
    await page.getByText('export.bin downloaded').waitFor();
    view.complaints.splice(0);
  });

  it('plays what the page plays, until it is muted', async () => {
    const page = await open('ui-sound');
    // What the speakers would get.
    await page.evaluate(() => {
      const connect = AudioNode.prototype.connect as (this: AudioNode, to: AudioNode) => AudioNode;
      AudioNode.prototype.connect = function (this: AudioNode, to: AudioNode) {
        const context = this.context as AudioContext & { heard?: AnalyserNode };
        if (to === context.destination && !(this instanceof AnalyserNode)) {
          if (!context.heard) { context.heard = context.createAnalyser(); context.heard.fftSize = 8192; connect.call(context.heard, to); Object.assign(window, { heard: context.heard }); }
          return connect.call(this, context.heard);
        }
        return connect.call(this, to);
      } as typeof AudioNode.prototype.connect;
    });
    await go(page, 'ui-sound', '/tone');
    expect(await page.getByRole('button', { name: 'Mute' }).count()).toBe(0);
    await click(page, 100, 44);
    /** The loudest pitch, and how long it went without a break, over a second. */
    const pitch = () => page.evaluate(async () => {
      const heard = (window as unknown as { heard?: AnalyserNode }).heard;
      if (!heard) return { hertz: 0, gaps: -1 };
      const bins = new Float32Array(heard.frequencyBinCount), wave = new Float32Array(1024);
      let gaps = 0;
      for (let i = 0; i < 50; i++) { await new Promise(resolve => setTimeout(resolve, 20)); heard.getFloatTimeDomainData(wave); if (Math.max(...wave) < 0.05) gaps++; }
      heard.getFloatFrequencyData(bins);
      return { hertz: bins.indexOf(Math.max(...bins)) * heard.context.sampleRate / heard.fftSize, gaps };
    });
    await expect.poll(async () => Math.round((await pitch()).hertz / 10) * 10, { timeout: 10_000 }).toBe(440);
    // One hiccup on a busy computer is seven of these. Sound that keeps breaking up never has a clean second.
    await expect.poll(async () => (await pitch()).gaps, { timeout: 15_000 }).toBeLessThan(5);
    await page.getByRole('button', { name: 'Mute' }).click();
    await page.getByRole('button', { name: 'Unmute' }).click();
    await expect.poll(async () => Math.round((await pitch()).hertz / 10) * 10, { timeout: 10_000 }).toBe(440);
    await click(page, 100, 44);
    await page.getByRole('button', { name: 'Mute' }).waitFor({ state: 'detached' });
  });

  it('goes to the computer they\'re at for what isn\'t on the Home, and on a phone says so', async () => {
    setLocalApps({ computer: 'Studio Mac', apps: [] });
    const gone = await startTestSite();
    await gone.close();
    const { host } = new URL(gone.origin);
    const laptop = await view.open({ away: true, profile: 'ui-links', link: `${gone.origin}/` });
    pages.push(laptop);
    const [opened] = await Promise.all([laptop.context().waitForEvent('page'), laptop.getByRole('link').click()]);
    await opened.close();
    // A chat on their own laptop means the laptop, even when the Home has something at that port too.
    const own = await view.open({ away: true, profile: 'ui-links', link: `${site.origin}/login`, runsOn: 'MacBook' });
    pages.push(own);
    const [here] = await Promise.all([own.context().waitForEvent('page'), own.getByRole('link').click()]);
    await here.waitForURL(`${site.origin}/login`);

    for (const [options, words] of [
      [{ link: `${gone.origin}/` }, `Nothing is running at ${host} on Studio Mac right now.`],
      [{ link: `${site.origin}/login`, runsOn: 'MacBook' }, `${new URL(site.origin).host} is on MacBook. Open it there.`],
    ] as const) {
      const phone = await view.open({ away: true, profile: 'ui-links', ...options, ...IPHONE });
      pages.push(phone);
      await phone.getByRole('link').click();
      await phone.getByText(words).waitFor();
      expect(phone.context().pages()).toHaveLength(1);
    }
  }, 60_000);

  // Last, since it leaves a page in the person's own browser, where the others expect none.
  it('opens a link to an app on the Home from another device', async () => {
    setLocalApps({ computer: 'Studio Mac', apps: [{ url: `${site.origin}/`, port: Number(new URL(site.origin).port), name: 'Shop', runBy: null }] });
    try {
      const phone = await view.open({ away: true, link: `${site.origin}/login` });
      pages.push(phone);
      await phone.getByRole('region', { name: 'Running on Studio Mac' }).waitFor();
      await phone.getByRole('link').click();
      await phone.getByRole('tab', { name: 'Sign in' }).waitFor();
      expect(phone.context().pages()).toHaveLength(1);
      // It needn't be in the list. Its front page may be missing, or still being built.
      setLocalApps({ computer: 'Studio Mac', apps: [] });
      await phone.getByRole('link').click();
      await expect.poll(() => phone.getByRole('tab', { name: 'Sign in' }).count()).toBe(2);
    } finally { setLocalApps({ computer: 'Studio Mac', apps: [] }); }
  });
});
