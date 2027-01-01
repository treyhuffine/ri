/** Where a nightly looks for the next normal release. No other build made by alpha.yml looks anywhere. */
export const NIGHTLY_FEED = 'https://releases.ri.app/';
export const isNightly = version => /^\d+\.\d+\.\d+-nightly\.\d{8}\.[1-9]\d*$/.test(version);

/** A nightly sorts after the current patch release and before the next one. */
export function nightlyVersion(version, date, number) {
  const core = /^(\d+)\.(\d+)\.(\d+)$/.exec(version);
  if (!core || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isSafeInteger(Number(number)) || Number(number) <= 0) throw new Error('A nightly needs a release version, UTC date, and positive run number');
  return `${core[1]}.${core[2]}.${Number(core[3]) + 1}-nightly.${date.replaceAll('-', '')}.${number}`;
}
