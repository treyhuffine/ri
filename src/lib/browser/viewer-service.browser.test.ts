/**
 * The live view against a real Chromium and the pages that break a remote
 * browser: boxes, pages that never finish, pages that stop answering.
 */
import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import { attachmentPath } from '@/lib/attachments/save';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { startBrowserHome, TestScreen } from '@/test/fixtures/browser-home';
import { startTestSite, type TestSite } from '@/test/fixtures/browser-site';
import { testChromiumPath } from '@/test/fixtures/test-chromium';
import { browserControl, setBrowserHandBack, withAgentTurn } from './control';
import { getActivePage, getSession } from './runtime';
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
  afterEach(async () => { await Promise.all(screens.splice(0).map(screen => screen.leave())); });
  afterAll(async () => { await home.stop(...profiles); await site.close(); });

  async function open(profile: string, path?: string, options: ConstructorParameters<typeof TestScreen>[0] = {}): Promise<TestScreen> {
    profiles.add(profile);
    const screen = new TestScreen({ profile, ...options }, `key-${screens.length}`);
    screens.push(screen);
    await screen.until('the first state', view => view.state?.activeTabId != null, 25_000);
    if (path) await go(screen, path);
    return screen;
  }
  const run = (screen: TestScreen, command: BrowserViewCommand) => runBrowserCommand(screen.id, screen.key, command);
  async function go(screen: TestScreen, path: string): Promise<void> {
    await run(screen, { kind: 'go', address: site.origin + path });
    await screen.until(path, view => view.tab?.url === site.origin + path && !view.state!.loading && view.tab!.title !== '');
  }
  const page = async (profile: string) => getActivePage(await getSession({ profile }));

  it('types every letter as a key, quickly and in order', async () => {
    const screen = await open('typing', '/keys');
    screen.click(100, 60);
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
    for (let i = 0; i < 12; i++) screen.click(100, 44);
    await screen.until('twelve clicks', view => view.tab?.title === '12');
  });

  it('keeps typing through a page that changes its own address', async () => {
    const screen = await open('spa', '/search');
    screen.click(100, 44);
    screen.type('quarterly');
    await screen.until('the whole word', view => view.tab?.url === `${site.origin}/search?q=quarterly`);
  });

  it('shows a page\'s box and carries on once it is answered', async () => {
    const screen = await open('boxes', '/confirm');
    screen.click(100, 44);
    await screen.until('the question', view => view.state?.dialog?.type === 'confirm');
    expect(screen.state!.dialog).toMatchObject({ message: 'Delete the plan?', site: new URL(site.origin).host });
    await run(screen, { kind: 'answer', accept: true });
    await screen.until('the answer', view => view.tab?.title === 'Deleted' && !view.state!.dialog);
    screen.click(100, 100);
    await screen.until('the second question', view => view.state?.dialog?.type === 'prompt');
    expect(screen.state!.dialog!.defaultValue).toBe('Sam');
    await run(screen, { kind: 'answer', accept: true, text: 'Ada' });
    await screen.until('the name', view => view.tab?.title === 'Hello Ada');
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

  it('says when a page has stopped answering, and offers a way out', async () => {
    const screen = await open('frozen', '/still');
    await run(screen, { kind: 'new-tab', address: `${site.origin}/freeze?ms=60000` });
    await screen.until('the page', view => view.tab?.title === 'Freeze' && !view.state!.loading);
    screen.click(100, 44);
    await screen.until('busy', view => view.state!.page === 'busy', 12_000);
    expect(screen.ended).toBeNull();
    await run(screen, { kind: 'reload' });
    await screen.until('a fresh page', view => view.state!.page === 'ready' && view.tab?.title === 'Freeze', 15_000);
    screen.click(100, 44);
    await screen.until('busy again', view => view.state!.page === 'busy', 12_000);
    await run(screen, { kind: 'close-tab', tabId: screen.state!.activeTabId! });
    await screen.until('the other tab', view => view.state!.tabs.length === 1 && view.tab?.title === 'Still' && view.state!.page === 'ready');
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
    screen.click(100, 44);
    screen.type('sam');
    await expect.poll(async () => (await page('fields')).locator('#email').inputValue()).toBe('sam');
    const all = { code: 'KeyA', keyCode: 65, modifiers: process.platform === 'darwin' ? 4 : 2 };
    screen.press('a', all);
    await expect.poll(() => copyFromBrowser(screen.id, screen.key, screen.state!.activeTabId!, false)).toEqual({ text: 'sam' });
    screen.click(100, 100);
    screen.type('hunter2');
    screen.press('a', all);
    await expect.poll(async () => (await page('fields')).locator('#password').inputValue()).toBe('hunter2');
    expect(await copyFromBrowser(screen.id, screen.key, screen.state!.activeTabId!, false)).toEqual({ text: '' });
  });

  it('offers a dropdown\'s choices, which no picture of the page has', async () => {
    const screen = await open('lists', '/plan');
    const at = [screen.id, screen.key, screen.state!.activeTabId!, 100, 44] as const;
    const shot = await captureBrowserView(screen.id, screen.key, at[2]);
    expect(shot!.spots).toEqual([{ kind: 'list', x: 24, y: 24, width: 260, height: 40 }]);
    expect(await openBrowserList(...at)).toEqual({ selected: 0, options: [
      { index: 0, label: 'Design', group: null, disabled: false },
      { index: 1, label: 'Research', group: 'Far away', disabled: false },
      { index: 2, label: 'Sales', group: 'Far away', disabled: true },
    ] });
    await chooseBrowserOption(...at, 1);
    await screen.until('the choice', view => view.tab?.title === 'Chose Research');
    await openBrowserList(at[0], at[1], at[2], 100, 300).then(list => expect(list).toBeNull());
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
      const seen = await withAgentTurn('sizes', { chat: null, name: 'Planning' }, width);
      expect(seen).toBeGreaterThanOrEqual(1200);
      expect(browserControl('sizes')).toMatchObject({ state: 'agent', name: 'Planning' });
    } finally { vi.restoreAllMocks(); }
    expect(screen.click(100, 44)).toBe(true);
    await expect.poll(width).toBe(390);
    resizeBrowserView(screen.id, screen.key, { width: 430, height: 700, scale: 2 });
    await expect.poll(width).toBe(430);
  });

  it('opens, picks and closes tabs, and always leaves one', async () => {
    const screen = await open('tabs', '/popup');
    screen.click(100, 44);
    await screen.until('the popup', view => view.state!.tabs.length === 2);
    const popup = screen.state!.tabs.find(tab => tab.url.endsWith('/still'))?.id ?? screen.state!.tabs[1].id;
    await run(screen, { kind: 'select-tab', tabId: popup });
    await screen.until('its page', view => view.tab?.title === 'Still' && view.tab.icon?.startsWith('data:image/svg') === true);
    for (let left = 2; left > 0; left--) await run(screen, { kind: 'close-tab', tabId: screen.state!.activeTabId! });
    await screen.until('one blank tab', view => view.state!.tabs.length === 1 && view.tab?.blank === true);
    await expect(run(screen, { kind: 'select-tab', tabId: popup })).rejects.toThrow('already closed');
  });

  it('puts a click where it was made, even while a sharp picture is taken', async () => {
    const screen = await open('aim', '/clicks', { size: { width: 500, height: 640, scale: 2 } });
    for (let click = 1; click <= 5; click++) {
      const shot = captureBrowserView(screen.id, screen.key, screen.state!.activeTabId!);
      // At once, and once the picture has begun.
      if (click % 2) await new Promise(resolve => setTimeout(resolve, 25));
      screen.click(100, 44);
      await shot;
      await screen.until(`click ${click}`, view => view.tab?.title === String(click));
    }
    // And when the picture is asked for right behind it.
    resizeBrowserView(screen.id, screen.key, { width: 1600, height: 1100, scale: 3 });
    await captureBrowserView(screen.id, screen.key, screen.state!.activeTabId!);
    for (let click = 6; click <= 12; click++) {
      screen.click(100, 44);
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
      screen.click(100, 44);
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
      screen.click(100, 44);
      screen.type('sam');
      screen.click(100, 100);
      screen.type('hunter2');
      const typed = async () => (await page('order')).evaluate(() => [...document.querySelectorAll('input')].map(field => field.value).join(' '));
      await expect.poll(async () => (await typed()).length).toBe(11);
      if (await typed() !== 'sam hunter2') wrong.push(await typed());
      // Copying right after a click and a select all copies that, not what was there before.
      screen.click(100, 44);
      screen.press('a', { code: 'KeyA', keyCode: 65, modifiers: process.platform === 'darwin' ? 4 : 2 });
      const { text } = await copyFromBrowser(screen.id, screen.key, screen.state!.activeTabId!, false);
      if (text !== 'sam') wrong.push(`copied "${text}"`);
    }
    expect(wrong).toEqual([]);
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
      screen.click(100, 44);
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
    await (await page('nag')).evaluate(() => { window.open('/still'); });
    await screen.until('the one nobody asked for', view => view.state!.tabs.some(tab => tab.title === 'Still'));
    await new Promise(resolve => setTimeout(resolve, 300));
    expect(screen.tab?.title).toBe('Touched');
    const from = screen.state!.activeTabId;
    // What the person picks from a dropdown does count.
    await chooseBrowserOption(screen.id, screen.key, from!, 100, 140, 1);
    await screen.until('what they picked', view => view.tab?.title === 'Still' && view.state!.activeTabId !== from);
    await run(screen, { kind: 'close-tab', tabId: screen.state!.activeTabId! });
    await screen.until('where the dropdown was', view => view.state!.activeTabId === from);
    // Nothing says which page a link like this came from, and it's still what they clicked.
    screen.click(60, 44);
    await screen.until('the link\'s page', view => view.tab?.title === 'Sign in');
    await run(screen, { kind: 'close-tab', tabId: screen.state!.activeTabId! });
    await screen.until('where the link was', view => view.state!.activeTabId === from);
    // However long the site takes, and wherever the page they were on goes meanwhile.
    screen.click(60, 84);
    await new Promise(resolve => setTimeout(resolve, 5_500));
    expect(screen.tab?.url).toBe(`${site.origin}/still?after`);
    site.release();
    await screen.until('the slow page', view => view.tab?.title === 'Slow');
  }, 40_000);

  it('shows a page another page writes, not a new tab', async () => {
    const screen = await open('written', '/writes');
    screen.click(100, 44);
    await screen.until('what it wrote', view => view.state!.tabs.length === 2 && view.tab?.title === 'Receipt');
    expect(screen.tab!.blank).toBe(false);
    await run(screen, { kind: 'close-tab', tabId: screen.state!.activeTabId! });
    await screen.until('the page that wrote it', view => view.tab?.title === 'Writes');
    screen.click(100, 100);
    await screen.until('one with no title either', view => view.state!.tabs.length === 2 && view.tab?.title === '' && view.tab.blank === false);
    // A tab the person asks for is a new one, however soon after a click.
    await run(screen, { kind: 'new-tab' });
    await screen.until('a new tab', view => view.state!.tabs.length === 3 && view.tab?.blank === true);
  });

  it('keeps someone where they are when they open a link behind', async () => {
    const screen = await open('behind', '/');
    const at = await (await page('behind')).locator('a').boundingBox();
    const mouse = { kind: 'mouse' as const, x: Math.round(at!.x + 10), y: Math.round(at!.y + 10), button: 'left' as const, clicks: 1, modifiers: process.platform === 'darwin' ? 4 : 2 };
    screen.send({ ...mouse, action: 'down' }, { ...mouse, action: 'up' });
    await screen.until('the tab behind', view => view.state!.tabs.length === 2 && view.state!.tabs.some(tab => tab.title === 'Sign in'));
    await new Promise(resolve => setTimeout(resolve, 300));
    expect(screen.tab?.title).toBe('Northwind');
  });

  /** Send files the way a screen does, in pieces. */
  async function send(screen: TestScreen, ...files: Array<[name: string, body: string]>): Promise<string> {
    const batch = randomUUID();
    for (const [index, [name, body]] of files.entries()) {
      for (let offset = 0; offset < body.length; offset += 4) {
        await uploadToBrowser(screen.id, screen.key, { batch, index, name, offset, data: Buffer.from(body.slice(offset, offset + 4)).toString('base64') });
      }
    }
    return batch;
  }

  it('gives the page files from the person\'s own device', async () => {
    const screen = await open('files', '/attach');
    screen.click(100, 44);
    await screen.until('the page to ask', view => view.state?.chooser != null);
    expect(screen.state!.chooser).toMatchObject({ multiple: false, accept: '.pdf,text/plain', folder: false, site: new URL(site.origin).host });
    await run(screen, { kind: 'choose-files', chooser: screen.state!.chooser!.id, batch: await send(screen, ['Ada\'s plan.txt', 'Review by Thursday']) });
    await screen.until('the file', view => view.tab?.title === 'Got Ada\'s plan.txt 18 Review by Thursday' && view.state!.chooser === null);
    screen.click(100, 100);
    await screen.until('several', view => view.state?.chooser?.multiple === true);
    await run(screen, { kind: 'choose-files', chooser: screen.state!.chooser!.id, batch: await send(screen, ['a.png', 'one'], ['a.png', 'two']) });
    await screen.until('both, under one name', view => view.tab?.title === 'Got a.png 3 one|a.png 3 two');
    // Someone who changes their mind can ask again.
    screen.click(100, 44);
    await screen.until('the page to ask again', view => view.state?.chooser != null);
    const { id } = screen.state!.chooser!;
    await run(screen, { kind: 'choose-files', chooser: id, batch: null });
    await screen.until('nothing asked', view => view.state!.chooser === null);
    await expect(run(screen, { kind: 'choose-files', chooser: id, batch: await send(screen, ['late.txt', 'late']) })).rejects.toThrow('isn\'t asking');
    screen.click(100, 156);
    await screen.until('a folder', view => view.state?.chooser?.folder === true);
    await go(screen, '/still');
    expect(screen.state!.chooser).toBeNull();
  });

  it('gives the page a file of any size', async () => {
    const screen = await open('big', '/attach');
    screen.click(100, 44);
    await screen.until('the page to ask', view => view.state?.chooser != null);
    const batch = await send(screen, ['film.txt', 'Opening']);
    // Longer on disk without sending it all, past the 50 MB that fits through the browser's own connection.
    const [file] = await uploadedFiles(batch);
    fs.truncateSync(file, 60 * 1024 * 1024);
    await run(screen, { kind: 'choose-files', chooser: screen.state!.chooser!.id, batch });
    await screen.until('all of it', view => view.tab?.title === `Got film.txt ${60 * 1024 * 1024}`);
  });

  it('drops files where they were let go', async () => {
    const screen = await open('dropped', '/attach');
    await run(screen, { kind: 'drop-files', batch: await send(screen, ['notes.txt', 'All good']), x: 200, y: 280 });
    await screen.until('the file', view => view.tab?.title === 'Got notes.txt 8 All good');
  });

  it('shows how far a download is, and stops one', async () => {
    const screen = await open('downloads', '/export');
    const file = () => screen.state!.downloads[0];
    screen.click(60, 44);
    await screen.until('half of it', () => file()?.received >= 200_000);
    expect(file()).toMatchObject({ name: 'export.bin', state: 'running', total: 400_000, mine: true, fileName: null, site: new URL(site.origin).host });
    site.release();
    await screen.until('all of it', () => file().state === 'done');
    expect(fs.statSync(attachmentPath(file().fileName!)).size).toBe(400_000);
    screen.click(60, 44);
    await screen.until('another', view => view.state!.downloads.length === 2 && file().received > 0);
    await run(screen, { kind: 'cancel-download', id: file().id });
    await screen.until('it to stop', () => file().state === 'canceled');
    await run(screen, { kind: 'clear-downloads' });
    await screen.until('an empty list', view => view.state!.downloads.length === 0);
  });

  it('plays a page on the screen it is used from, and nowhere else', async () => {
    const screen = await open('sound', '/tone', { sound: 'on' });
    const other = await open('sound', undefined, { sound: 'on' });
    screen.click(100, 44);
    await screen.until('the tone', view => view.sounds.length > 3 && view.state!.playing);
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
    screen.click(100, 44);
    await screen.until('silence', view => view.tab?.title === 'Paused' && !view.state!.playing);
    // Playing again is heard again, and so is the next page.
    screen.click(100, 44);
    await screen.until('the tone again', view => view.state!.playing);
    await run(screen, { kind: 'reload' });
    await screen.until('it to end', view => !view.state!.playing && view.tab?.title === 'Tone' && !view.state!.loading);
    screen.click(100, 44);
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

  it('says the browser was closed, and doesn\'t start it again by itself', async () => {
    const screen = await open('closing', '/still');
    const session = await getSession({ profile: 'closing' });
    await session.agent.browser.newBrowserCDPSession().then(cdp => cdp.send('Browser.close')).catch(() => {});
    await screen.done;
    expect(screen.ended).toBe('closed');
  });
});
