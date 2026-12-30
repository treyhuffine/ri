/**
 * Pictures of a page as video, for a screen on another device.
 *
 * Chromium's screencast sends the whole page as a JPEG for every letter typed,
 * a few hundred kilobytes each. A home connection carries about twenty of those
 * a second. A video only says what changed: a few for something scrolling, one
 * for a letter.
 *
 * Node can't make video, so a small browser of Ri's own does. It opens when
 * someone looks from another device and closes when nobody has for a while.
 * Each screen has a video of its own, since one skips pictures that another
 * has time for.
 */
import { chromium, type Browser, type JSHandle, type Page } from 'playwright-core';
import { processState } from '@/lib/process-state';
import { resolveChromium } from './chromium';
import { getConfiguredChromiumPath } from './config';
import { PICTURE_TILE, PIXEL_BITS, VIDEO_CODEC, type BrowserViewVideo } from './viewer-contract';

/** Someone who looks away often looks back. */
const IDLE_MS = 60_000;
/** Making one takes about 10 ms. A computer this far behind is better off without. */
const LATE_MS = 2_000;

export type VideoPicture = Pick<BrowserViewVideo, 'data' | 'key' | 'changed' | 'across' | 'down'>;
type Maker = ReturnType<typeof createVideo>;
interface Studio { opening: Promise<{ browser: Browser; page: Page }>; users: number; timer: ReturnType<typeof setTimeout> | null }
const shared = processState('browser.video-studio', () => ({ studio: null as Studio | null }));

export class PageVideo {
  private closed = false;
  private constructor(private readonly studio: Studio, private readonly maker: JSHandle<Maker>) {}

  /** Null when this computer's Chromium can't. */
  static async open(): Promise<PageVideo | null> {
    const studio = enter();
    try {
      const { page } = await studio.opening;
      if (!await page.evaluate(async codec => (await VideoEncoder.isConfigSupported({ codec, width: 1280, height: 800, latencyMode: 'realtime' })).supported, VIDEO_CODEC)) throw new Error('No encoder');
      return new PageVideo(studio, await page.evaluateHandle(createVideo, { codec: VIDEO_CODEC, tile: PICTURE_TILE, bits: PIXEL_BITS }));
    } catch { leave(studio); return null; }
  }

  /** The screen has this one already, as a JPEG. What comes next is told apart from it. */
  async has(jpeg: string): Promise<void> { await this.within(this.maker.evaluate((own, jpeg) => own.look(jpeg).then(() => {}), jpeg)); }

  /** The next picture. Null when the encoder left it out, which it may to keep up. Rejects when it can't go on. */
  async add(jpeg: string): Promise<VideoPicture | null> { return this.within(this.maker.evaluate((own, jpeg) => own.add(jpeg), jpeg)); }

  /** It broke on the screen, so the next one mustn't need any before it. */
  startOver(): void { void this.maker.evaluate(own => own.startOver()).catch(() => { /* the next picture finds out */ }); }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    void this.maker.evaluate(own => own.close()).catch(() => {}).then(() => this.maker.dispose()).catch(() => {});
    leave(this.studio);
  }

  private within<T>(work: Promise<T>): Promise<T> {
    let timer: ReturnType<typeof setTimeout>;
    return Promise.race([work, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('Making the video takes too long')), LATE_MS); })]).finally(() => clearTimeout(timer));
  }
}

function enter(): Studio {
  const studio = shared.studio ??= { opening: openStudio(), users: 0, timer: null };
  if (studio.timer) clearTimeout(studio.timer);
  studio.timer = null;
  studio.users++;
  // One that crashed isn't used again. Whoever was using it goes back to JPEGs.
  const gone = () => { if (shared.studio === studio) shared.studio = null; };
  if (studio.users === 1) studio.opening.then(({ browser }) => browser.once('disconnected', gone), gone);
  return studio;
}

function leave(studio: Studio): void {
  if (--studio.users) return;
  studio.timer = setTimeout(() => {
    if (shared.studio === studio) shared.studio = null;
    void studio.opening.then(({ browser }) => browser.close()).catch(() => {});
  }, IDLE_MS);
  studio.timer.unref();
}

async function openStudio(): Promise<{ browser: Browser; page: Page }> {
  const { executablePath } = resolveChromium(getConfiguredChromiumPath()) ?? {};
  const browser = await chromium.launch({ headless: true, executablePath });
  try {
    const page = await browser.newPage();
    // Making video needs a page with HTTPS. This one never leaves the computer.
    // Tools that run TypeScript as it is, such as tsx, leave calls to `__name` in the functions sent there.
    await page.route('**/*', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><script>globalThis.__name = value => value</script>' }));
    await page.goto('https://ri.invalid/');
    return { browser, page };
  } catch (error) { await browser.close().catch(() => {}); throw error; }
}

/** Runs in that browser, so it uses nothing from outside itself. */
export function createVideo({ codec, tile, bits }: { codec: string; tile: number; bits: number }) {
  const canvas = new OffscreenCanvas(2, 2);
  const context = canvas.getContext('2d', { alpha: false, willReadFrequently: true })!;
  let before: Uint32Array | null = null;
  let width = 0, height = 0;
  let encoder: VideoEncoder | null = null;
  let made: ((chunk: EncodedVideoChunk) => void) | null = null;
  let failed: Error | null = null;
  /** What changed in pictures the encoder left out. Null: all of it. */
  let missed: number[] | null = [];

  /** Which tiles differ from the picture before. A page that stands still gives the same JPEG, so this is exact, which video isn't. */
  const look = async (jpeg: string): Promise<number[] | null> => {
    const image = await createImageBitmap(new Blob([Uint8Array.from(atob(jpeg), char => char.charCodeAt(0))], { type: 'image/jpeg' }));
    if (image.width !== width || image.height !== height) {
      ({ width, height } = image);
      // Video sizes are even. What's added is cut off again on the screen.
      canvas.width = width + (width % 2);
      canvas.height = height + (height % 2);
      before = null;
      encoder?.close();
      encoder = null;
    }
    if (canvas.width !== width || canvas.height !== height) context.drawImage(image, canvas.width - width, canvas.height - height);
    context.drawImage(image, 0, 0);
    image.close();
    const now = new Uint32Array(context.getImageData(0, 0, width, height).data.buffer);
    const was = before;
    before = now;
    if (!was) return null;
    const changed: number[] = [];
    const columns = Math.ceil(width / tile);
    for (let top = 0, row = 0; top < height; top += tile, row++) {
      const bottom = Math.min(top + tile, height);
      for (let column = 0; column < columns; column++) {
        const left = column * tile, right = Math.min(left + tile, width);
        each: for (let y = top; y < bottom; y++) {
          for (let i = y * width + left, end = y * width + right; i < end; i++) if ((now[i] ^ was[i]) & bits) { changed.push(row * columns + column); break each; }
        }
      }
    }
    return changed;
  };
  const begin = (): VideoEncoder => {
    const own = new VideoEncoder({ output: chunk => made?.(chunk), error: error => { failed = error; } });
    // Words stay readable while they move, for the same number of bytes.
    own.configure({ contentHint: 'text', codec, width: canvas.width, height: canvas.height, framerate: 60, bitrate: Math.min(10_000_000, canvas.width * canvas.height * 5), latencyMode: 'realtime', hardwareAcceleration: 'prefer-software' } as VideoEncoderConfig);
    return own;
  };

  return {
    look,
    async add(jpeg: string): Promise<{ data: string; key: boolean; changed: number[] | null; across: number; down: number } | null> {
      const here = await look(jpeg);
      missed = missed && here && [...new Set([...missed, ...here])];
      const key = !encoder;
      encoder ??= begin();
      const chunk = await new Promise<EncodedVideoChunk | null>(resolve => {
        made = resolve;
        const frame = new VideoFrame(canvas, { timestamp: Math.round(performance.now() * 1_000) });
        encoder!.encode(frame, { keyFrame: key });
        frame.close();
        // One picture in, one out, unless it left this one out.
        void encoder!.flush().then(() => resolve(null), () => resolve(null));
      });
      made = null;
      if (failed) throw failed;
      if (!chunk) return null;
      const bytes = new Uint8Array(chunk.byteLength);
      chunk.copyTo(bytes);
      let text = '';
      for (let from = 0; from < bytes.length; from += 32_768) text += String.fromCharCode(...bytes.subarray(from, from + 32_768));
      const changed = missed;
      missed = [];
      return { data: btoa(text), key: chunk.type === 'key', changed, across: width, down: height };
    },
    startOver() { this.close(); missed = null; },
    close() { try { encoder?.close(); } catch { /* it failed before */ } encoder = null; },
  };
}
