/**
 * Draws the page. Two kinds of picture arrive: ordinary ones while things
 * move, at CSS resolution, and a sharp one at the screen's own once they stop.
 *
 * An ordinary picture only replaces the parts that differ from the one before
 * it, so typing a letter doesn't blur the rest of the page. And something that
 * never stops, like a blinking caret, doesn't keep asking for sharp ones.
 */

const TILE = 32;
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
          if (a[i] !== b[i]) { changed.push(row * columns + column); break tile; }
        }
      }
    }
  }
  return changed;
}

interface Box { left: number; top: number; width: number; height: number }

/** How far apart a pixel's channels add up to before anyone would see it. */
const VISIBLE = 90;

/**
 * The part of a tile anyone would see change. JPEG smudges the whole block
 * around a caret, and copying that over a sharp picture blurs the words beside
 * it. A change too faint to find this way, like a hover, is the whole tile.
 */
export function visibleChange(before: Pixels, after: Pixels, { left, top, width, height }: Box): Box {
  let x0 = Infinity, y0 = Infinity, x1 = -1, y1 = -1;
  for (let y = top; y < top + height; y++) {
    for (let x = left; x < left + width; x++) {
      const i = (y * after.width + x) * 4;
      const by = Math.abs(before.data[i] - after.data[i]) + Math.abs(before.data[i + 1] - after.data[i + 1]) + Math.abs(before.data[i + 2] - after.data[i + 2]);
      if (by <= VISIBLE) continue;
      x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y);
    }
  }
  if (x1 < 0) return { left, top, width, height };
  // One more pixel all round, for the soft edge of what changed.
  x0 = Math.max(left, x0 - 1); y0 = Math.max(top, y0 - 1); x1 = Math.min(left + width - 1, x1 + 1); y1 = Math.min(top + height - 1, y1 + 1);
  return { left: x0, top: y0, width: x1 - x0 + 1, height: y1 - y0 + 1 };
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

interface Picture { id: number; tabId: string; data: string; width: number; height: number }

export class PagePainter {
  readonly settling = new Settling();
  private readonly plain = document.createElement('canvas');
  private readonly plainContext = this.plain.getContext('2d', { willReadFrequently: true })!;
  private readonly context: CanvasRenderingContext2D;
  private before: ImageData | null = null;
  private shown: { tabId: string; width: number; height: number } | null = null;
  /** The last picture in which something other than a caret moved. */
  private moved = 0;
  private turn: Promise<unknown> = Promise.resolve();
  private newest = 0;

  constructor(private readonly canvas: HTMLCanvasElement) { this.context = canvas.getContext('2d', { alpha: false })!; }

  /** Draw in order. A picture overtaken while it waited is skipped. */
  draw(picture: Picture): Promise<void> {
    this.newest = picture.id;
    return this.next(async () => {
      if (picture.id !== this.newest) return;
      const image = await decode(picture.data);
      try { this.paint(picture, image); } finally { image.close(); }
    });
  }

  /** Once nothing is being drawn. */
  async drawn(): Promise<void> {
    for (let turn: unknown = null; turn !== this.turn;) { turn = this.turn; await turn; }
  }

  private next(work: () => Promise<void>): Promise<void> {
    const run = this.turn.then(work, work);
    this.turn = run.catch(() => {});
    return run;
  }

  private paint(picture: Picture, image: ImageBitmap): void {
    const { plain, plainContext, canvas, context, shown } = this;
    const same = shown?.tabId === picture.tabId && shown.width === picture.width && shown.height === picture.height;
    if (plain.width !== image.width || plain.height !== image.height) { plain.width = image.width; plain.height = image.height; this.before = null; }
    plainContext.drawImage(image, 0, 0);
    const after = plainContext.getImageData(0, 0, image.width, image.height);
    const before = this.before;
    const tiles = same ? changedTiles(before, after) : null;
    this.before = after;
    this.shown = { tabId: picture.tabId, width: picture.width, height: picture.height };
    if (tiles && !tiles.length) return;
    if (!same) { canvas.width = image.width; canvas.height = image.height; }
    const columns = Math.ceil(image.width / TILE);
    if (!tiles || tiles.length > (columns * Math.ceil(image.height / TILE)) / 2) context.drawImage(plain, 0, 0, canvas.width, canvas.height);
    else {
      const x = canvas.width / image.width, y = canvas.height / image.height;
      for (const tile of tiles) {
        const left = (tile % columns) * TILE, top = Math.floor(tile / columns) * TILE;
        const part = visibleChange(before!, after, { left, top, width: Math.min(TILE, image.width - left), height: Math.min(TILE, image.height - top) });
        context.drawImage(plain, part.left, part.top, part.width, part.height, part.left * x, part.top * y, part.width * x, part.height * y);
      }
    }
    if (this.settling.changed(tiles, performance.now())) this.moved = picture.id;
  }

  /** Swap in the sharp picture, unless the page has moved on since it was taken. */
  sharpen(picture: Omit<Picture, 'id'> & { after: number }): Promise<void> {
    return this.next(async () => {
      if (this.moved > picture.after || this.shown?.tabId !== picture.tabId || this.shown.width !== picture.width || this.shown.height !== picture.height) return;
      const image = await decode(picture.data);
      try {
        const { canvas, context } = this;
        if (canvas.width !== image.width || canvas.height !== image.height) { canvas.width = image.width; canvas.height = image.height; }
        context.drawImage(image, 0, 0);
      } finally { image.close(); }
    });
  }
}
