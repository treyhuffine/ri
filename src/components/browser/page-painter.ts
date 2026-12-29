/**
 * Draws the page. Two kinds of picture arrive: ordinary ones while things
 * move, at CSS resolution, and a sharp one at the screen's own once they stop.
 *
 * An ordinary picture only replaces the parts that differ from the one before
 * it, so typing a letter doesn't blur the rest of the page. And something that
 * never stops, like a blinking caret, doesn't keep asking for sharp ones.
 *
 * From another device the ordinary ones come as video. The Home then says what
 * changed, because a video never shows the rest of the page quite the same.
 */

import { PICTURE_TILE as TILE, PIXEL_BITS, type BrowserViewArea, type BrowserViewFrame, type BrowserViewVideo } from '@/lib/browser/viewer-contract';
import { VideoPlayer } from './video-player';

/** A caret or a small spinner. Anything bigger is the page doing something. */
const SMALL = 6;
/** Long enough that typing doesn't stop for one between letters. */
export const SHARP_AFTER_MS = 350;
export const SETTLED_AFTER_MS = 1_500;

export type Pixels = Pick<ImageData, 'data' | 'width' | 'height'>;

/** Which tiles of the page differ. Null when they can't be compared, so all of it does. */
export function changedTiles(before: Pixels | null, after: Pixels): number[] | null {
  if (!before || before.width !== after.width || before.height !== after.height) return null;
  const { width, height } = after;
  const a = new Uint32Array(before.data.buffer, before.data.byteOffset, width * height);
  const b = new Uint32Array(after.data.buffer, after.data.byteOffset, width * height);
  const columns = Math.ceil(width / TILE);
  const changed: number[] = [];
  for (let top = 0, row = 0; top < height; top += TILE, row++) {
    const bottom = Math.min(top + TILE, height);
    for (let column = 0; column < columns; column++) {
      const left = column * TILE;
      const right = Math.min(left + TILE, width);
      tile: for (let y = top; y < bottom; y++) {
        for (let i = y * width + left, end = y * width + right; i < end; i++) {
          if ((a[i] ^ b[i]) & PIXEL_BITS) { changed.push(row * columns + column); break tile; }
        }
      }
    }
  }
  return changed;
}

interface Box { left: number; top: number; width: number; height: number }

/** How far apart a pixel's channels add up to before anyone would see it. */
const VISIBLE = 90;
/** JPEG works in blocks this big, and what it changes around a caret by itself is as often lighter as darker. A new shade goes one way, over much of a block. */
const BLOCK = 8;
const FAINT = 8;
const SHADED = 0.4 * BLOCK * BLOCK;
/** The smallest button has this many, however it lies across tiles. A letter seldom does and a caret doesn't. */
const SHADE = 2;

export interface Change {
  /** The part anyone would see change. All of the tile when that's nowhere in particular, like a hover. */
  part: Box;
  /** How many blocks took on another shade. */
  shaded: number;
}

/**
 * What changed in a tile. JPEG smudges the whole block around a caret, and
 * copying that over a sharp picture blurs the words beside it.
 */
export function changeIn(before: Pixels, after: Pixels, box: Box): Change {
  const { left, top, width, height } = box;
  const blocks = new Int32Array(Math.ceil(width / BLOCK) * Math.ceil(height / BLOCK));
  let x0 = Infinity, y0 = Infinity, x1 = -1, y1 = -1;
  for (let y = top; y < top + height; y++) {
    for (let x = left; x < left + width; x++) {
      const i = (y * after.width + x) * 4;
      const red = after.data[i] - before.data[i], green = after.data[i + 1] - before.data[i + 1], blue = after.data[i + 2] - before.data[i + 2];
      if (Math.abs(red) + Math.abs(green) + Math.abs(blue) <= VISIBLE) {
        const by = red + green + blue;
        if (Math.abs(by) > FAINT) blocks[Math.floor((y - top) / BLOCK) * Math.ceil(width / BLOCK) + Math.floor((x - left) / BLOCK)] += Math.sign(by);
        continue;
      }
      x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y);
    }
  }
  const shaded = blocks.filter(oneWay => Math.abs(oneWay) >= SHADED).length;
  if (x1 < 0) return { part: box, shaded };
  // One more pixel all round, for the soft edge of what changed.
  x0 = Math.max(left, x0 - 1); y0 = Math.max(top, y0 - 1); x1 = Math.min(left + width - 1, x1 + 1); y1 = Math.min(top + height - 1, y1 + 1);
  return { part: { left: x0, top: y0, width: x1 - x0 + 1, height: y1 - y0 + 1 }, shaded };
}

/**
 * Which of the changed tiles are drawn whole: those where something took on
 * another shade, like a button that's pressed, and those around them, which
 * its edges may only just reach. The rest only get the part that changed.
 */
export function shadedTiles(changes: ReadonlyMap<number, Change>, columns: number): Set<number> {
  const whole = new Set<number>();
  for (const tile of changes.keys()) {
    let shaded = 0;
    for (const row of [-columns, 0, columns]) for (const beside of [-1, 0, 1]) {
      const column = tile % columns + beside;
      if (column >= 0 && column < columns) shaded += changes.get(tile + row + beside)?.shaded ?? 0;
    }
    if (shaded >= SHADE) whole.add(tile);
  }
  return whole;
}

/** Decides when the page has stopped moving enough to look closer. */
export class Settling {
  /** Small areas that changed on their own before, so changing again means nothing. */
  private restless = new Set<number>();
  private due: number | null = null;
  private real = false;

  /** When to ask for a sharp picture, or null for never. */
  get at(): number | null { return this.due; }

  /** Returns whether this was the page doing something, rather than a caret blinking. */
  changed(tiles: number[] | null, now: number): boolean {
    if (tiles && !tiles.length) return false;
    const again = tiles !== null && tiles.length <= SMALL && tiles.every(tile => this.restless.has(tile));
    if (tiles && tiles.length <= SMALL) for (const tile of tiles) this.restless.add(tile);
    if (!again) { this.real = true; this.due = now + SHARP_AFTER_MS; }
    else if (!this.real) this.due = now + SETTLED_AFTER_MS;
    return !again;
  }

  /** The person did something, so what changes next is worth seeing. */
  acted(): void { this.restless.clear(); }

  taken(): void { this.due = null; this.real = false; }
}

async function decode(data: string): Promise<ImageBitmap> {
  const bytes = Uint8Array.from(atob(data), char => char.charCodeAt(0));
  return createImageBitmap(new Blob([bytes], { type: 'image/jpeg' }));
}

type Picture = BrowserViewFrame | BrowserViewVideo;

export class PagePainter {
  readonly settling = new Settling();
  private readonly plain = document.createElement('canvas');
  private readonly plainContext = this.plain.getContext('2d', { willReadFrequently: true })!;
  private readonly context: CanvasRenderingContext2D;
  private readonly player = new VideoPlayer();
  /** What the last JPEG looked like. Null after video, which isn't compared. */
  private before: ImageData | null = null;
  private shown: { tabId: string; width: number; height: number } | null = null;
  /** What changed in pictures that were overtaken before they were drawn. Null: all of it. */
  private missed: number[] | null = [];
  /** What was drawn since the last sharp picture, in the page's pixels. Null: all of it. */
  private soft: BrowserViewArea | null | undefined;
  /** The last picture that was drawn, and the last in which something other than a caret moved. */
  private last = 0;
  private moved = 0;
  /** A sharp picture was drawn, and the page hasn't been seen since it was taken. */
  private unsure = false;
  private turn: Promise<unknown> = Promise.resolve();
  private newest = 0;

  constructor(private readonly canvas: HTMLCanvasElement) { this.context = canvas.getContext('2d', { alpha: false })!; }

  /** Draw in order. A picture overtaken while it waited is skipped. Rejects when it can't be played here. */
  draw(picture: Picture): Promise<void> {
    this.newest = picture.id;
    // Every part of a video is needed for the next, so it's played even when it won't be drawn.
    const playing = 'changed' in picture ? this.player.play(picture) : null;
    playing?.catch(() => {});
    return this.next(async () => {
      const overtaken = picture.id !== this.newest;
      if (!playing) {
        if (overtaken) { this.missed = null; return; }
        const image = await decode(picture.data);
        try { this.paint(picture, image); } finally { image.close(); }
        this.missed = [];
        return;
      }
      const image = await playing;
      try {
        const { changed } = picture as BrowserViewVideo;
        this.missed = this.missed && changed && [...new Set([...this.missed, ...changed])];
        if (!overtaken) this.paint(picture, image, this.missed);
        if (!overtaken) this.missed = [];
      } finally { image.close(); }
    });
  }

  /** Once nothing is being drawn. */
  async drawn(): Promise<void> {
    for (let turn: unknown = null; turn !== this.turn;) { turn = this.turn; await turn; }
  }

  close(): void { this.player.close(); }

  private next(work: () => Promise<void>): Promise<void> {
    const run = this.turn.then(work, work);
    this.turn = run.catch(() => {});
    return run;
  }

  /** `changed`: which tiles, for a video. A JPEG is compared with the one before. */
  private paint(picture: Picture, image: ImageBitmap | VideoFrame, changed?: number[] | null): void {
    const { plain, plainContext, canvas, context, shown } = this;
    const same = shown?.tabId === picture.tabId && shown.width === picture.width && shown.height === picture.height;
    const { width, height } = 'across' in picture ? { width: picture.across, height: picture.down } : image as ImageBitmap;
    const resized = plain.width !== width || plain.height !== height;
    const columns = Math.ceil(width / TILE);
    const boxOf = (tile: number) => {
      const left = (tile % columns) * TILE, top = Math.floor(tile / columns) * TILE;
      return { left, top, width: Math.min(TILE, width - left), height: Math.min(TILE, height - top) };
    };
    if (resized) { plain.width = width; plain.height = height; this.before = null; }
    // Only a few tiles are looked at closely, so only those are read back from a video.
    const few = !!changed && !resized && same && changed.length <= (columns * Math.ceil(height / TILE)) / 2;
    const old = few ? new Map(changed.map(tile => { const box = boxOf(tile); return [tile, plainContext.getImageData(box.left, box.top, box.width, box.height)]; })) : null;
    plainContext.drawImage(image, 0, 0);
    let tiles: number[] | null;
    let changeOf: (tile: number) => Change;
    if (changed === undefined) {
      const after = plainContext.getImageData(0, 0, width, height);
      const before = this.before;
      tiles = same ? changedTiles(before, after) : null;
      changeOf = tile => changeIn(before!, after, boxOf(tile));
      this.before = after;
    } else {
      this.before = null;
      tiles = same && !resized ? changed : null;
      changeOf = tile => {
        const box = boxOf(tile);
        const { part, shaded } = changeIn(old!.get(tile)!, plainContext.getImageData(box.left, box.top, box.width, box.height), { ...box, left: 0, top: 0 });
        return { part: { ...part, left: part.left + box.left, top: part.top + box.top }, shaded };
      };
    }
    this.shown = { tabId: picture.tabId, width: picture.width, height: picture.height };
    this.last = picture.id;
    const { unsure } = this;
    this.unsure = false;
    if (tiles && !tiles.length) return;
    if (!same) { canvas.width = width; canvas.height = height; }
    if (!tiles || tiles.length > (columns * Math.ceil(height / TILE)) / 2) {
      context.drawImage(plain, 0, 0, canvas.width, canvas.height);
      this.soft = null;
    } else {
      const x = canvas.width / width, y = canvas.height / height;
      const across = picture.width / width, down = picture.height / height;
      const changes = new Map(tiles.map(tile => [tile, changeOf(tile)]));
      const whole = shadedTiles(changes, columns);
      for (const [tile, change] of changes) {
        const part = whole.has(tile) ? boxOf(tile) : change.part;
        context.drawImage(plain, part.left, part.top, part.width, part.height, part.left * x, part.top * y, part.width * x, part.height * y);
        // All of the tile, since a change too faint to be drawn now, like the gray behind words that got darker, still has to show.
        const { left, top, width, height } = boxOf(tile);
        this.soft = around(this.soft, { left: left * across, top: top * down, width: width * across, height: height * down });
      }
      // It moved while the sharp one was taken, which can show something that was only there for a moment. No later picture knows about that.
      if (unsure) this.soft = null;
    }
    if (this.settling.changed(tiles, performance.now())) this.moved = picture.id;
  }

  /** What a sharp picture is needed of: undefined for all of it. Counts as asked for, until `keep` says it didn't come. */
  takeSoft(): { area?: BrowserViewArea; keep: () => void } {
    const soft = this.soft;
    this.soft = undefined;
    return { area: soft ?? undefined, keep: () => { if (soft !== undefined) this.soft = around(this.soft, soft); } };
  }

  /** Swap in the sharp picture, or part of it, unless the page has moved on since it was taken. Resolves with whether it did. */
  async sharpen(picture: Omit<BrowserViewFrame, 'id'> & { after: number; area: BrowserViewArea | null }): Promise<boolean> {
    let done = false;
    await this.next(async () => {
      if (this.moved > picture.after || this.shown?.tabId !== picture.tabId || this.shown.width !== picture.width || this.shown.height !== picture.height) return;
      const image = await decode(picture.data);
      try {
        const { canvas, context } = this;
        const { area } = picture;
        if (!area) {
          if (canvas.width !== image.width || canvas.height !== image.height) { canvas.width = image.width; canvas.height = image.height; }
          context.drawImage(image, 0, 0);
        } else {
          const x = canvas.width / picture.width, y = canvas.height / picture.height;
          // The window went to another screen since. A part of one resolution in the other needs all of it again.
          if (Math.round(area.width * x) !== image.width || Math.round(area.height * y) !== image.height) {
            this.soft = null;
            this.settling.changed(null, performance.now());
            return;
          }
          context.drawImage(image, Math.round(area.left * x), Math.round(area.top * y));
        }
        done = true;
        this.unsure = this.last <= picture.after;
      } finally { image.close(); }
    });
    return done;
  }
}

/** The smallest box with both in it. Null is all of the page, undefined none of it. */
export function around(a: BrowserViewArea | null | undefined, b: BrowserViewArea | null): BrowserViewArea | null {
  if (a === null || b === null) return null;
  if (!a) return b;
  const left = Math.min(a.left, b.left), top = Math.min(a.top, b.top);
  return { left, top, width: Math.max(a.left + a.width, b.left + b.width) - left, height: Math.max(a.top + a.height, b.top + b.height) - top };
}
