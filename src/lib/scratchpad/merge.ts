import { pairInOrder, textLikeness } from '@/lib/utils/pair-in-order';

/**
 * The scratchpad is one document a person edits from any device
 * (docs/scratchpad.md, "Every device"), and a note or task body can be open
 * in several windows (docs/multi-window.md). Both merge here. Each save says which text it started
 * from (`base`). When the stored text has moved on since, another device
 * wrote in between, and the two are merged here instead of the later save
 * replacing the earlier one.
 *
 * A three-way merge by line: each side's changes to `base` are worked out on
 * their own, and all of them are made to it. So an edit on one device and an
 * edit elsewhere on the other both land where they were made, on the very next
 * line too, and a line one side changed or removed never comes back. Where
 * both changed the same lines, the stored text's version comes first, then
 * what this side wrote, without the lines both start with. Nothing typed is lost.
 * Blank lines are kept, since the editor writes an empty paragraph as one.
 */

/** A scratchpad holds working memory, not documents. Far above real use. */
export const SCRATCHPAD_MAX_LENGTH = 200_000;

/**
 * The longest stored text a save may start from (its `base`), and the
 * longest copy a message may share. New saves never store more than
 * SCRATCHPAD_MAX_LENGTH, but pads from before (each chat tab's, joined into
 * one at the update, and the personal pad's older merges) were never held to
 * it, and a base refused for its length would leave such a pad impossible to
 * cut down. So this is only a sanity bound far above any real pad. What a
 * person writes (`body`) stays within the limit.
 */
export const SCRATCHPAD_BASE_MAX_LENGTH = 10_000_000;

/**
 * A save refused because merging it with what another tab, device or member
 * wrote meanwhile would pass SCRATCHPAD_MAX_LENGTH. Nothing is stored, so the
 * stored pad never passes the limit, and the saving editor keeps its typing
 * and says why. Shortening it and saving again goes through.
 */
/**
 * A message's `@scratchpad` copy came from the pad as this window last loaded
 * it, and the stored pad has changed since (on another screen, by another
 * member). The window can't know which version the person means, so nothing
 * is sent: they check the pad and send again (docs/scratchpad.md).
 */
export class ScratchpadChangedError extends Error {
  constructor() {
    super('The scratchpad changed somewhere else since this window loaded it. Check it, then send again.');
    this.name = 'ScratchpadChangedError';
  }
}

export class ScratchpadTooLongError extends Error {
  constructor() {
    super('With what was written elsewhere meanwhile, the scratchpad would pass 200,000 characters. Shorten it and it saves.');
    this.name = 'ScratchpadTooLongError';
  }
}

/** Past this, two versions are too far apart to line up line by line, and
 *  this side's new lines are added after the stored text instead. */
const MAX_COMPARISONS = 1_000_000;
/** The same for telling which changed line is which, inside a stretch with no line in common. */
const MAX_LIKENESSES = 40_000;

/** An empty text has no lines. Counted as one empty line, it would line up with a blank line of the other text. */
const linesIn = (text: string) => (text ? text.split('\n') : []);

export function mergeScratchpad(base: string, local: string, remote: string): string {
  if (local === base || local === remote) return remote;
  if (remote === base) return local;
  // Both wrote in an empty text: each one's writing stays whole.
  const o = base.trim() ? linesIn(base) : [];
  const mine = changesTo(o, linesIn(local));
  const theirs = changesTo(o, linesIn(remote));
  if (!mine || !theirs) return appendNewLines(base, local, remote);

  const out: string[] = [];
  let at = 0;
  while (mine.length || theirs.length) {
    const first = !mine.length || (theirs.length && comesFirst(theirs[0], mine[0])) ? theirs[0] : mine[0];
    let { from, to } = first;
    // Everything from either side that touches the same lines is settled together.
    const both: Record<'mine' | 'theirs', Change[]> = { mine: [], theirs: [] };
    for (let found = true; found;) {
      found = false;
      for (const [side, left] of [['theirs', theirs], ['mine', mine]] as const) {
        while (left.length && (left[0] === first || meets(left[0], from, to))) {
          const next = left.shift()!;
          both[side].push(next);
          from = Math.min(from, next.from);
          to = Math.max(to, next.to);
          found = true;
        }
      }
    }
    out.push(...o.slice(at, from));
    if (!both.mine.length || !both.theirs.length) out.push(...[...both.mine, ...both.theirs].flatMap(change => change.lines));
    else {
      const lines = settle(written(o, from, to, both.mine), written(o, from, to, both.theirs), from < to);
      // Both removed text here, each with a blank line on another side of it. One of the two goes with it.
      if (!lines.length && out.length && !out[out.length - 1].trim() && !o[to]?.trim()) out.pop();
      out.push(...lines);
    }
    at = to;
  }
  out.push(...o.slice(at));
  // Where one of them was cleared, what's left starts at its first line.
  return (remote.trim() && local.trim() ? out : out.slice(Math.max(0, out.findIndex(line => line.trim())))).join('\n');
}

/** Lines `from` up to `to` of the text both started from became `lines`. None between them means lines were added. */
interface Change { from: number; to: number; lines: string[] }

/** Null when the two are too far apart to line up. */
function changesTo(o: string[], x: string[]): Change[] | null {
  const { pairs, complete } = pairInOrder(o.length, x.length, (i, j) => Number(o[i] === x[j]), MAX_COMPARISONS);
  if (!complete) return null;
  const changes: Change[] = [];
  let i = 0, j = 0;
  for (const [nextO, nextX] of [...pairs, [o.length, x.length]]) {
    between(i, nextO, j, nextX);
    i = nextO + 1; j = nextX + 1;
  }
  return changes;

  /** Where the two have no line in common: which of these lines became which. */
  function between(from: number, to: number, start: number, end: number) {
    const changed = pairInOrder(to - from, end - start, (i, j) => textLikeness(o[from + i], x[start + j]), MAX_LIKENESSES).pairs;
    let i = from, j = start;
    for (const [n, k] of [...changed, [to - from, end - start]]) {
      // As many lines as before: each one was changed where it stood.
      if (from + n - i === start + k - j) for (; i < from + n; i += 1, j += 1) changes.push({ from: i, to: i + 1, lines: [x[j]] });
      else changes.push({ from: i, to: from + n, lines: x.slice(j, start + k) });
      if (from + n < to) changes.push({ from: from + n, to: from + n + 1, lines: [x[start + k]] });
      i = from + n + 1; j = start + k + 1;
    }
  }
}

/** Lines added in front of a line come before what became of that line. */
const comesFirst = (x: Change, y: Change) => x.from < y.from || (x.from === y.from && x.to < y.to);

/** Whether a change is to these same lines, or adds lines among them. Beside them is not. */
const meets = (change: Change, from: number, to: number) =>
  (change.from < to && change.to > from) || (from === to && change.from === from && change.to === to);

/**
 * What one side made of these lines. A line it left alone is one the other
 * side changed or removed, so it's left out, with one blank line beside it.
 */
function written(o: string[], from: number, to: number, changes: Change[]): string[] {
  const lines: { text: string; stale?: boolean }[] = [];
  let at = from;
  for (const change of [...changes, { from: to, to, lines: [] }]) {
    lines.push(...o.slice(at, change.from).map(text => ({ text, stale: !!text.trim() })), ...change.lines.map(text => ({ text })));
    at = change.to;
  }
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    if (!lines[i].stale) continue;
    if (lines[i + 1] && !lines[i + 1].text.trim()) lines.splice(i, 2);
    else if (i === lines.length - 1 && i > 0 && !lines[i - 1].text.trim()) { lines.splice(i - 1, 2); i -= 1; }
    else lines.splice(i, 1);
  }
  return lines.map(line => line.text);
}

const LIST_ITEM = /^\s*([-*+]|\d+[.)])\s/;

/**
 * Both sides changed the same lines (`rewrote`), or added some at the same
 * place. What both wrote is there once: a rewrite the other side's includes
 * whole, or the lines both start with. The same line further down may belong
 * under another heading, so it stays.
 */
function settle(local: string[], remote: string[], rewrote: boolean): string[] {
  // Only new empty lines (Enter at the end of a line) come after the other side's.
  if (!local.some(line => line.trim())) return [...remote, ...local];
  if (!remote.some(line => line.trim())) return [...local, ...remote];
  const [here, there] = [local, remote].map(lines => lines.map(line => line.trim()).filter(Boolean));
  if (rewrote && there.some((_, at) => here.every((line, n) => there[at + n] === line))) return remote;
  let shared = 0;
  while (shared < here.length && here[shared] === there[shared]) shared += 1;
  if (shared === here.length) return remote;
  const mine = local.slice(local.flatMap((line, at) => (line.trim() ? [at] : []))[shared]);
  // Lines written back to back would read as one paragraph. A list item
  // after a list item stays in the same list.
  const last = remote[remote.length - 1];
  const gap = last?.trim() && !(LIST_ITEM.test(last) && LIST_ITEM.test(mine[0])) ? [''] : [];
  return [...remote, ...gap, ...mine];
}

/**
 * How many lines `sent` changed in `base`, when every one of those changes is
 * also in `stored`, at the same place. Null when any of them isn't, so a line
 * someone else wrote elsewhere never passes for this one.
 */
export function changesStillIn(base: string, sent: string, stored: string): number | null {
  const o = linesIn(base);
  const ours = changesTo(o, linesIn(sent)), now = changesTo(o, linesIn(stored));
  if (!ours || !now) return null;
  let count = 0;
  for (const { from, to, lines } of ours) {
    const same = now.find(change => change.from === from && change.to === to);
    // Someone may have added more after what was added here. Before it, that could be the same line under a heading of theirs.
    if (!same || (lines.length === 0 ? same.lines.length > 0 : lines.some((line, n) => same.lines[n] !== line))) return null;
    count += to - from + lines.length;
  }
  return count;
}

/** The fallback for versions too far apart: the stored text, then each line this side added. */
function appendNewLines(base: string, local: string, remote: string): string {
  const lines = (text: string) => text.split('\n').map(line => line.trim()).filter(Boolean);
  const known = new Set([...lines(base), ...lines(remote)]);
  const added = lines(local).filter(line => !known.has(line));
  if (added.length === 0) return remote;
  const head = remote.trimEnd();
  return `${head}${head ? '\n\n' : ''}${added.join('\n\n')}`;
}
