import { expect, it } from 'vitest';
import { patchRows } from './patch';
import { rowFor } from './reading-place';

it('uses GitHub line numbers and sides across hunks, context, blank lines and no-newline markers', () => {
  const rows = patchRows('a.ts', [
    '@@ -8,2 +8,3 @@', ' context', '-before', '\\ No newline at end of file', '+after', '+', '@@ -50 +51 @@', '-old', '+new',
  ].join('\n'));
  expect(rows.map(r => r.anchor && [r.anchor.side, r.anchor.line])).toEqual([
    undefined, ['RIGHT', 8], ['LEFT', 9], undefined, ['RIGHT', 9], ['RIGHT', 10], undefined, ['LEFT', 50], ['RIGHT', 51],
  ]);
  expect(patchRows('b', '@@ -0,0 +1 @@\n+first')[1].anchor).toEqual({ path: 'b', side: 'RIGHT', line: 1 });
  expect(patchRows('c', '@@ -1 +0,0 @@\n-last')[1].anchor).toEqual({ path: 'c', side: 'LEFT', line: 1 });
});

it('finds the row for a line, or the nearest one when split showed code outside the patch', () => {
  const rows = patchRows('a.ts', '@@ -10,2 +10,2 @@\n-old ten\n+new ten\n same\n@@ -40 +40 @@\n-old forty\n+new forty');
  const at = (side: 'LEFT' | 'RIGHT', line: number) => rows[rowFor(rows, { side, line })]?.text;
  expect(at('RIGHT', 10)).toBe('+new ten');
  expect(at('LEFT', 10)).toBe('-old ten');
  expect(at('RIGHT', 14)).toBe(' same');
  expect(at('RIGHT', 35)).toBe('+new forty');
  expect(at('RIGHT', 900)).toBe('+new forty');
  // An unchanged line has a number on each side, and either finds it.
  const moved = patchRows('a.ts', '@@ -10,3 +20,3 @@\n same\n-old\n+new\n also same');
  expect(moved[rowFor(moved, { side: 'LEFT', line: 10 })].text).toBe(' same');
  expect(moved[rowFor(moved, { side: 'LEFT', line: 12 })].text).toBe(' also same');
  expect(moved[rowFor(moved, { side: 'RIGHT', line: 22 })].text).toBe(' also same');
  expect(rowFor(patchRows('b', '@@ -0,0 +1 @@\n+first'), { side: 'LEFT', line: 1 })).toBe(-1);
});
