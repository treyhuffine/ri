import { expect, it } from 'vitest';
import { SPOKEN, wordErrorRate } from './voice-models';

it('scores the Intel engine’s final-word substitution within the speech accuracy budget', () => {
  const transcript = SPOKEN.replace('waters.', 'wars.');
  expect(wordErrorRate(SPOKEN, transcript)).toBeGreaterThan(0);
  expect(wordErrorRate(SPOKEN, transcript)).toBeLessThanOrEqual(0.08);
});

it('rejects a recording cut off after its first live progress marker', () => {
  const first = SPOKEN.slice(0, SPOKEN.indexOf('of the globe'));
  expect(wordErrorRate(SPOKEN, first)).toBeGreaterThan(0.08);
});

it('rejects an inaccurate complete transcript', () => {
  expect(wordErrorRate(SPOKEN, SPOKEN.replace(/\b\w+\b/g, 'wrong'))).toBeGreaterThan(0.08);
});
