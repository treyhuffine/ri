import type { Fragment, Node, Slice } from '@tiptap/pm/model';
import { pairInOrder, textLikeness } from '@/lib/utils/pair-in-order';

/** `slice` takes the place of `from` up to `to` in the old document. */
export interface ChangedPart { from: number; to: number; slice: Slice }

/** Past this, two versions are too far apart to line up, and what's between their shared start and end is one change. */
const MAX_COMPARISONS = 250_000;
/** The same for telling which changed block is which. */
const MAX_LIKENESSES = 40_000;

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
    const olds = placed(a, at), news = placed(b, into);
    const same = pairInOrder(olds.length, news.length, (i, j) => Number(olds[i].node.eq(news[j].node)), MAX_COMPARISONS).pairs;
    let i = 0, j = 0;
    let from = at, start = into;
    for (const [nextA, nextB] of [...same, [olds.length, news.length]]) {
      between(olds.slice(i, nextA), news.slice(j, nextB), from, start);
      if (nextA < olds.length) { from = olds[nextA].end; start = news[nextB].end; }
      i = nextA + 1; j = nextB + 1;
    }
  }

  /** Where the two have no block in common: which of these blocks became which. */
  function between(olds: Placed[], news: Placed[], at: number, into: number) {
    const texts = [olds, news].map(list => list.map(({ node }) => node.textContent));
    const alike = (i: number, j: number) => (olds[i].node.sameMarkup(news[j].node) ? textLikeness(texts[0][i], texts[1][j]) : 0);
    let i = 0, j = 0;
    let from = at, start = into;
    for (const [nextA, nextB] of [...pairInOrder(olds.length, news.length, alike, MAX_LIKENESSES).pairs, [olds.length, news.length]]) {
      // As many blocks as before: each one changed where it stood.
      if (nextA - i === nextB - j) for (; i < nextA; i += 1, j += 1) changed(olds[i], news[j]);
      else {
        const to = nextA > i ? olds[nextA - 1].end : from, end = nextB > j ? news[nextB - 1].end : start;
        inside(old.slice(from, to).content, next.slice(start, end).content, from, start);
      }
      if (nextA < olds.length) { changed(olds[nextA], news[nextB]); from = olds[nextA].end; start = news[nextB].end; }
      i = nextA + 1; j = nextB + 1;
    }
  }

  function changed({ node: a, from: at }: Placed, { node: b, from: into }: Placed) {
    if (a.isBlock && !a.isTextblock && !a.isLeaf && a.sameMarkup(b)) { compare(a.content, b.content, at + 1, into + 1); return; }
    if (!a.sameMarkup(b) || a.isLeaf) { parts.push({ from: at, to: at + a.nodeSize, slice: next.slice(into, into + b.nodeSize) }); return; }
    inside(a.content, b.content, at + 1, into + 1);
  }

  /** Only the words that differ, from where the two stop being the same up to where they are again. */
  function inside(a: Fragment, b: Fragment, at: number, into: number) {
    const start = a.findDiffStart(b);
    const ends = a.findDiffEnd(b);
    if (start === null || !ends) return;
    // Repeated text can match from both sides. Keep the two ends past the start.
    const overlap = Math.max(0, start - Math.min(ends.a, ends.b));
    parts.push({ from: at + start, to: at + ends.a + overlap, slice: next.slice(into + start, into + ends.b + overlap) });
  }
}

/** A block, and where it starts and ends in its document. */
interface Placed { node: Node; from: number; end: number }

function placed(list: Fragment, at: number): Placed[] {
  const blocks: Placed[] = [];
  list.forEach((node, offset) => blocks.push({ node, from: at + offset, end: at + offset + node.nodeSize }));
  return blocks;
}
