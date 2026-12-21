import { expect, it } from 'vitest';
import { patchRows } from './patch';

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
