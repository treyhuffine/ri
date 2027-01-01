import { expect, it } from 'vitest';
import { isNightly, nightlyVersion } from './nightly-version.mjs';
import { compareVersions } from '../src/lib/service/version-order';

it('identifies a nightly between the current release and its successor', () => {
  const nightly = nightlyVersion('0.1.11', '2027-01-01', '9');
  expect(nightly).toBe('0.1.12-nightly.20270101.9');
  expect(isNightly(nightly)).toBe(true);
  expect(isNightly('0.1.12')).toBe(false);
  expect(compareVersions(nightly, '0.1.11')).toBeGreaterThan(0);
  expect(compareVersions(nightly, '0.1.12')).toBeLessThan(0);
  expect(compareVersions(nightlyVersion('0.1.11', '2027-01-01', '10'), nightly)).toBeGreaterThan(0);
  expect(compareVersions(nightlyVersion('0.1.11', '2027-01-02', '11'), nightly)).toBeGreaterThan(0);
});

it.each([['0.1.11-rc.1', '2027-01-01', '1'], ['0.1.11', 'today', '1'], ['0.1.11', '2027-01-01', '0']])('refuses an ambiguous nightly identity: %s %s %s', (version, date, run) => {
  expect(() => nightlyVersion(version, date, run)).toThrow();
});
