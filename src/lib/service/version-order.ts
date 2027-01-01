function parts(version: string) {
  const [core, ...suffix] = version.split('+', 1)[0].split('-');
  const pre = suffix.join('-');
  return { numbers: core.split('.').map(Number), pre };
}

/** Negative when `a` is older. A prerelease comes before its release. */
export function compareVersions(a: string, b: string) {
  const left = parts(a); const right = parts(b);
  for (let i = 0; i < 3; i++) {
    const delta = (left.numbers[i] ?? 0) - (right.numbers[i] ?? 0);
    if (delta) return delta;
  }
  if (left.pre === right.pre) return 0;
  if (!left.pre) return 1;
  if (!right.pre) return -1;
  const aParts = left.pre.split('.'), bParts = right.pre.split('.');
  for (let i = 0; i < Math.max(aParts.length, bParts.length); i++) {
    const a = aParts[i], b = bParts[i];
    if (a === b) continue;
    if (a === undefined) return -1;
    if (b === undefined) return 1;
    const aNumber = /^\d+$/.test(a), bNumber = /^\d+$/.test(b);
    if (aNumber && bNumber) return Number(a) - Number(b);
    if (aNumber !== bNumber) return aNumber ? -1 : 1;
    return a < b ? -1 : 1;
  }
  return 0;
}
