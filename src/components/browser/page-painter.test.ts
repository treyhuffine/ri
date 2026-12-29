import { describe, expect, it } from 'vitest';
import { changedTiles, changeIn, Settling, SETTLED_AFTER_MS, shadedTiles, SHARP_AFTER_MS, type Pixels } from './page-painter';

const blank = (width = 96, height = 64): Pixels => ({ width, height, data: new Uint8ClampedArray(width * height * 4).fill(255) });
const dot = (page: Pixels, x: number, y: number): Pixels => {
  const data = new Uint8ClampedArray(page.data);
  data[(y * page.width + x) * 4] = 0;
  return { ...page, data };
};

describe('which parts of the page changed', () => {
  it('finds the tiles, and says it can\'t compare a page of another size', () => {
    const page = blank();
    expect(changedTiles(page, blank())).toEqual([]);
    expect(changedTiles(page, dot(dot(page, 0, 0), 95, 63))).toEqual([0, 5]);
    expect(changedTiles(null, page)).toBeNull();
    expect(changedTiles(blank(64), page)).toBeNull();
  });

  it('doesn\'t take what Brave does to a picture it reads back for a change', () => {
    const page = blank();
    const flipped = { ...page, data: page.data.map((value, i) => (i % 4 !== 3 && i % 7 === 0 ? value ^ 1 : value)) };
    expect(changedTiles(page, flipped)).toEqual([]);
  });

  it('compares a page whose size isn\'t a whole number of tiles', () => {
    const page = blank(70, 40);
    expect(changedTiles(page, dot(page, 69, 39))).toEqual([5]);
  });

  const tile = { left: 32, top: 0, width: 32, height: 32 };
  /** A little darker, all of it or in one place. */
  const shade = (from: Pixels, by: number, within = { left: 0, top: 0, width: from.width, height: from.height }) => ({ ...from, data: from.data.map((value, i) => {
    const x = Math.floor(i / 4) % from.width, y = Math.floor(i / 4 / from.width);
    return i % 4 !== 3 && x >= within.left && x < within.left + within.width && y >= within.top && y < within.top + within.height ? value - by : value;
  }) });
  const caretOn = (page: Pixels) => Array.from({ length: 16 }, (_, y) => y + 8).reduce((at, y) => dot(at, 40, y), page);
  const wholeOf = (before: Pixels, after: Pixels) => {
    const columns = Math.ceil(after.width / 32);
    const changes = new Map(changedTiles(before, after)!.map(tile => [tile, changeIn(before, after, { left: tile % columns * 32, top: Math.floor(tile / columns) * 32, width: 32, height: 32 })]));
    return [...shadedTiles(changes, columns)];
  };

  it('copies a caret without the smudge around it', () => {
    const page = blank();
    const smudged = { ...page, data: page.data.map((value, i) => (i % 4 === 3 ? value : value - (Math.floor(i / 4) % 2 ? 8 : 0))) };
    expect(changeIn(shade(page, 4), caretOn(smudged), tile)).toEqual({ part: { left: 39, top: 7, width: 3, height: 18 }, shaded: 0 });
    expect(wholeOf(shade(page, 4), caretOn(smudged))).toEqual([]);
    // Never past the edge of its own tile.
    expect(changeIn(page, dot(page, 32, 31), tile).part).toEqual({ left: 32, top: 30, width: 2, height: 2 });
  });

  it('draws all of what took on another shade, in every tile it reaches', () => {
    const page = blank();
    expect(changeIn(page, shade(page, 8), tile).part).toEqual(tile);
    // A button that's pressed: its shade changes a little and something on it a lot.
    expect(wholeOf(page, caretOn(shade(page, 8)))).toEqual([0, 1, 2, 3, 4, 5]);
    expect(wholeOf(shade(page, 8), caretOn(page))).toEqual([0, 1, 2, 3, 4, 5]);
    // A small one across four tiles, and one that only just reaches into the next.
    expect(wholeOf(page, caretOn(shade(page, 8, { left: 20, top: 20, width: 24, height: 24 })))).toEqual([0, 1, 3, 4]);
    expect(wholeOf(page, dot(shade(page, 8, { left: 34, top: 29, width: 28, height: 28 }), 40, 30))).toEqual([1, 4]);
    // The last tile of a row isn't beside the first of the next.
    const change = (shaded: number) => ({ part: tile, shaded });
    expect([...shadedTiles(new Map([[2, change(4)], [3, change(0)], [5, change(0)]]), 3)]).toEqual([2, 5]);
  });
});

describe('when to look closer', () => {
  it('waits for the page to stop, however long it moves', () => {
    const page = new Settling();
    page.changed(null, 0);
    expect(page.at).toBe(SHARP_AFTER_MS);
    page.changed([1, 2, 3, 4, 5, 6, 7, 8], 100);
    expect(page.at).toBe(100 + SHARP_AFTER_MS);
    page.taken();
    expect(page.at).toBeNull();
    expect(page.changed([], 300)).toBe(false);
    expect(page.at).toBeNull();
  });

  it('doesn\'t chase a blinking caret, or let it hold up a page that has settled', () => {
    const page = new Settling();
    page.changed([4], 0);
    page.taken();
    expect(page.changed([4], 500)).toBe(false);
    expect(page.at).toBe(500 + SETTLED_AFTER_MS);
    page.taken();
    // Something real, then the caret again: the caret doesn't push it back.
    page.changed([1, 2], 1_000);
    page.changed([4], 1_100);
    expect(page.at).toBe(1_000 + SHARP_AFTER_MS);
    // After a click the same place may be showing something new.
    page.taken();
    page.acted();
    expect(page.changed([4], 2_000)).toBe(true);
  });
});
