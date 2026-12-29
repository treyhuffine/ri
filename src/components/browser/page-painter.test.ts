import { describe, expect, it } from 'vitest';
import { changedTiles, Settling, SETTLED_AFTER_MS, SHARP_AFTER_MS, visibleChange, type Pixels } from './page-painter';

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

  it('copies a caret without the smudge around it, and the whole tile for a change of shade', () => {
    const page = blank();
    const tile = { left: 32, top: 0, width: 32, height: 32 };
    const shade = (from: Pixels, by: number) => ({ ...from, data: from.data.map((value, i) => i % 4 === 3 ? value : value - by) });
    const smudged = { ...page, data: page.data.map((value, i) => (i % 4 === 3 ? value : value - (Math.floor(i / 4) % 2 ? 8 : 0))) };
    const gray = shade(page, 4), darker = shade(page, 8);
    const caretOn = (page: Pixels) => Array.from({ length: 16 }, (_, y) => y + 8).reduce((at, y) => dot(at, 40, y), page);
    const caret = caretOn(smudged);
    expect(visibleChange(gray, caret, tile)).toEqual({ left: 39, top: 7, width: 3, height: 18 });
    // Never past the edge of its own tile.
    expect(visibleChange(page, dot(page, 32, 31), tile)).toEqual({ left: 32, top: 30, width: 2, height: 2 });
    expect(visibleChange(page, darker, tile)).toEqual(tile);
    // A button that's pressed: its shade changes a little and something on it a lot.
    expect(visibleChange(page, caretOn(darker), tile)).toEqual(tile);
    expect(visibleChange(darker, caretOn(page), tile)).toEqual(tile);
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
