/** The live preview under a chat's tools, in one real browser showing another. */
import net from 'node:net';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { chromium as playwright, type Page } from 'playwright-core';
import { getSession, inStep, moveTo, newTab } from '@/lib/browser/runtime';
import { startTestSite, type TestSite } from '@/test/fixtures/browser-site';
import { startBrowserViewPage, type BrowserViewPage } from '@/test/fixtures/browser-view-page';
import { testChromiumPath } from '@/test/fixtures/test-chromium';

const chromium = testChromiumPath();
const freePort = () => new Promise<number>(resolve => { const server = net.createServer().listen(0, '127.0.0.1', () => { const { port } = server.address() as net.AddressInfo; server.close(() => resolve(port)); }); });

describe.skipIf(!chromium)('the preview of what a chat is browsing', () => {
  let view: BrowserViewPage;
  let site: TestSite;
  const pages: Page[] = [];
  beforeAll(async () => { [view, site] = await Promise.all([startBrowserViewPage(chromium!), startTestSite()]); }, 60_000);
  afterEach(async () => { await Promise.all(pages.splice(0).map(page => page.context().close())); await view.closeBrowsers(); });
  afterAll(async () => { await view.close(); await site.close(); }, 60_000);

  const open = async (chat: string, viewport = { width: 1440, height: 900 }) => {
    const page = await view.open({ chat, viewport });
    pages.push(page);
    return page;
  };
  const browse = async (chat: string, address: string) => {
    const session = await getSession({ profile: 'agent', headless: true });
    const work = moveTo(session, chat, await newTab(session));
    await inStep(work, () => work.page.goto(site.origin + address));
    return work;
  };
  const preview = (page: Page) => page.getByRole('group', { name: 'What the agent is browsing' });

  it('appears when the agent browses, keeps up with it, and opens Browser', async () => {
    const page = await open('one');
    await page.getByRole('group', { name: 'Tools' }).first().waitFor();
    await page.waitForTimeout(300);
    expect(await preview(page).count()).toBe(0);

    const work = await browse('one', '/plan');
    await preview(page).waitFor();
    const picture = preview(page).locator('img');
    const first = await picture.getAttribute('src');
    await work.page.evaluate(() => { document.title = 'Moved on'; document.body.style.background = 'rgb(200, 30, 30)'; });
    await vi.waitFor(async () => {
      expect(await picture.getAttribute('src')).not.toBe(first);
      expect(await preview(page).textContent()).toContain('Moved on');
    }, { timeout: 5_000 });
    // Under the tools, not over them.
    const [tools, box] = await Promise.all([page.getByRole('group', { name: 'Tools' }).first().boundingBox(), preview(page).boundingBox()]);
    expect(box!.y).toBeGreaterThanOrEqual(tools!.y + tools!.height);
    expect(box!.width).toBe(tools!.width);

    await page.getByRole('button', { name: 'Open Browser: Moved on' }).click();
    expect(await page.evaluate(() => (window as unknown as { opened: number }).opened)).toBe(1);

    await view.closeBrowsers();
    await vi.waitFor(async () => expect(await preview(page).count()).toBe(0), { timeout: 5_000 });
    expect(view.complaints).toEqual([]);
  }, 60_000);

  it('stays away once closed, and where there\'s no room', async () => {
    await browse('two', '/plan');
    const page = await open('two');
    await preview(page).waitFor();
    // Making the window small folds the tools, and it goes with them.
    await page.setViewportSize({ width: 1000, height: 900 });
    await vi.waitFor(async () => expect(await preview(page).count()).toBe(0));
    await page.setViewportSize({ width: 1440, height: 700 });
    await page.waitForTimeout(500);
    expect(await preview(page).count()).toBe(0);
    await page.setViewportSize({ width: 1440, height: 900 });
    await preview(page).waitFor();

    await page.getByRole('button', { name: 'Hide this preview' }).click();
    await vi.waitFor(async () => expect(await preview(page).count()).toBe(0));
    await browse('two', '/login');
    await page.waitForTimeout(700);
    expect(await preview(page).count()).toBe(0);
  }, 60_000);

  /** What the floating window shows in the middle of its picture. */
  const floated = (page: Page) => page.evaluate(() => {
    const video = document.pictureInPictureElement as HTMLVideoElement | null;
    if (!video) return null;
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 1;
    const context = canvas.getContext('2d')!;
    context.drawImage(video, video.videoWidth / 2, video.videoHeight / 2, 1, 1, 0, 0, 1, 1);
    const [red, green, blue] = context.getImageData(0, 0, 1, 1).data;
    return { color: red > 200 && blue < 60 ? 'red' : blue > 200 && red < 60 ? 'blue' : green > 100 && red < 60 ? 'green' : 'other', width: video.videoWidth };
  });
  const paint = (page: Page, color: string) => page.evaluate(color => { document.body.innerHTML = ''; document.documentElement.style.background = document.body.style.background = color; }, color);
  const RED = 'rgb(230, 20, 20)', GREEN = 'rgb(20, 140, 20)', BLUE = 'rgb(20, 20, 230)';

  it('floats on top of other apps, and stays when they leave the chat', async () => {
    const work = await browse('three', '/plan');
    await paint(work.page, RED);
    const page = await open('three');
    const float = page.getByRole('button', { name: 'Keep on top of other apps' });
    await float.click();
    await vi.waitFor(async () => expect(await floated(page)).toMatchObject({ color: 'red' }), { timeout: 10_000 });
    // One picture of it is enough.
    await vi.waitFor(async () => expect(await preview(page).count()).toBe(0));
    // Sharper than the corner of the chat, since they can make it bigger.
    await vi.waitFor(async () => expect((await floated(page))!.width).toBeGreaterThan(576), { timeout: 10_000 });

    // Closing it puts it back.
    await page.evaluate(() => document.exitPictureInPicture());
    await float.waitFor();
    expect(await page.locator('video').count()).toBe(0);

    await float.click();
    await vi.waitFor(async () => expect(await floated(page)).toMatchObject({ color: 'red' }), { timeout: 10_000 });
    await page.evaluate(() => (window as unknown as { leave: () => void }).leave());
    await paint(work.page, GREEN);
    await vi.waitFor(async () => expect(await floated(page)).toMatchObject({ color: 'green' }), { timeout: 10_000 });
    expect(view.complaints).toEqual([]);
  }, 60_000);

  it('keeps up while they\'re in another tab, to the last picture', async () => {
    const work = await browse('four', '/plan');
    await paint(work.page, RED);
    const signedIn = await open('four');
    // Playwright tells its pages they're always in front, except in a browser it's told to leave alone.
    const port = await freePort();
    const own = await playwright.launch({ headless: true, executablePath: chromium!, args: [`--remote-debugging-port=${port}`] });
    try {
      const context = (await playwright.connectOverCDP(`http://127.0.0.1:${port}`, { noDefaults: true })).contexts()[0];
      await context.addCookies(await signedIn.context().cookies());
      const page = await context.newPage();
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto(signedIn.url());
      await page.getByRole('button', { name: 'Keep on top of other apps' }).click();
      await vi.waitFor(async () => expect(await floated(page)).toMatchObject({ color: 'red' }), { timeout: 10_000 });
      await (await context.newPage()).bringToFront();
      await vi.waitFor(async () => expect(await page.evaluate(() => document.visibilityState)).toBe('hidden'));
      for (const [color, name] of [[BLUE, 'blue'], [GREEN, 'green']]) {
        await paint(work.page, color);
        await vi.waitFor(async () => expect(await floated(page)).toMatchObject({ color: name }), { timeout: 10_000 });
      }
    } finally { await own.close(); }
  }, 60_000);

  it('stays through an agent\'s next page, and closes once there\'s been nothing to see for a while', async () => {
    const work = await browse('five', '/plan');
    await paint(work.page, RED);
    const page = await open('five');
    await page.clock.install();
    await page.getByRole('button', { name: 'Keep on top of other apps' }).click();
    await vi.waitFor(async () => expect(await floated(page)).toMatchObject({ color: 'red' }), { timeout: 10_000 });
    await work.page.close();
    await page.waitForTimeout(500);
    await page.clock.fastForward(20_000);
    expect(await floated(page)).not.toBeNull();
    const next = await browse('five', '/plan');
    await paint(next.page, BLUE);
    await vi.waitFor(async () => expect(await floated(page)).toMatchObject({ color: 'blue' }), { timeout: 10_000 });
    await page.clock.fastForward(20_000);
    expect(await floated(page)).toMatchObject({ color: 'blue' });

    await next.page.close();
    await page.waitForTimeout(500);
    await page.clock.fastForward(31_000);
    await vi.waitFor(async () => expect(await floated(page)).toBeNull());
  }, 60_000);
});
