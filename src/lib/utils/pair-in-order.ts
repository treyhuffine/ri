/**
 * Which items of two lists are the same one, as pairs of places in order: the
 * pairs that are most alike overall. `likeness` says how alike two items are,
 * from 0 (not the same item) to 1 (equal). With only 0 and 1 this is a longest
 * common subsequence.
 *
 * The shared start and end are paired first, so a change in one place compares
 * only what's around it. When more than `limit` pairs are left to compare,
 * only those ends are paired, and `complete` is false.
 */
export function pairInOrder(
  n: number, k: number, likeness: (i: number, j: number) => number, limit: number,
): { pairs: [number, number][]; complete: boolean } {
  const pairs: [number, number][] = [];
  const tail: [number, number][] = [];
  let start = 0;
  while (start < n && start < k && likeness(start, start) === 1) { pairs.push([start, start]); start += 1; }
  while (n > start && k > start && likeness(n - 1, k - 1) === 1) { n -= 1; k -= 1; tail.unshift([n, k]); }
  const rows = n - start, columns = k - start;
  const complete = rows * columns <= limit;
  if (rows > 0 && columns > 0 && complete) {
    const best = Array.from({ length: rows + 1 }, () => new Float64Array(columns + 1));
    const together = (i: number, j: number) => {
      const like = likeness(start + i, start + j);
      return like > 0 ? like + best[i + 1][j + 1] : 0;
    };
    for (let i = rows - 1; i >= 0; i -= 1) {
      for (let j = columns - 1; j >= 0; j -= 1) best[i][j] = Math.max(together(i, j), best[i + 1][j], best[i][j + 1]);
    }
    for (let i = 0, j = 0; i < rows && j < columns;) {
      if (best[i][j] > 0 && best[i][j] === together(i, j)) { pairs.push([start + i, start + j]); i += 1; j += 1; }
      else if (best[i + 1][j] >= best[i][j + 1]) i += 1;
      else j += 1;
    }
  }
  return { pairs: [...pairs, ...tail], complete };
}

/** The list marker and checkbox in front of a line. Every item of a list shares them, so they say nothing about which one it is. */
const MARKER = /^\s*(?:(?:[-*+]|\d+[.)])\s+)?(?:\[[ xX]\]\s+)?/;

/** Shorter than this, being somewhere inside another line says nothing. */
const MIN_INSIDE = 4;
const IN_A_WORD = /[\p{L}\p{N}]/u;

/** Whether `long` has all of `short` in it, as whole words. */
function includesWords(long: string, short: string): boolean {
  if (short.length < MIN_INSIDE) return false;
  for (let at = long.indexOf(short); at >= 0; at = long.indexOf(short, at + 1)) {
    if (!IN_A_WORD.test(long[at - 1] ?? '') && !IN_A_WORD.test(long[at + short.length] ?? '')) return true;
  }
  return false;
}

/**
 * How alike two lines or paragraphs are, from the words they start and end
 * with. More than half of the shorter one has to be the same for one to count
 * as the other one, changed. One with words added both before and after it
 * (a time and a duration around a list item) is still that one.
 */
export function textLikeness(one: string, other: string): number {
  if (one === other) return 1;
  const a = one.replace(MARKER, ''), b = other.replace(MARKER, '');
  const most = Math.min(a.length, b.length);
  if (most === 0) return 0;
  let start = 0, end = 0;
  while (start < most && a[start] === b[start]) start += 1;
  while (end < most - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end += 1;
  const same = (a.length < b.length ? includesWords(b, a) : includesWords(a, b)) ? most : start + end;
  // Never quite 1, which is for equal ones.
  return same * 2 > most ? Math.min(0.99, (same * 2) / (a.length + b.length)) : 0;
}
