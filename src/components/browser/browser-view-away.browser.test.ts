/** The Browser view on another device than the Home: the page as video, over a connection that takes its time. */
import sharp from 'sharp';
import type { Page } from 'playwright-core';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { setBrowserHandBack } from '@/lib/browser/control';
import { startTestSite, type TestSite } from '@/test/fixtures/browser-site';
import { BROWSER_SETUP_MS } from '@/test/fixtures/browser-timeouts';
import { startBrowserViewPage, type BrowserViewPage } from '@/test/fixtures/browser-view-page';
import { testChromiumPath } from '@/test/fixtures/test-chromium';

const chromium = testChromiumPath();
interface Watched { played: number; keys: number; broken: number }

describe.skipIf(!chromium)('the Browser view from another device', () => {
  let view: BrowserViewPage;
  let site: TestSite;
  const pages: Page[] = [];
  beforeAll(async () => {
    [view, site] = await Promise.all([startBrowserViewPage(chromium!, { delayMs: 40, mbps: 40 }), startTestSite()]);
    setBrowserHandBack(() => {});
  }, BROWSER_SETUP_MS);
  afterEach(async () => {
    await Promise.all(pages.splice(0).map(page => page.context().close()));
    await view.closeBrowsers();
    expect(view.complaints.splice(0)).toEqual([]);
  }, 30_000);
  afterAll(async () => { await view?.close(); await site?.close(); }, 60_000);

  /** Counts what's played, and breaks it when `breaks` says so. */
  const watch = async (page: Page, breaks: 'never' | 'once' | 'always'): Promise<void> => void await page.addInitScript(breaks => {
    const watched = (window as unknown as { watched: Watched }).watched = { played: 0, keys: 0, broken: 0 };
    const Real = window.VideoDecoder;
    if (!Real) return;
    window.VideoDecoder = class extends Real {
      decode(chunk: EncodedVideoChunk) {
        if (breaks === 'always' ? watched.keys > 0 : breaks === 'once' && watched.played === 3 && !watched.broken) { watched.broken++; throw new Error('The phone took the decoder'); }
        watched.played++;
        if (chunk.type === 'key') watched.keys++;
        super.decode(chunk);
      }
    };
  }, breaks);
  const watched = (page: Page) => page.evaluate(() => (window as unknown as { watched: Watched }).watched);

  async function open(profile: string, path: string, { breaks = 'never', ...options }: { breaks?: 'never' | 'once' | 'always' } & Parameters<BrowserViewPage['open']>[0] = {}): Promise<{ page: Page; remote: Page }> {
    const page = await view.open({ profile, away: true, before: page => watch(page, breaks), ...options });
    pages.push(page);
    await page.locator('[data-browser-page="ready"]').waitFor({ timeout: 25_000 });
    const remote = await view.remote(profile);
    await remote.goto(site.origin + path);
    // It blinks here and never in a screenshot, so they'd never be the same.
    await remote.addStyleTag({ content: '* { caret-color: transparent !important }' });
    await page.getByRole('img', { name: `The page: ${await remote.title()}` }).waitFor();
    return { page, remote };
  }
  const canvas = (page: Page) => page.locator('.ri-browser-page canvas');
  const shown = async (page: Page): Promise<Buffer> => Buffer.from((await canvas(page).evaluate((canvas: HTMLCanvasElement) => canvas.toDataURL('image/png'))).split(',')[1], 'base64');
  /** How far the picture is from the page, on average and where it's worst, out of 255. Squares of eight, so one stray pixel is nothing. */
  async function apart(page: Page, remote: Page): Promise<{ average: number; worst: number }> {
    const seen = await shown(page);
    const real = await remote.screenshot({ scale: 'device' });
    const { width, height } = await sharp(real).metadata();
    const small = (image: Buffer) => sharp(image).resize(width, height, { fit: 'fill' }).removeAlpha().greyscale().resize(Math.ceil(width / 8), Math.ceil(height / 8), { fit: 'fill', kernel: 'cubic' }).raw().toBuffer();
    const [a, b] = await Promise.all([small(seen), small(real)]);
    let sum = 0, worst = 0;
    for (let i = 0; i < a.length; i++) { const by = Math.abs(a[i] - b[i]); sum += by; worst = Math.max(worst, by); }
    return { average: sum / a.length, worst };
  }
  /** They see what the page shows, at their screen's resolution. Taking a screenshot of it disturbs the view for a moment, so not too often. */
  const same = (page: Page, remote: Page, scale = 1) => page.waitForTimeout(1_000).then(() => expect.poll(async () => ({ ...await apart(page, remote), scale: await canvas(page).evaluate((canvas: HTMLCanvasElement) => canvas.width / canvas.clientWidth) }), { timeout: 12_000, interval: 2_500 })
    // Words are drawn a little differently in a JPEG, and Linux now and then draws all of them 27 off. Anything left behind is over 150.
    .toEqual({ average: expect.closeTo(0, 0), worst: expect.toSatisfy((by: number) => by < 50, 'close'), scale }));
  /** But for the last bit of a few colors, which Brave flips as the test reads the picture. */
  const untouched = (a: Buffer, b: Buffer) => a.length === b.length && a.every((value, i) => Math.abs(value - b[i]) <= 1);
  /** Move the page about, long enough for the video to begin and to be what's drawn. */
  const stir = (remote: Page, ms = 1_500) => remote.evaluate(ms => new Promise<void>(resolve => {
    const box = document.body.appendChild(document.createElement('div'));
    box.style.cssText = 'position:fixed;left:200px;top:300px;width:200px;height:200px;background:#36c';
    const from = performance.now();
    (function move() {
      const at = performance.now() - from;
      box.style.transform = `translateX(${Math.round(at / 5) % 300}px)`;
      if (at < ms) requestAnimationFrame(move); else { box.remove(); resolve(); }
    })();
  }), ms);
  /** The same, for as long as it takes. A busy computer makes a few pictures a second. */
  const playing = (page: Page, remote: Page) => expect.poll(async () => { await stir(remote, 1_000); return (await watched(page)).played; }, { timeout: 30_000 }).toBeGreaterThan(5);

  it('plays the page, and ends on what it shows, sharp', async () => {
    const { page, remote } = await open('away-play', '/keys', { deviceScaleFactor: 2 });
    await playing(page, remote);
    // Whole pictures are for when everything changes.
    expect((await watched(page)).keys).toBeLessThanOrEqual(3);
    await same(page, remote, 2);
  }, 90_000);

  it('types a letter without touching the rest of the page', async () => {
    const { page, remote } = await open('away-type', '/keys', { deviceScaleFactor: 2 });
    await stir(remote);
    await same(page, remote, 2);
    await page.waitForTimeout(600);
    // Everything but the box they type in, and the marker that goes with it.
    const rest = async () => sharp(await shown(page)).extract({ left: 0, top: 400, width: 1_900, height: 600 }).raw().toBuffer();
    const before = await rest();
    await page.locator('.ri-browser-page').click({ position: { x: 100, y: 60 } });
    await page.keyboard.type('plan');
    await expect.poll(() => remote.locator('#box').inputValue()).toBe('plan');
    await same(page, remote, 2);
    expect(untouched(before, await rest())).toBe(true);
  });

  it.each([true, false])('sharpens a quiet change whole, at the edge of the page too (away: %s)', async away => {
    const { page, remote } = await open(`away-quiet-${away}`, '/quiet', { deviceScaleFactor: 2, away });
    // The same page as their own screen would draw it. A picture of the streamed one is half the size, and taking a bigger one disturbs it.
    const own = await page.context().browser()!.newContext({ viewport: await remote.evaluate(() => ({ width: innerWidth, height: innerHeight })), deviceScaleFactor: 2 });
    try {
      const plain = await own.newPage();
      await plain.goto(remote.url());
      const both = async (change: () => void) => { await remote.evaluate(change); await plain.evaluate(change); };
      /**
       * How far a part is from the page: its words, point by point, and how much of what's behind them is another color.
       * Words that stayed blurry are over 13, and sharp ones up to 3, since Linux smooths the letters of the two differently.
       */
      const off = async (left: number, top: number, width: number, height: number) => {
        const cut = (image: Buffer) => sharp(image).extract({ left: left * 2, top: top * 2, width: width * 2, height: height * 2 }).greyscale().raw().toBuffer();
        const [seen, real] = await Promise.all([cut(await shown(page)), cut(await plain.screenshot({ scale: 'device' }))]);
        const counts = new Map<number, number>();
        for (const value of real) counts.set(value, (counts.get(value) ?? 0) + 1);
        const behind = [...counts].sort((a, b) => b[1] - a[1])[0];
        let words = 0, bare = 0;
        for (const [i, value] of seen.entries()) {
          const by = Math.abs(value - real[i]);
          words += by;
          if (real[i] === behind[0] && by > 10) bare++;
        }
        return { words: words / seen.length, behind: bare / behind[1] };
      };
      const near = async (...box: Parameters<typeof off>) => {
        await page.waitForTimeout(1_500);
        await expect.poll(() => off(...box), { timeout: 12_000, interval: 2_500 }).toEqual({ words: expect.toSatisfy((by: number) => by < 5, 'sharp'), behind: expect.toSatisfy((share: number) => share < 0.03, 'all there') });
      };
      await near(0, 0, 200, 40);
      await both(() => { document.getElementById('row')!.className = 'on'; });
      await near(0, 0, 200, 40);
      // What changes after that has its own turn.
      await both(() => { document.getElementById('words')!.textContent = 'These words are new, and as sharp as the ones before them were.'; });
      await near(300, 320, 400, 60);
      await page.locator('.ri-browser-page').hover({ position: { x: 120, y: 116 } });
      await plain.mouse.move(120, 116);
      await near(95, 95, 70, 42);
    } finally {
      await own.close();
    }
  }, 90_000);

  it('carries on after a phone took the decoder away', async () => {
    const { page, remote } = await open('away-once', '/keys', { breaks: 'once' });
    await playing(page, remote);
    const { broken, keys } = await watched(page);
    expect(broken).toBe(1);
    expect(keys).toBeGreaterThan(1);
    await same(page, remote);
  }, 90_000);

  it('shows whole pictures where video won\'t play', async () => {
    for (const how of ['always', 'without'] as const) {
      const { page, remote } = await open(`away-${how}`, '/keys', how === 'always' ? { breaks: 'always' } : { before: async page => { await page.addInitScript(() => { delete (window as { VideoDecoder?: unknown }).VideoDecoder; }); } });
      await stir(remote, 2_500);
      await remote.evaluate(() => { document.body.style.background = 'rgb(0, 128, 0)'; });
      await same(page, remote);
    }
  }, 60_000);

  it('is right at an odd size, and after the window changes to another', async () => {
    const { page, remote } = await open('away-odd', '/keys', { viewport: { width: 801, height: 613 } });
    await stir(remote);
    await same(page, remote);
    await page.setViewportSize({ width: 703, height: 555 });
    await expect.poll(() => remote.evaluate(() => innerWidth)).toBe(703);
    await stir(remote);
    await same(page, remote);
  });

  it('stands still while they pick something, and shows what happened since after', async () => {
    const { page, remote } = await open('away-pick', '/keys', { beside: true });
    await stir(remote);
    await page.getByRole('button', { name: 'Pick something for the chat' }).click();
    // It's outlined once the page holds still.
    await page.locator('.ri-browser-page').hover({ position: { x: 100, y: 45 } });
    await page.locator('.ri-browser-outline').waitFor();
    const still = await shown(page);
    const green = remote.evaluate(() => { document.body.style.background = 'rgb(0, 128, 0)'; });
    await Promise.all([green, stir(remote)]);
    expect(untouched(await sharp(still).raw().toBuffer(), await sharp(await shown(page)).raw().toBuffer())).toBe(true);
    await page.keyboard.press('Escape');
    await same(page, remote);
  });
});
