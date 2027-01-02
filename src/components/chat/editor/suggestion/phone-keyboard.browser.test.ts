/**
 * The `/` and `@` menus above a phone's keyboard. A chat's message box is at
 * the bottom of the screen, so the phone pans the page up to keep it in view,
 * and every menu in a chat stayed hidden on an iPhone while that lasted
 * (`visible-platform.ts`). The real suggestion plugin and renderer, in the
 * page and in the dialogs an editor can be in, in Chromium and WebKit.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { build } from 'esbuild';
import { chromium, webkit, type Browser, type Page } from 'playwright-core';
import type {} from '@/test/browser/suggestion-popup';
import { testTimeouts } from '@/test/fixtures/browser-timeouts';
import { addPhoneKeyboard, raisePhoneKeyboard, visibleArea } from '@/test/fixtures/phone-keyboard';

const engines = [['chromium', chromium], ['webkit', webkit]] as const;
const KEYBOARD = 336;

// Where an editor can be: the page itself (a chat), a dialog that fills it
// (New chat), and one that moved into place, which `position: fixed` counts from.
const hosts = ['body', 'plain-dialog', 'slideout'];

const styles = `
  * { box-sizing: border-box }
  body { margin: 0; font: 16px sans-serif }
  .host { position: fixed; inset: 0; overflow: hidden }
  .slideout { transform: translateY(0) }
  .scroll { height: 100%; overflow: auto }
  .before { height: calc(100% - 70px) }
  .after { height: 900px }
  .ProseMirror { outline: none; min-height: 50px }
  p { margin: 0; line-height: 24px }
  .menu { max-height: 320px; overflow: auto }
  .menu button { display: block; width: 100%; height: 32px }
`;

let bundle: string;
beforeAll(async () => {
  const built = await build({
    entryPoints: ['src/test/browser/suggestion-popup.tsx'], absWorkingDir: process.cwd(), bundle: true, platform: 'browser', format: 'iife', write: false,
    define: { 'process.env.NODE_ENV': '"development"' }, jsx: 'automatic', logLevel: 'silent',
  });
  bundle = built.outputFiles[0].text;
}, 120_000);

async function open(browser: Browser, host: string, menu: 'mention' | 'slash') {
  const context = await browser.newContext({ viewport: { width: 393, height: 759 }, hasTouch: true, isMobile: true });
  await addPhoneKeyboard(context);
  const page = await context.newPage();
  testTimeouts(page, 6_000);
  await page.route('http://editor.test/**', (route) => route.fulfill(route.request().url().includes('bundle.js')
    ? { contentType: 'text/javascript', body: bundle }
    : { contentType: 'text/html', body: `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><style>${styles}</style></head><body><script src="/bundle.js"></script></body></html>` }));
  await page.goto(`http://editor.test/?mode=${host}&menu=${menu}`);
  await page.waitForFunction(() => 'suggestionPopupFixture' in window);
  return { page, close: () => context.close() };
}

const popup = (page: Page) => page.locator('.slash-command-popup');
const rects = (page: Page) => page.evaluate(() => {
  const at = (selector: string) => {
    const { top, bottom } = document.querySelector(selector)!.getBoundingClientRect();
    return { top, bottom };
  };
  return { menu: at('.slash-command-popup'), trigger: at('[data-decoration-id]') };
});

/** Showing, whole, against the character that opened it, once it has settled there. */
async function opensBesideTrigger(page: Page) {
  await popup(page).getByRole('button', { name: 'Result 1', exact: true }).waitFor();
  await expect.poll(async () => {
    const area = await visibleArea(page);
    const { menu, trigger } = await rects(page);
    return {
      inView: menu.top >= area.top && menu.bottom <= area.bottom,
      besideTrigger: Math.min(Math.abs(trigger.top - menu.bottom), Math.abs(menu.top - trigger.bottom)) < 10,
    };
  }).toEqual({ inView: true, besideTrigger: true });
}

describe.each(engines)('a suggestion menu above a phone keyboard in %s', (_name, engine) => {
  let browser: Browser;
  beforeAll(async () => { browser = await engine.launch({ headless: true }); }, 60_000);
  afterAll(async () => { await browser?.close(); });

  it.each(hosts.flatMap((host) => (['mention', 'slash'] as const).map((menu) => ({ host, menu }))))('shows the $menu menu for a box at the bottom of a $host', async ({ host, menu }) => {
    const { page, close } = await open(browser, host, menu);
    try {
      await raisePhoneKeyboard(page, KEYBOARD, (await page.locator('.ProseMirror').boundingBox())!.y + 50);
      expect(await page.evaluate(() => window.visualViewport!.offsetTop)).toBeGreaterThan(200);
      await page.evaluate(() => window.suggestionPopupFixture.open());
      await opensBesideTrigger(page);
      // More results than fit scroll in the room there is.
      await page.evaluate(() => window.suggestionPopupFixture.open('large'));
      await opensBesideTrigger(page);
      await popup(page).getByRole('button', { name: 'Result 2', exact: true }).tap();
      await expect.poll(() => page.locator('.ProseMirror').innerText()).toContain('Result 2');
    } finally { await close(); }
  }, 30_000);

  it('follows its box as the keyboard comes up and goes, and hides when the box scrolls away', async () => {
    const { page, close } = await open(browser, 'body', 'mention');
    try {
      await page.evaluate(() => window.suggestionPopupFixture.open());
      await opensBesideTrigger(page);
      await raisePhoneKeyboard(page, KEYBOARD, (await page.locator('.ProseMirror').boundingBox())!.y + 50);
      await opensBesideTrigger(page);
      await page.locator('.scroll').evaluate((element) => { element.scrollTop = 800; });
      await expect.poll(() => popup(page).evaluate((element) => getComputedStyle(element).visibility)).toBe('hidden');
      await page.locator('.scroll').evaluate((element) => { element.scrollTop = 0; });
      await opensBesideTrigger(page);
      await page.evaluate(() => window.setPhoneKeyboard(0, 0));
      await opensBesideTrigger(page);
    } finally { await close(); }
  }, 30_000);
});
