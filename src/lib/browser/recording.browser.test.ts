/** A video of what an agent does, made with real browsers. */
import fs from 'node:fs';
import path from 'node:path';
import { chromium as playwright, type Browser } from 'playwright-core';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { getAttachmentsDir } from '@/lib/config/paths';
import { startBrowserHome } from '@/test/fixtures/browser-home';
import { startTestSite, type TestSite } from '@/test/fixtures/browser-site';
import { testChromiumPath } from '@/test/fixtures/test-chromium';
import { startRecording, stopRecording } from './recording';
import { getSession, inStep, moveTo, newTab, pointAt, stopBrowser } from './runtime';

const chromium = testChromiumPath();

describe.skipIf(!chromium)('recording what an agent does', () => {
  let home: ReturnType<typeof startBrowserHome>;
  let site: TestSite;
  let player: Browser;
  beforeAll(async () => {
    home = startBrowserHome(chromium!);
    [site, player] = await Promise.all([startTestSite(), playwright.launch({ headless: true, executablePath: chromium! })]);
  }, 60_000);
  afterEach(() => stopBrowser('agent', { whole: true }));
  afterAll(async () => { await Promise.all([home.stop(), site.close(), player.close()]); });

  /** The color at a place in the video, at a time. */
  async function look(file: string, type: string, places: Array<{ at: number; x: number; y: number }>) {
    const page = await player.newPage();
    try {
      return await page.evaluate(async ({ url, places }) => {
        const video = document.createElement('video');
        video.muted = true;
        video.src = url;
        await new Promise((resolve, reject) => { video.onloadeddata = resolve; video.onerror = () => reject(new Error('It doesn\'t play')); });
        const canvas = document.createElement('canvas');
        canvas.width = video.videoWidth; canvas.height = video.videoHeight;
        const context = canvas.getContext('2d')!;
        const colors: number[][] = [];
        for (const { at, x, y } of places) {
          // It can say it's there with the picture from before still up, so this waits for the new one too.
          const drawn = new Promise(resolve => { video.requestVideoFrameCallback(resolve); setTimeout(resolve, 2_000); });
          await new Promise(resolve => { video.onseeked = resolve; video.currentTime = Math.min(at, video.duration - 0.05); });
          await drawn;
          context.drawImage(video, 0, 0);
          colors.push([...context.getImageData(x * canvas.width, y * canvas.height, 1, 1).data].slice(0, 3).map(value => Math.round(value / 64)));
        }
        return { duration: video.duration, width: video.videoWidth, height: video.videoHeight, colors };
      }, { url: `data:${type};base64,${fs.readFileSync(file).toString('base64')}`, places });
    } finally { await page.close(); }
  }

  it('shows the page from start to end, across tabs, with the agent\'s pointer', async () => {
    const session = await getSession({ profile: 'agent', headless: true });
    const work = moveTo(session, 'chat', session.front);
    const paint = (color: string) => work.page.evaluate(color => { document.body.innerHTML = ''; document.documentElement.style.background = color; }, color);
    await inStep(work, () => work.page.goto(`${site.origin}/plan`));
    await paint('rgb(255, 0, 0)');
    await startRecording('chat');
    await expect(startRecording('chat')).rejects.toThrow('already recording');
    await new Promise(resolve => setTimeout(resolve, 1_200));
    const size = await work.page.evaluate(() => [innerWidth, innerHeight]);
    pointAt(work, work.page, { x: size[0] / 2, y: size[1] / 2, click: true });
    await new Promise(resolve => setTimeout(resolve, 1_200));
    // The chat goes on in another tab, and so does the video.
    moveTo(session, 'chat', await newTab(session));
    await inStep(work, () => work.page.goto(`${site.origin}/plan`));
    await new Promise(resolve => setTimeout(resolve, 1_000));
    // What it does right before it stops is in there too.
    await paint('rgb(0, 0, 255)');

    const { attachment, seconds } = await stopRecording('chat');
    expect(attachment.originalName).toMatch(/ recording\.(mp4|webm)$/);
    expect(seconds).toBeGreaterThanOrEqual(3);
    const file = path.join(getAttachmentsDir(), attachment.fileName);
    const corner = { x: 0.1, y: 0.9 };
    const seen = await look(file, attachment.mimeType, [{ at: 0.4, ...corner }, { at: 2, ...corner }, { at: 2, x: 0.5 + 6 / size[0], y: 0.5 + 6 / size[1] }, { at: 60, ...corner }]);
    expect(seen.colors).toEqual([[4, 0, 0], [4, 0, 0], [expect.any(Number), expect.any(Number), expect.any(Number)], [0, 0, 4]]);
    // The pointer is where it pointed.
    expect(seen.colors[2]).not.toEqual([4, 0, 0]);
    expect(seen.width).toBeLessThanOrEqual(1280);
    // MP4 knows how long it is before it has played.
    if (attachment.mimeType === 'video/mp4') expect(seen.duration).toBeCloseTo(seconds, -1);

    await expect(stopRecording('chat')).rejects.toThrow('Nothing is being recorded');
  }, 60_000);

  it('keeps what there is when the browser closes, and says so when there was nothing', async () => {
    const session = await getSession({ profile: 'agent', headless: true });
    const work = moveTo(session, 'chat', session.front);
    await inStep(work, () => work.page.goto(`${site.origin}/plan`));
    await startRecording('chat');
    await new Promise(resolve => setTimeout(resolve, 1_000));
    await stopBrowser('agent', { whole: true });
    expect((await stopRecording('chat')).attachment.size).toBeGreaterThan(1_000);

    await startRecording('other');
    await expect(stopRecording('other')).rejects.toThrow('nothing to record');
  }, 60_000);
});
