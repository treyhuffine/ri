import { Chunk } from '@codemirror/merge';
import { Text } from '@codemirror/state';
import { expect, it } from 'vitest';
import { DIFF_CONFIG } from './diff-config';

it('marks only what changed in a long file edited in many places', () => {
  const before = Array.from({ length: 2000 }, (_, i) => `  const value${i} = compute(${i * 7}, options.item${i % 13});`);
  const after = before.flatMap((line, i) => i % 60 === 30 ? [`  // Why value${i} is special.`, line.replace('compute', 'measure')] : i % 60 === 45 ? [] : [line]);
  const [a, b] = [Text.of(before), Text.of(after)];
  const marked = (config?: typeof DIFF_CONFIG) => Chunk.build(a, b, config)
    .reduce((lines, chunk) => lines + (chunk.toA > chunk.fromA ? a.lineAt(chunk.toA - 1).number - a.lineAt(chunk.fromA).number + 1 : 0), 0);
  // 34 lines reworded and 33 removed. A few either side is a fair reading of the same edit.
  expect(marked({ ...DIFF_CONFIG, timeout: 5000 })).toBeLessThan(100);
  expect(marked({ scanLimit: 500 })).toBeGreaterThan(1000);
});
