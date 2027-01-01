/**
 * The live view against a real Chromium and the pages that break a remote
 * browser: boxes, pages that never finish, pages that stop answering.
 */
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import sharp from 'sharp';
import { randomUUID } from 'node:crypto';
import { attachmentPath } from '@/lib/attachments/save';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { closeBrowsers, DESKTOP_SIZE, startBrowserHome, TestScreen } from '@/test/fixtures/browser-home';
import { startTestSite, type TestSite } from '@/test/fixtures/browser-site';
import { testChromiumPath } from '@/test/fixtures/test-chromium';
import { PAGE_LOAD_MS } from '@/test/fixtures/browser-timeouts';
import { setBrowserHandBack, tabControl, withAgentTurn } from './control';
import { frontPage, getSession, tabOf } from './runtime';
import { isRunningHidden } from './session';
import { captureBrowserView, chooseBrowserOption, copyFromBrowser, muteBrowserView, openBrowserList, readBrowserSpots, resizeBrowserView, runBrowserCommand, uploadToBrowser } from './viewer-service';
import { uploadedFiles } from './uploads';
import type { BrowserViewCommand } from './viewer-contract';

const chromium = testChromiumPath();

describe.skipIf(!chromium)('the live Browser view, in a real browser', () => {
  let home: ReturnType<typeof startBrowserHome>;
  let site: TestSite;
  const screens: TestScreen[] = [];
  const profiles = new Set<string>();

  beforeAll(async () => {
    home = startBrowserHome(chromium!);
    site = await startTestSite();
    setBrowserHandBack(() => {});
  });
  afterEach(async () => { await Promise.all(screens.splice(0).map(screen => screen.leave())); await closeBrowsers(profiles); }, 30_000);
  afterAll(async () => { await home.stop(...profiles); await site.close(); });

  async function open(profile: string, path?: string, options: ConstructorParameters<typeof TestScreen>[0] = {}): Promise<TestScreen> {
    profiles.add(profile);
    const screen = new TestScreen({ profile, ...options }, `key-${screens.length}`);
    screens.push(screen);
    await screen.until('the first state', view => view.state?.activeTabId != null, 25_000);
    const { width } = options.size ?? DESKTOP_SIZE;
    await screen.until('the page at its size', view => view.frames.at(-1)?.width === width);
    if (path) await go(screen, path);
    return screen;
  }
  const run = (screen: TestScreen, command: BrowserViewCommand) => runBrowserCommand(screen.id, screen.key, command);
  async function go(screen: TestScreen, path: string): Promise<void> {
    await run(screen, { kind: 'go', address: site.origin + path });
    await screen.until(path, view => view.tab?.url === site.origin + path && !view.state!.loading && view.tab!.title !== '');
  }
  const page = async (profile: string) => frontPage(await getSession({ profile }));

  it('types every letter as a key, quickly and in order', async () => {
    const screen = await open('typing', '/keys');
    await screen.click(100, 60);
    const words = 'Review the plan before Thursday, all of it.';
    expect(screen.type(words)).toBe(true);
    await expect.poll(async () => (await page('typing')).locator('#box').inputValue()).toBe(words);
    expect(await (await page('typing')).evaluate(() => (window as unknown as { keys: string[] }).keys.join(''))).toBe(words);
    // Command on a Mac, Control elsewhere: the whole line goes.
    screen.press('a', { code: 'KeyA', keyCode: 65, modifiers: process.platform === 'darwin' ? 4 : 2 });
    screen.press('Backspace', { keyCode: 8 });
    await expect.poll(async () => (await page('typing')).locator('#box').inputValue()).toBe('');
  });

  it('counts every one of a run of clicks', async () => {
    const screen = await open('clicks', '/clicks');
    for (let i = 0; i < 12; i++) await screen.click(100, 44);
    await screen.until('twelve clicks', view => view.tab?.title === '12');
  });

  it('keeps typing through a page that changes its own address', async () => {
    const screen = await open('spa', '/search');
    await screen.click(100, 44);
    screen.type('quarterly');
    await screen.until('the whole word', view => view.tab?.url === `${site.origin}/search?q=quarterly`);
  });

  it('shows a page\'s box and carries on once it is answered', async () => {
    const screen = await open('boxes', '/confirm');
    await screen.click(100, 44);
    await screen.until('the question', view => view.state?.dialog?.type === 'confirm');
    expect(screen.state!.dialog).toMatchObject({ message: 'Delete the plan?', site: new URL(site.origin).host });
    await run(screen, { kind: 'answer', dialog: screen.state!.dialog!.id, accept: true });
    await screen.until('the answer', view => view.tab?.title === 'Deleted' && !view.state!.dialog);
    await screen.click(100, 100);
    await screen.until('the second question', view => view.state?.dialog?.type === 'prompt');
    expect(screen.state!.dialog!.defaultValue).toBe('Sam');
    await run(screen, { kind: 'answer', dialog: screen.state!.dialog!.id, accept: true, text: 'Ada' });
    await screen.until('the name', view => view.tab?.title === 'Hello Ada');
  });

  it('takes one answer for each box, however many times they press', async () => {
    const screen = await open('twice', '/twice');
    await screen.click(100, 44);
    await screen.until('the first question', view => view.state?.dialog?.message === 'Archive the plan?');
    const { id } = screen.state!.dialog!;
    await Promise.all([1, 2].map(() => run(screen, { kind: 'answer', dialog: id, accept: true })));
    await screen.until('the second question', view => view.state?.dialog?.message === 'Delete everything?');
    await run(screen, { kind: 'answer', dialog: id, accept: true });
    await new Promise(resolve => setTimeout(resolve, 300));
    expect(screen.state!.dialog?.message).toBe('Delete everything?');
    await run(screen, { kind: 'answer', dialog: screen.state!.dialog!.id, accept: false });
    await screen.until('the answer', view => view.tab?.title === 'Kept');
  });

  it('presses what they saw when they come from another device, and then fits their screen', async () => {
    const laptop = await open('devices', '/layout');
    await laptop.until('the laptop\'s page', view => view.frames.at(-1)?.width === 900);
    const phone = await open('devices', undefined, { size: { width: 390, height: 700, scale: 2 } });
    await laptop.until('the phone\'s page', view => view.frames.at(-1)?.width === 390);
    const [small] = laptop.frames.slice(-1);
    // A sharp picture holds the click up, so the page has every chance to change size first.
    const shot = captureBrowserView(laptop.id, laptop.key, laptop.state!.activeTabId!);
    await laptop.click(100, 44);
    await shot;
    await laptop.until('the button they saw', view => view.tab!.title !== 'Layout');
    expect(laptop.tab!.title).toBe('Saved 1');
    await laptop.until('their own size', view => view.frames.at(-1)?.width === 900);
    // Pressed on a picture that was on its way out. Something else is there now, so nothing happens.
    await laptop.click(100, 44, small);
    await new Promise(resolve => setTimeout(resolve, 300));
    expect(await (await page('devices')).title()).toBe('Saved 1');
    await phone.click(100, 100);
    await phone.until('a second one', view => view.tab!.title === 'Saved 2');
    await phone.until('the phone\'s size again', view => view.frames.at(-1)?.width === 390);
  });

  it('never shows the page enlarged after a sharp picture', async () => {
    const phone = await open('flicker', '/clicks', { size: { width: 390, height: 700, scale: 3 } });
    await phone.until('a picture', view => view.frames.at(-1)?.width === 390);
    const from = phone.frames.length;
    for (let shot = 0; shot < 30; shot++) {
      const { length } = phone.frames;
      await captureBrowserView(phone.id, phone.key, phone.state!.activeTabId!);
      await phone.until('the next picture', view => view.frames.length > length);
      await new Promise(resolve => setTimeout(resolve, 120));
    }
    // The button ends at 64. Three times the size, it would reach 192.
    const wrong = await Promise.all(phone.frames.slice(from).map(async ({ data }) => {
      const { data: light, info } = await sharp(Buffer.from(data, 'base64')).greyscale().raw().toBuffer({ resolveWithObject: true });
      const row = info.width * info.channels;
      return info.width !== 390 || info.height !== 700 || light.subarray(100 * row, 400 * row).some(value => value < 230);
    }));
    expect(wrong).not.toContain(true);
  }, 60_000);

  it('takes a click made just as the page got shorter', async () => {
    const screen = await open('shorter', '/clicks');
    await screen.until('a picture', view => view.frames.at(-1)?.height === DESKTOP_SIZE.height);
    const seen = screen.frames.at(-1)!;
    resizeBrowserView(screen.id, screen.key, { ...DESKTOP_SIZE, height: DESKTOP_SIZE.height - 49 });
    await screen.click(100, 44, seen);
    await screen.until('the click', view => view.tab?.title === '1');
  });

  it('stays usable while a page never finishes loading', async () => {
    const screen = await open('slow', '/still');
    await run(screen, { kind: 'go', address: `${site.origin}/slow` });
    await screen.until('loading', view => view.state!.loading);
    await run(screen, { kind: 'stop' });
    await screen.until('stopped', view => !view.state!.loading);
    await run(screen, { kind: 'go', address: `${site.origin}/slow` });
    await run(screen, { kind: 'new-tab', address: `${site.origin}/login` });
    await screen.until('another tab', view => view.state!.tabs.length === 2 && view.tab?.title === 'Sign in');
  });

  it('waits for a slow site without calling it stuck, and lets them go somewhere else', async () => {
    const screen = await open('waits', '/still');
    await run(screen, { kind: 'go', address: `${site.origin}/slow` });
    await screen.until('loading', view => view.state!.loading);
    const said: string[] = [];
    for (let at = 0; at < 6; at++) { await new Promise(resolve => setTimeout(resolve, 1_000)); said.push(screen.state!.page); }
    expect(said).toEqual(Array(6).fill('ready'));
    // Still loading when they come back to it from another tab.
    const [waiting] = screen.state!.tabs;
    await run(screen, { kind: 'new-tab' });
    await screen.until('a new tab', view => view.state!.tabs.length === 2 && !view.state!.loading);
    await run(screen, { kind: 'close-tab', tabId: screen.state!.activeTabId! });
    await screen.until('the slow one again', view => view.state!.activeTabId === waiting.id && view.state!.loading);
    // In the same tab, with the page before it a step back.
    await run(screen, { kind: 'go', address: `${site.origin}/plan` });
    await screen.until('the other site', view => view.tab?.title === 'Plan' && view.state!.canGoBack);
    expect(screen.state!.activeTabId).toBe(waiting.id);
  }, 40_000);

  it('says when a page has stopped answering, and offers a way out', async () => {
    const screen = await open('frozen', '/still');
    await run(screen, { kind: 'new-tab', address: `${site.origin}/freeze?ms=60000` });
    await screen.until('the page', view => view.tab?.title === 'Freeze' && !view.state!.loading);
    await screen.click(100, 44);
    await screen.until('busy', view => view.state!.page === 'busy', 12_000);
    expect(screen.ended).toBeNull();
    await run(screen, { kind: 'reload' });
    await screen.until('a fresh page', view => view.state!.page === 'ready' && view.tab?.title === 'Freeze', 15_000);
    await screen.click(100, 44);
    await screen.until('busy again', view => view.state!.page === 'busy', 12_000);
    await run(screen, { kind: 'close-tab', tabId: screen.state!.activeTabId! });
    await screen.until('the other tab', view => view.state!.tabs.length === 1 && view.tab?.title === 'Still' && view.state!.page === 'ready');
  });

  it('keeps a tab whose page was only busy while the computer slept', async () => {
    const screen = await open('slept', '/freeze?ms=3000');
    const tab = screen.state!.activeTabId;
    await screen.click(100, 44);
    // Long enough to have been asked whether it's stuck, and not to be.
    await new Promise(resolve => setTimeout(resolve, 1_800));
    const now = Date.now;
    const later = vi.spyOn(Date, 'now').mockImplementation(() => now() + 3_600_000);
    try { await run(screen, { kind: 'go', address: `${site.origin}/plan` }); } finally { later.mockRestore(); }
    await screen.until('the other site', view => view.tab?.title === 'Plan' && view.state!.canGoBack);
    expect(screen.state!).toMatchObject({ activeTabId: tab, tabs: [{ id: tab }] });
  });

  it('comes back from a page that crashed', async () => {
    const screen = await open('crashed', '/still');
    await run(screen, { kind: 'new-tab', address: `${site.origin}/long` });
    await screen.until('the page', view => view.tab?.title === 'Long' && !view.state!.loading);
    const target = await page('crashed');
    // Killed rather than crashed: Linux can spend a minute saving the memory of a process that crashes.
    void target.context().newCDPSession(target).then(cdp => cdp.send('Page.navigate', { url: 'chrome://kill' })).catch(() => {});
    const again = async () => {
      await screen.until('the crash', view => view.state!.page === 'crashed', 15_000);
      await run(screen, { kind: 'reload' });
      await screen.until('the page again', view => view.state!.page === 'ready' && view.tab?.title === 'Long' && !view.state!.loading, 15_000);
      return screen;
    };
    const back = await again().catch(async (error) => {
      // On Linux without a display, Chromium itself can go down with the page. The view says so, and opens it again.
      if (process.platform !== 'linux') throw error;
      await expect.poll(() => screen.ended, { timeout: 5_000 }).toBe('closed');
      console.warn('[test] the browser closed with its page');
      return open('crashed', '/long');
    });
    const drawn = back.frames.length;
    void back.send({ kind: 'wheel', x: 100, y: 100, dx: 0, dy: 400, modifiers: 0 });
    await back.until('pictures', view => view.frames.length > drawn);
  });

  it('sends the last picture of a page that stops moving, sharp when asked', async () => {
    const screen = await open('pictures', '/still', { size: { width: 500, height: 640, scale: 2 } });
    await screen.until('a picture', view => view.frames.some(frame => frame.tabId === view.state!.activeTabId));
    const shot = await captureBrowserView(screen.id, screen.key, screen.state!.activeTabId!);
    expect(shot).toMatchObject({ width: 500, height: 640 });
    const { default: sharp } = await import('sharp');
    const size = await sharp(Buffer.from(shot!.data, 'base64')).metadata();
    expect([size.width, size.height]).toEqual([1000, 1280]);
    // Someone joining a still page sees it too.
    const second = await open('pictures');
    await second.until('the same page', view => view.frames.length > 0);
  });

  it('finds where typing goes and copies what is selected, but never a password', async () => {
    const screen = await open('fields', '/login');
    const shot = await captureBrowserView(screen.id, screen.key, screen.state!.activeTabId!);
    expect(shot!.spots.filter(spot => spot.kind === 'field')).toHaveLength(2);
    await screen.click(100, 44);
    screen.type('sam');
    await expect.poll(async () => (await page('fields')).locator('#email').inputValue()).toBe('sam');
    const all = { code: 'KeyA', keyCode: 65, modifiers: process.platform === 'darwin' ? 4 : 2 };
    screen.press('a', all);
    await expect.poll(() => copyFromBrowser(screen.id, screen.key, screen.state!.activeTabId!, false)).toEqual({ text: 'sam' });
    await screen.click(100, 100);
    screen.type('hunter2');
    screen.press('a', all);
    await expect.poll(async () => (await page('fields')).locator('#password').inputValue()).toBe('hunter2');
    expect(await copyFromBrowser(screen.id, screen.key, screen.state!.activeTabId!, false)).toEqual({ text: '' });
  });

  it('offers a dropdown\'s choices, which no picture of the page has', async () => {
    const screen = await open('lists', '/plan');
    const listAt = (x: number, y: number) => openBrowserList(screen.id, screen.key, screen.at(x, y));
    const shot = await captureBrowserView(screen.id, screen.key, screen.state!.activeTabId!);
    expect(shot!.spots).toEqual([{ kind: 'list', x: 24, y: 24, width: 260, height: 40 }]);
    const list = await listAt(100, 44);
    expect(list).toEqual({ id: expect.any(String), selected: 0, options: [
      { index: 0, label: 'Design', group: null, disabled: false },
      { index: 1, label: 'Research', group: 'Far away', disabled: false },
      { index: 2, label: 'Sales', group: 'Far away', disabled: true },
    ] });
    // The very one they opened, wherever the page has moved it.
    await (await page('lists')).evaluate(() => { document.body.style.paddingTop = '300px'; });
    await chooseBrowserOption(screen.id, screen.key, list!.id, 1);
    await screen.until('the choice', view => view.tab?.title === 'Chose Research');
    expect(await listAt(100, 44)).toBeNull();
  });

  it('gives an agent a desktop page, and gives the person their size back', async () => {
    const screen = await open('sizes', '/still', { size: { width: 390, height: 700, scale: 2 } });
    const width = async () => (await page('sizes')).evaluate(() => innerWidth);
    expect(await width()).toBe(390);
    await new Promise(resolve => setTimeout(resolve, 50));
    // They've been quiet for a while, so the agent needn't wait for them.
    const { vi } = await import('vitest');
    const now = Date.now();
    vi.spyOn(Date, 'now').mockImplementation(() => now + 11_000);
    try {
      const seen = await withAgentTurn('sizes', { chat: null, name: 'Planning' }, async () => ({ tab: tabOf(await page('sizes')) }), width);
      expect(seen).toBeGreaterThanOrEqual(1200);
      expect(tabControl(tabOf(await page('sizes')))).toMatchObject({ state: 'agent', name: 'Planning' });
    } finally { vi.restoreAllMocks(); }
    expect(await screen.click(100, 44)).toBe(true);
    await expect.poll(width).toBe(390);
    resizeBrowserView(screen.id, screen.key, { width: 430, height: 700, scale: 2 });
    await expect.poll(width).toBe(430);
  });

  it('opens, picks and closes tabs, and always leaves one', async () => {
    const screen = await open('tabs', '/popup');
    await screen.click(100, 44);
    await screen.until('the popup', view => view.state!.tabs.length === 2);
    const popup = screen.state!.tabs.find(tab => tab.url.endsWith('/still'))?.id ?? screen.state!.tabs[1].id;
    await run(screen, { kind: 'select-tab', tabId: popup });
    await screen.until('its page', view => view.tab?.title === 'Still' && view.tab.icon?.startsWith('data:image/svg') === true);
    for (let left = 2; left > 0; left--) await run(screen, { kind: 'close-tab', tabId: screen.state!.activeTabId! });
    await screen.until('one blank tab', view => view.state!.tabs.length === 1 && view.tab?.blank === true);
    await expect(run(screen, { kind: 'select-tab', tabId: popup })).rejects.toThrow('already closed');
  });

  it('never leaves one site\'s icon on another', async () => {
    const plain = http.createServer((req, res) => { if (req.url === '/') res.writeHead(200, { 'content-type': 'text/html' }).end('<title>Plain</title>'); else res.writeHead(404).end(); });
    await new Promise<void>(resolve => plain.listen(0, '127.0.0.1', resolve));
    try {
      const screen = await open('icons', '/still');
      await screen.until('its icon', view => !!view.tab?.icon);
      // It's there the next time they look, with another tab in front.
      await run(screen, { kind: 'new-tab' });
      await screen.until('the new tab', view => view.tab?.blank === true);
      await screen.leave();
      const again = await open('icons');
      await again.until('the first tab\'s icon', view => view.state!.tabs.length === 2 && !!view.state!.tabs[0].icon);
      await run(again, { kind: 'select-tab', tabId: again.state!.tabs[0].id });
      await again.until('that tab', view => view.tab?.title === 'Still');
      await run(again, { kind: 'go', address: `http://127.0.0.1:${(plain.address() as AddressInfo).port}/` });
      await again.until('the other site', view => view.tab?.title === 'Plain' && !view.state!.loading);
      await again.until('no icon', view => view.tab?.icon === null);
    } finally { plain.close(); }
  });

  it('puts a click where it was made, even while a sharp picture is taken', async () => {
    const screen = await open('aim', '/clicks', { size: { width: 500, height: 640, scale: 2 } });
    for (let click = 1; click <= 5; click++) {
      const shot = captureBrowserView(screen.id, screen.key, screen.state!.activeTabId!);
      // At once, and once the picture has begun.
      if (click % 2) await new Promise(resolve => setTimeout(resolve, 25));
      await screen.click(100, 44);
      await shot;
      await screen.until(`click ${click}`, view => view.tab?.title === String(click));
    }
    // And when the picture is asked for right behind it.
    resizeBrowserView(screen.id, screen.key, { width: 1600, height: 1100, scale: 3 });
    await captureBrowserView(screen.id, screen.key, screen.state!.activeTabId!);
    await screen.until('its new size', view => view.frames.at(-1)?.width === 1600);
    for (let click = 6; click <= 12; click++) {
      await screen.click(100, 44);
      await captureBrowserView(screen.id, screen.key, screen.state!.activeTabId!);
      await screen.until(`click ${click}`, view => view.tab?.title === String(click));
    }
  });

  it('puts a click where it was made on a busy page too, right after its sharp picture', async () => {
    const screen = await open('busy-aim', '/clicks', { size: { width: 500, height: 640, scale: 2 } });
    const front = await page('busy-aim');
    await (await front.context().newCDPSession(front)).send('Emulation.setCPUThrottlingRate', { rate: 6 });
    for (let i = 1; i <= 10; i++) {
      await go(screen, `/clicks?again=${i}`);
      const shot = captureBrowserView(screen.id, screen.key, screen.state!.activeTabId!);
      await screen.click(100, 44);
      await shot;
      await screen.until(`the click on page ${i}`, view => view.tab?.title === '1');
    }
  });

  it('types where it was clicked, even all at once on a page that just loaded', async () => {
    // A slow connection delivers a click and what was typed after it together.
    const screen = await open('order', '/still');
    const wrong: string[] = [];
    for (let i = 0; i < 12; i++) {
      await go(screen, `/login?again=${i}`);
      await screen.click(100, 44);
      screen.type('sam');
      await screen.click(100, 100);
      screen.type('hunter2');
      const typed = async () => (await page('order')).evaluate(() => [...document.querySelectorAll('input')].map(field => field.value).join(' '));
      await expect.poll(async () => (await typed()).length).toBe(11);
      if (await typed() !== 'sam hunter2') wrong.push(await typed());
      // Copying right after a click and a select all copies that, not what was there before.
      await screen.click(100, 44);
      screen.press('a', { code: 'KeyA', keyCode: 65, modifiers: process.platform === 'darwin' ? 4 : 2 });
      const { text } = await copyFromBrowser(screen.id, screen.key, screen.state!.activeTabId!, false);
      if (text !== 'sam') wrong.push(`copied "${text}"`);
    }
    expect(wrong).toEqual([]);
  });

  it('cuts what they just typed, however long a sharp picture held it up', async () => {
    const screen = await open('cut', '/keys');
    const front = await page('cut');
    // Reading the page for its picture takes this one a second and a half, as a slow computer can.
    await front.evaluate(() => {
      const real = document.querySelectorAll.bind(document);
      document.querySelectorAll = ((selector: string) => {
        document.querySelectorAll = real;
        for (const end = Date.now() + 1_500; Date.now() < end;);
        return real(selector);
      }) as typeof document.querySelectorAll;
    });
    const shot = captureBrowserView(screen.id, screen.key, screen.state!.activeTabId!);
    await screen.click(100, 60);
    screen.type('Northwind');
    screen.press('a', { code: 'KeyA', keyCode: 65, modifiers: process.platform === 'darwin' ? 4 : 2 });
    expect(await copyFromBrowser(screen.id, screen.key, screen.state!.activeTabId!, true)).toEqual({ text: 'Northwind' });
    await shot;
    await expect.poll(() => front.locator('#box').inputValue()).toBe('');
    expect(await front.evaluate(() => (window as unknown as { keys: string[] }).keys.at(-1))).toBe('Backspace');
  });

  it('shows the tab a click opened, and goes back to where it was opened from', async () => {
    const screen = await open('opened', '/still');
    await run(screen, { kind: 'new-tab', address: `${site.origin}/popup` });
    await screen.until('the page that opens it', view => view.tab?.title === 'Popup');
    const from = screen.state!.activeTabId;
    await run(screen, { kind: 'new-tab', address: `${site.origin}/login` });
    await screen.until('a neighbour', view => view.tab?.title === 'Sign in');
    await run(screen, { kind: 'select-tab', tabId: from! });
    await screen.until('it in front', view => view.state!.activeTabId === from);
    for (const close of [
      () => run(screen, { kind: 'close-tab', tabId: screen.state!.activeTabId! }),
      // A sign-in popup closes itself when it's done.
      async () => (await page('opened')).evaluate(() => window.close()).catch(() => {}),
    ]) {
      await screen.click(100, 44);
      await screen.until('the popup in front', view => view.state!.tabs.length === 4 && view.tab?.title === 'Still');
      await close();
      await screen.until('where it came from', view => view.state!.tabs.length === 3 && view.state!.activeTabId === from);
    }
  });

  it('brings a tab forward only for a click, not for a page that opens one by itself', async () => {
    const screen = await open('nag', '/nag');
    // Nothing Ri does on its own counts as a click, so the browser stops it.
    for (let i = 0; i < 3; i++) expect(await readBrowserSpots(screen.id, screen.key, screen.state!.activeTabId!)).toContainEqual(expect.objectContaining({ kind: 'link' }));
    await new Promise(resolve => setTimeout(resolve, 1_000));
    expect(screen.state!.tabs.map(tab => tab.title)).toEqual(['Nag']);
    // An agent's step does count, and then it opens behind.
    const from = screen.state!.activeTabId;
    await (await page('nag')).evaluate(() => { window.open('/still'); });
    await screen.until('the one nobody asked for', view => view.state!.tabs.some(tab => tab.title === 'Still'));
    await screen.until('that it counted', view => view.state!.tabs.some(tab => tab.title === 'Touched'));
    await new Promise(resolve => setTimeout(resolve, 300));
    expect(screen.state!.activeTabId).toBe(from);
    // What the person picks from a dropdown does count.
    await chooseBrowserOption(screen.id, screen.key, (await openBrowserList(screen.id, screen.key, screen.at(100, 140)))!.id, 1);
    await screen.until('what they picked', view => view.tab?.title === 'Still' && view.state!.activeTabId !== from);
    await run(screen, { kind: 'close-tab', tabId: screen.state!.activeTabId! });
    await screen.until('where the dropdown was', view => view.state!.activeTabId === from);
    // Nothing says which page a link like this came from, and it's still what they clicked.
    await screen.click(60, 44);
    await screen.until('the link\'s page', view => view.tab?.title === 'Sign in');
    await run(screen, { kind: 'close-tab', tabId: screen.state!.activeTabId! });
    await screen.until('where the link was', view => view.state!.activeTabId === from);
    // However long the site takes, and wherever the page they were on goes meanwhile.
    await screen.click(60, 84);
    await new Promise(resolve => setTimeout(resolve, 5_500));
    expect(screen.tab?.url).toBe(`${site.origin}/still?after`);
    site.release();
    await screen.until('the slow page', view => view.tab?.title === 'Slow');
  }, 40_000);

  it('shows a page another page writes, not a new tab', async () => {
    const screen = await open('written', '/writes');
    await screen.click(100, 44);
    await screen.until('what it wrote', view => view.state!.tabs.length === 2 && view.tab?.title === 'Receipt');
    expect(screen.tab!.blank).toBe(false);
    await run(screen, { kind: 'close-tab', tabId: screen.state!.activeTabId! });
    await screen.until('the page that wrote it', view => view.tab?.title === 'Writes');
    await screen.click(100, 100);
    await screen.until('one with no title either', view => view.state!.tabs.length === 2 && view.tab?.title === '' && view.tab.blank === false);
    // A tab the person asks for is a new one, however soon after a click.
    await run(screen, { kind: 'new-tab' });
    await screen.until('a new tab', view => view.state!.tabs.length === 3 && view.tab?.blank === true);
  });

  it('keeps someone where they are when they open a link behind', async () => {
    const screen = await open('behind', '/');
    const at = await (await page('behind')).locator('a').boundingBox();
    const mouse = { kind: 'mouse' as const, ...screen.at(Math.round(at!.x + 10), Math.round(at!.y + 10)), button: 'left' as const, clicks: 1, modifiers: process.platform === 'darwin' ? 4 : 2 };
    screen.send({ ...mouse, action: 'down' }, { ...mouse, action: 'up' });
    await screen.until('the tab behind', view => view.state!.tabs.length === 2 && view.state!.tabs.some(tab => tab.title === 'Sign in'));
    await new Promise(resolve => setTimeout(resolve, 300));
    expect(screen.tab?.title).toBe('Northwind');
  });

  /** Send files the way a screen does, in pieces. */
  async function send(screen: TestScreen, { batch }: { batch: string }, ...files: Array<[name: string, body: string]>): Promise<string> {
    for (const [index, [name, body]] of files.entries()) {
      for (let offset = 0; offset < body.length; offset += 4) {
        await uploadToBrowser(screen.id, screen.key, { batch, index, name, offset, data: Buffer.from(body.slice(offset, offset + 4)).toString('base64') });
      }
    }
    return batch;
  }

  it('gives the page files from the person\'s own device', async () => {
    const screen = await open('files', '/attach');
    await screen.click(100, 44);
    await screen.until('the page to ask', view => view.state?.chooser != null);
    expect(screen.state!.chooser).toMatchObject({ multiple: false, accept: '.pdf,text/plain', folder: false, site: new URL(site.origin).host });
    await run(screen, { kind: 'choose-files', chooser: screen.state!.chooser!.id, batch: await send(screen, { batch: randomUUID() }, ['Ada\'s plan.txt', 'Review by Thursday']) });
    await screen.until('the file', view => view.tab?.title === 'Got Ada\'s plan.txt 18 Review by Thursday' && view.state!.chooser === null);
    await screen.click(100, 100);
    await screen.until('several', view => view.state?.chooser?.multiple === true);
    await run(screen, { kind: 'choose-files', chooser: screen.state!.chooser!.id, batch: await send(screen, { batch: randomUUID() }, ['a.png', 'one'], ['a.png', 'two']) });
    await screen.until('both, under one name', view => view.tab?.title === 'Got a.png 3 one|a.png 3 two');
    // Someone who changes their mind can ask again.
    await screen.click(100, 44);
    await screen.until('the page to ask again', view => view.state?.chooser != null);
    const { id } = screen.state!.chooser!;
    await run(screen, { kind: 'choose-files', chooser: id, batch: null });
    await screen.until('nothing asked', view => view.state!.chooser === null);
    await expect(run(screen, { kind: 'choose-files', chooser: id, batch: await send(screen, { batch: randomUUID() }, ['late.txt', 'late']) })).rejects.toThrow('isn\'t asking');
    await screen.click(100, 156);
    await screen.until('a folder', view => view.state?.chooser?.folder === true);
    await go(screen, '/still');
    expect(screen.state!.chooser).toBeNull();
  });

  it('gives the page a file of any size', async () => {
    const screen = await open('big', '/attach');
    await screen.click(100, 44);
    await screen.until('the page to ask', view => view.state?.chooser != null);
    const batch = await send(screen, { batch: randomUUID() }, ['film.txt', 'Opening']);
    // Longer on disk without sending it all, past the 50 MB that fits through the browser's own connection.
    const [file] = await uploadedFiles(batch);
    fs.truncateSync(file, 60 * 1024 * 1024);
    await run(screen, { kind: 'choose-files', chooser: screen.state!.chooser!.id, batch });
    await screen.until('all of it', view => view.tab?.title === `Got film.txt ${60 * 1024 * 1024}`);
  });

  it('drops files where they were let go', async () => {
    const screen = await open('dropped', '/attach');
    const drop = async (meanwhile?: () => Promise<unknown>) => {
      const batch = randomUUID();
      await run(screen, { kind: 'hold-drop', batch, ...screen.at(200, 280) });
      await send(screen, { batch }, ['notes.txt', 'All good']);
      await meanwhile?.();
      return run(screen, { kind: 'drop-files', batch });
    };
    await drop();
    await screen.until('the file', view => view.tab?.title === 'Got notes.txt 8 All good');
    // They read on while a big one is sent.
    await drop(async () => (await page('dropped')).evaluate(() => { document.title = 'Reading'; document.body.style.paddingTop = '2000px'; }));
    await screen.until('the file where it was dropped', view => view.tab?.title === 'Got notes.txt 8 All good');
    // Another page has a place for files at the same spot, and these weren't for it.
    await expect(drop(() => go(screen, '/attach?another'))).rejects.toThrow('Drop them again');
    await new Promise(resolve => setTimeout(resolve, 300));
    expect(await (await page('dropped')).title()).toBe('Attach');
  });

  it('gets files to where they were dropped while the person looks elsewhere', async () => {
    const screen = await open('away', '/attach');
    const [attach] = screen.state!.tabs;
    const got = 'Got notes.txt 8 All good';
    const hold = async (view: TestScreen) => {
      const batch = randomUUID();
      await run(view, { kind: 'hold-drop', batch, ...view.at(200, 280) });
      await send(view, { batch }, ['notes.txt', 'All good']);
      return batch;
    };
    const first = await hold(screen);
    await run(screen, { kind: 'new-tab', address: `${site.origin}/still` });
    await screen.until('the other tab', view => view.tab?.title === 'Still');
    await run(screen, { kind: 'drop-files', batch: first });
    await screen.until('the file, behind it', view => view.state!.tabs.find(({ id }) => id === attach.id)?.title === got);
    await run(screen, { kind: 'select-tab', tabId: attach.id });
    await run(screen, { kind: 'reload' });
    await screen.until('the page again', view => view.tab?.title === 'Attach' && view.frames.at(-1)?.tabId === attach.id);
    // A phone drops its connection a few seconds after they go to another app.
    const second = await hold(screen);
    await screen.leave();
    const back = await open('away');
    await run(back, { kind: 'drop-files', batch: second });
    await back.until('the file, after coming back', view => view.tab?.title === got);
    // Let go just as the page changed: they hear at once, not after sending it all.
    await expect(run(back, { kind: 'hold-drop', batch: randomUUID(), x: 200, y: 280, on: { tabId: attach.id, width: 411, height: 700 } })).rejects.toThrow('Drop them again');
  });

  it('shows how far a download is, and stops one', async () => {
    const screen = await open('downloads', '/export');
    const file = () => screen.state!.downloads[0];
    await screen.click(60, 44);
    await screen.until('half of it', () => file()?.received >= 200_000);
    expect(file()).toMatchObject({ name: 'export.bin', state: 'running', total: 400_000, mine: true, fileName: null, site: new URL(site.origin).host });
    site.release();
    await screen.until('all of it', () => file().state === 'done');
    expect(fs.statSync(attachmentPath(file().fileName!)).size).toBe(400_000);
    await screen.click(60, 44);
    await screen.until('another', view => view.state!.downloads.length === 2 && file().received > 0);
    await run(screen, { kind: 'cancel-download', id: file().id });
    await screen.until('it to stop', () => file().state === 'canceled');
    await run(screen, { kind: 'clear-downloads' });
    await screen.until('an empty list', view => view.state!.downloads.length === 0);
  });

  it('keeps going when a page they clicked goes to another, with others they clicked still open', async () => {
    const screen = await open('listening', '/clicks', { sound: 'on' });
    await screen.click(100, 44);
    for (let more = 0; more < 2; more++) {
      await run(screen, { kind: 'new-tab', address: `${site.origin}/clicks` });
      await screen.until('the new tab', view => view.state!.tabs.length === more + 2 && view.tab?.title === '0');
      await screen.click(100, 44);
      await screen.until('the click', view => view.tab?.title === '1');
      // Long enough to be listening to it.
      await new Promise(resolve => setTimeout(resolve, 1_500));
    }
    await go(screen, '/layout');
    await new Promise(resolve => setTimeout(resolve, 500));
    await go(screen, '/keys');
    expect(screen.ended).toBeNull();
    expect(screen.state!.tabs).toHaveLength(3);
  }, 40_000);

  it('gives sites the name it has with a window, and is still known to have none', async () => {
    await open('name', '/clicks');
    const name = await (await page('name')).evaluate(() => navigator.userAgent);
    expect(name).toMatch(/ Chrome\/\d+\.0\.0\.0 Safari\//);
    expect(name).not.toContain('Headless');
    expect(await isRunningHidden('name')).toBe(true);
  });

  it('plays a page on the screen it is used from, and nowhere else', async () => {
    const screen = await open('sound', '/tone', { sound: 'on' });
    const other = await open('sound', undefined, { sound: 'on' });
    await screen.click(100, 44);
    // Tab capture and its encoder start asynchronously after the first click.
    // Give that cold startup the existing page-start budget on slow runners.
    await screen.until('the tone', view => view.sounds.length > 3 && view.state!.playing, PAGE_LOAD_MS);
    const [first] = screen.sounds;
    expect(first.channels).toBe(2);
    expect(first.packets).toHaveLength(3);
    // Opus says how long a packet is in its first byte. This is 20 ms of stereo.
    expect(Buffer.from(first.packets[0], 'base64')[0] & 0b100).toBe(0b100);
    expect(other.sounds).toEqual([]);
    // The page can't listen in, since that would be to other sites it shows.
    expect(await (await page('sound')).evaluate(() => (window as unknown as { canCapture: () => string[] }).canCapture())).toEqual(['undefined', 'undefined']);

    muteBrowserView(screen.id, screen.key, true);
    await new Promise(resolve => setTimeout(resolve, 200));
    const before = screen.sounds.length;
    await new Promise(resolve => setTimeout(resolve, 600));
    expect(screen.sounds.length).toBe(before);
    expect(screen.state!.playing).toBe(true);
    muteBrowserView(screen.id, screen.key, false);
    // It plays on behind another tab.
    await run(screen, { kind: 'new-tab', address: `${site.origin}/still` });
    await screen.until('the other tab', view => view.tab?.title === 'Still');
    screen.sounds = [];
    await screen.until('more of it', view => view.sounds.length > 3);
    await run(screen, { kind: 'close-tab', tabId: screen.state!.activeTabId! });
    await screen.until('its own tab', view => view.tab?.title === 'Playing');
    await screen.click(100, 44);
    await screen.until('silence', view => view.tab?.title === 'Paused' && !view.state!.playing);
    // Playing again is heard again, and so is the next page.
    await screen.click(100, 44);
    await screen.until('the tone again', view => view.state!.playing);
    await run(screen, { kind: 'reload' });
    await screen.until('it to end', view => !view.state!.playing && view.tab?.title === 'Tone' && !view.state!.loading);
    await screen.click(100, 44);
    screen.sounds = [];
    await screen.until('the new page', view => view.sounds.length > 3);
    expect(screen.sounds[0].source).not.toBe(first.source);
  }, 60_000);

  it('goes back and forward, never to a blank start', async () => {
    const screen = await open('trail', '/');
    expect(screen.state!.canGoBack).toBe(false);
    await go(screen, '/login');
    await screen.until('a way back', view => view.state!.canGoBack);
    await run(screen, { kind: 'back' });
    await screen.until('the first page', view => view.tab?.title === 'Northwind' && view.state!.canGoForward && !view.state!.canGoBack);
    await run(screen, { kind: 'forward' });
    await screen.until('the second', view => view.tab?.title === 'Sign in');
  });

  it('keeps showing the page across sites and quick changes of tab', async () => {
    const screen = await open('across', '/still');
    const seen = () => screen.frames.some(frame => frame.tabId === screen.state!.activeTabId);
    // Another origin is another process.
    await run(screen, { kind: 'go', address: site.origin.replace('127.0.0.1', 'localhost') + '/long' });
    await screen.until('the other origin', view => view.tab?.title === 'Long' && !view.state!.loading);
    screen.frames = [];
    void screen.send({ kind: 'wheel', x: 100, y: 100, dx: 0, dy: 400, modifiers: 0 });
    await screen.until('pictures of it', seen);
    await run(screen, { kind: 'new-tab', address: `${site.origin}/login` });
    await screen.until('a second tab', view => view.tab?.title === 'Sign in');
    const [first, second] = screen.state!.tabs.map(tab => tab.id);
    for (const tabId of [first, second, first, second, first]) await run(screen, { kind: 'select-tab', tabId });
    screen.frames = [];
    await run(screen, { kind: 'select-tab', tabId: second });
    await screen.until('the tab picked last', view => view.state!.activeTabId === second && seen());
    expect(await page('across').then(front => front.title())).toBe('Sign in');
  });

  it('shows the new page when Chromium goes on sending pictures of the one before', async () => {
    const session = await getSession({ profile: 'swapped', headless: true });
    const { context } = session.agent;
    const connect = context.newCDPSession.bind(context);
    context.newCDPSession = async target => {
      const cdp = await connect(target);
      // What Chromium does when they start again just as it swaps the page: the old one's last picture, then nothing.
      cdp.on('Page.frameNavigated', ({ frame }) => { if (frame.url.includes('/long')) void cdp.send('Page.stopScreencast').catch(() => {}); });
      return cdp;
    };
    const screen = await open('swapped', '/still');
    await new Promise(resolve => setTimeout(resolve, 1_000));
    await run(screen, { kind: 'go', address: site.origin.replace('127.0.0.1', 'localhost') + '/long' });
    await screen.until('the other site', view => view.tab?.title === 'Long' && !view.state!.loading);
    const green = async () => {
      const { channels } = await sharp(Buffer.from(screen.frames.at(-1)!.data, 'base64')).stats();
      return channels[1].mean - channels[0].mean > 60;
    };
    await (await page('swapped')).evaluate(() => { document.body.style.background = 'rgb(0, 200, 0)'; });
    await expect.poll(green, { timeout: 4_000 }).toBe(true);
    // Once what's on the screen is how the page is, it stops asking.
    await new Promise(resolve => setTimeout(resolve, 2_500));
    const { length } = screen.frames;
    await new Promise(resolve => setTimeout(resolve, 2_000));
    expect(screen.frames).toHaveLength(length);
  });

  it('says the browser was closed, and doesn\'t start it again by itself', async () => {
    const screen = await open('closing', '/still');
    const session = await getSession({ profile: 'closing' });
    await session.agent.browser.newBrowserCDPSession().then(cdp => cdp.send('Browser.close')).catch(() => {});
    await screen.done;
    expect(screen.ended).toBe('closed');
  });
});
