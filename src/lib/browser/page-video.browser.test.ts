/** Pictures of a page as video, made by a real Chromium. */
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startBrowserHome } from '@/test/fixtures/browser-home';
import { testChromiumPath } from '@/test/fixtures/test-chromium';
import { PageVideo } from './page-video';

const chromium = testChromiumPath();

/** A page of noise, which a video can't make small by itself, with a mark on it. */
async function picture(width: number, height: number, mark?: { left: number; top: number }): Promise<string> {
  const noise = Buffer.alloc(width * height * 3);
  for (let i = 0; i < noise.length; i++) noise[i] = (i * 2_654_435_761) >>> 25;
  if (mark) for (let y = mark.top; y < mark.top + 8; y++) noise.fill(255, (y * width + mark.left) * 3, (y * width + mark.left + 8) * 3);
  return (await sharp(noise, { raw: { width, height, channels: 3 } }).jpeg({ quality: 90, chromaSubsampling: '4:4:4' }).toBuffer()).toString('base64');
}

describe.skipIf(!chromium)('a page as video', () => {
  let home: ReturnType<typeof startBrowserHome>;
  let video: PageVideo;
  beforeAll(async () => { home = startBrowserHome(chromium!); video = (await PageVideo.open())!; });
  afterAll(async () => { video.close(); await home.stop(); });

  it('says only what changed, and which parts of the page that was', async () => {
    const still = await picture(320, 200);
    const first = (await video.add(still))!;
    expect(first).toMatchObject({ key: true, changed: null, across: 320, down: 200 });
    // Ten columns of 32 pixels, so this is in the third of the second row.
    const next = (await video.add(await picture(320, 200, { left: 72, top: 40 })))!;
    expect(next).toMatchObject({ key: false, changed: [12] });
    expect(next.data.length).toBeLessThan(first.data.length / 5);
    expect((await video.add(await picture(320, 200, { left: 72, top: 40 })))!.changed).toEqual([]);
  });

  it('starts again for a page of another size, an odd one too', async () => {
    expect(await video.add(await picture(333, 211))).toMatchObject({ key: true, changed: null, across: 333, down: 211 });
    // The last column and row are narrower than the rest.
    expect(await video.add(await picture(333, 211, { left: 324, top: 203 }))).toMatchObject({ key: false, changed: [76] });
  });

  it('goes on from a picture the screen has already', async () => {
    const own = (await PageVideo.open())!;
    await own.has(await picture(320, 200));
    expect(await own.add(await picture(320, 200, { left: 4, top: 4 }))).toMatchObject({ key: true, changed: [0] });
    own.close();
  });

  it('needs none of the ones before it once it broke on the screen', async () => {
    video.startOver();
    expect(await video.add(await picture(333, 211))).toMatchObject({ key: true, changed: null });
    expect(await video.add(await picture(333, 211))).toMatchObject({ key: false, changed: [] });
  });

  it('gives up when what it\'s given is no picture', async () => {
    await expect(video.add('bm90IGEgcGljdHVyZQ==')).rejects.toThrow();
  });
});
