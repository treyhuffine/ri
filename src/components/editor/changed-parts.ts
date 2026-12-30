import type { Fragment, Node, Slice } from '@tiptap/pm/model';

/** `slice` takes the place of `from` up to `to` in the old document. */
export interface ChangedPart { from: number; to: number; slice: Slice }

/** Past this, two versions are too far apart to line up, and what's between their shared start and end is one change. */
const MAX_COMPARISONS = 250_000;

/**
 * What to replace in `old` to get `next`, in order: one part per change, with
 * every paragraph and list item between them left alone. A single range around
 * all of it would also replace what didn't change, taking the caret and undo
 * along.
 */
export function changedParts(old: Node, next: Node): ChangedPart[] {
  const parts: ChangedPart[] = [];
  compare(old.content, next.content, 0, 0);
  return parts;

  /** `at` and `into` are where the two lists of blocks start in their documents. */
  function compare(a: Fragment, b: Fragment, at: number, into: number) {
    let i = 0, j = 0;
    let from = at, start = into;
    for (const [nextA, nextB] of [...sameBlocks(a, b), [a.childCount, b.childCount]]) {
      const removed = blocks(a, i, nextA), added = blocks(b, j, nextB);
      // As many blocks as before: each one changed where it stood.
      if (removed.length === added.length) {
        removed.forEach((block, n) => {
          changed(block, added[n], from, start);
          from += block.nodeSize; start += added[n].nodeSize;
        });
      } else {
        const to = from + size(removed), end = start + size(added);
        parts.push({ from, to, slice: next.slice(start, end) });
        from = to; start = end;
      }
      if (nextA < a.childCount) { from += a.child(nextA).nodeSize; start += b.child(nextB).nodeSize; }
      i = nextA + 1; j = nextB + 1;
    }
  }

  function changed(a: Node, b: Node, at: number, into: number) {
    if (a.isBlock && !a.isTextblock && !a.isLeaf && a.sameMarkup(b)) { compare(a.content, b.content, at + 1, into + 1); return; }
    if (!a.sameMarkup(b) || a.isLeaf) { parts.push({ from: at, to: at + a.nodeSize, slice: next.slice(into, into + b.nodeSize) }); return; }
    // The same paragraph with other words: only the words that differ.
    const start = a.content.findDiffStart(b.content);
    const ends = a.content.findDiffEnd(b.content);
    if (start === null || !ends) return;
    // Repeated text can match from both sides. Keep the two ends past the start.
    const overlap = Math.max(0, start - Math.min(ends.a, ends.b));
    parts.push({ from: at + 1 + start, to: at + 1 + ends.a + overlap, slice: next.slice(into + 1 + start, into + 1 + ends.b + overlap) });
  }
}

const size = (nodes: Node[]) => nodes.reduce((total, node) => total + node.nodeSize, 0);
const blocks = (list: Fragment, from: number, to: number) => Array.from({ length: to - from }, (_, n) => list.child(from + n));

/** The blocks both lists have, as pairs of places in order (a longest common subsequence). */
function sameBlocks(a: Fragment, b: Fragment): [number, number][] {
  const pairs: [number, number][] = [];
  let start = 0;
  while (start < a.childCount && start < b.childCount && a.child(start).eq(b.child(start))) { pairs.push([start, start]); start += 1; }
  let endA = a.childCount, endB = b.childCount;
  const tail: [number, number][] = [];
  while (endA > start && endB > start && a.child(endA - 1).eq(b.child(endB - 1))) { endA -= 1; endB -= 1; tail.unshift([endA, endB]); }
  const n = endA - start, k = endB - start;
  if (n > 0 && k > 0 && n * k <= MAX_COMPARISONS) {
    const longest = Array.from({ length: n + 1 }, () => new Uint32Array(k + 1));
    for (let i = n - 1; i >= 0; i -= 1) {
      for (let j = k - 1; j >= 0; j -= 1) {
        longest[i][j] = a.child(start + i).eq(b.child(start + j)) ? longest[i + 1][j + 1] + 1 : Math.max(longest[i + 1][j], longest[i][j + 1]);
      }
    }
    for (let i = 0, j = 0; i < n && j < k;) {
      if (a.child(start + i).eq(b.child(start + j))) { pairs.push([start + i, start + j]); i += 1; j += 1; }
      else if (longest[i + 1][j] >= longest[i][j + 1]) i += 1;
      else j += 1;
    }
  }
  return [...pairs, ...tail];
}
