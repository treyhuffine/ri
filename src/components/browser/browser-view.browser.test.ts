/**
 * The Browser view as a person uses it: the real screen, the real socket with a
 * network's delay on it, and a real browser on the other side. What it shows
 * and what reaches the page are checked in that other browser, not in the state.
 */
import { devices, type Page } from 'playwright-core';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { BROWSER_SETUP_MS } from '@/test/fixtures/browser-timeouts';
import { startTestSite, type TestSite } from '@/test/fixtures/browser-site';
import { startBrowserViewPage, type BrowserViewPage } from '@/test/fixtures/browser-view-page';
import { testChromiumPath } from '@/test/fixtures/test-chromium';
import { askPerson, browserControl, setBrowserHandBack, withAgentTurn } from '@/lib/browser/control';
import { closeBrowser, isBrowserOpen } from '@/lib/browser/session';

const chromium = testChromiumPath();
const { viewport, userAgent, deviceScaleFactor, isMobile, hasTouch } = devices['iPhone 14'];
const IPHONE = { viewport, userAgent, deviceScaleFactor, isMobile, hasTouch };
const planning = { name: 'Planning', chat: 'chat-planning' };

describe.skipIf(!chromium)('the Browser view, from the screen to the page', () => {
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

  it('leaves an agent to it, and takes over between its steps', async () => {
    const page = await open('ui-control', '/keys');
    let finish = () => {};
    const step = withAgentTurn('ui-control', planning, () => new Promise<void>(resolve => { finish = resolve; }));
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
    expect(browserControl('ui-control').state).toBe('agent');
  });

  it('says what an agent asked for, and hands back when it\'s done', async () => {
    const page = await open('ui-asked', '/login');
    askPerson('ui-asked', { ...planning, id: 'request-1', reason: 'Sign in to Northwind' });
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

    // Closing the picker is an answer too, and they can ask again.
    const [second] = await Promise.all([page.waitForEvent('filechooser'), click(page, 100, 100)]);
    expect(second.isMultiple()).toBe(true);
    await second.element().dispatchEvent('cancel');
    await page.getByRole('alertdialog').waitFor({ state: 'detached' });
    await click(page, 100, 156);
    await page.getByRole('alertdialog', { name: /wants a folder/ }).getByRole('button', { name: 'OK' }).click();
    await page.getByRole('alertdialog').waitFor({ state: 'detached' });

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
});
