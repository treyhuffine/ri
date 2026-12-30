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
 * what this side wrote that it doesn't already have. Nothing typed is lost.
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

export function mergeScratchpad(base: string, local: string, remote: string): string {
  if (local === base || local === remote) return remote;
  if (remote === base) return local;
  const o = base.split('\n');
  const a = local.split('\n');
  const b = remote.split('\n');
  const inLocal = lineUp(o, a);
  const inRemote = lineUp(o, b);
  if (!inLocal || !inRemote) return appendNewLines(base, local, remote);

  const mine = changesTo(o, a, inLocal);
  const theirs = changesTo(o, b, inRemote);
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
      const lines = settle(written(o, from, to, both.mine), written(o, from, to, both.theirs));
      // Both removed text here, each with a blank line on another side of it. One of the two goes with it.
      if (!lines.length && out.length && !out[out.length - 1].trim() && !o[to]?.trim()) out.pop();
      out.push(...lines);
    }
    at = to;
  }
  out.push(...o.slice(at));
  return (remote.trim() ? out : out.slice(Math.max(0, out.findIndex(line => line.trim())))).join('\n');
}

/** Lines `from` up to `to` of the text both started from became `lines`. None between them means lines were added. */
interface Change { from: number; to: number; lines: string[] }

function changesTo(o: string[], x: string[], at: number[]): Change[] {
  const changes: Change[] = [];
  for (let i = 0, j = 0; i < o.length || j < x.length;) {
    if (i < o.length && at[i] === j) { i += 1; j += 1; continue; }
    const from = i;
    while (i < o.length && at[i] < 0) i += 1;
    const lines = x.slice(j, i < o.length ? at[i] : x.length);
    j += lines.length;
    // As many lines as before: each one was changed where it stood.
    if (lines.length === i - from) lines.forEach((line, n) => changes.push({ from: from + n, to: from + n + 1, lines: [line] }));
    else changes.push({ from, to: i, lines });
  }
  return changes;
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

/** Both sides changed the same lines. */
function settle(local: string[], remote: string[]): string[] {
  // Only new empty lines (Enter at the end of a line) come after the other side's.
  if (!local.some(line => line.trim())) return [...remote, ...local];
  if (!remote.some(line => line.trim())) return [...local, ...remote];
  const theirs = new Set(remote.map(line => line.trim()).filter(Boolean));
  const mine = local.filter(line => !line.trim() || !theirs.has(line.trim()));
  while (mine.length > 0 && !mine[0].trim()) mine.shift();
  if (!mine.some(line => line.trim())) return remote;
  // Lines written back to back would read as one paragraph. A list item
  // after a list item stays in the same list.
  const last = remote[remote.length - 1];
  const gap = last?.trim() && !(LIST_ITEM.test(last) && LIST_ITEM.test(mine[0])) ? [''] : [];
  return [...remote, ...gap, ...mine];
}

/**
 * For each line of `o`, the index of the line it lines up with in `x`, or
 * -1 (a longest common subsequence). The shared start and end are lined up
 * first, so an edit in one place compares only the lines around it. Null
 * when what's left is too large to compare.
 */
function lineUp(o: string[], x: string[]): number[] | null {
  const at = new Array<number>(o.length).fill(-1);
  let start = 0;
  while (start < o.length && start < x.length && o[start] === x[start]) { at[start] = start; start += 1; }
  let endO = o.length, endX = x.length;
  while (endO > start && endX > start && o[endO - 1] === x[endX - 1]) { endO -= 1; endX -= 1; at[endO] = endX; }
  const n = endO - start, k = endX - start;
  if (n === 0 || k === 0) return at;
  if (n * k > MAX_COMPARISONS) return null;
  const longest = Array.from({ length: n + 1 }, () => new Uint32Array(k + 1));
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = k - 1; j >= 0; j -= 1) {
      longest[i][j] = o[start + i] === x[start + j] ? longest[i + 1][j + 1] + 1 : Math.max(longest[i + 1][j], longest[i][j + 1]);
    }
  }
  for (let i = 0, j = 0; i < n && j < k;) {
    if (o[start + i] === x[start + j]) { at[start + i] = start + j; i += 1; j += 1; }
    else if (longest[i + 1][j] >= longest[i][j + 1]) i += 1;
    else j += 1;
  }
  return at;
}

/** How many lines only one of two texts has. */
export function linesApart(one: string, other: string): number {
  if (one === other) return 0;
  const count = new Map<string, number>();
  for (const line of one.split('\n')) count.set(line, (count.get(line) ?? 0) + 1);
  for (const line of other.split('\n')) count.set(line, (count.get(line) ?? 0) - 1);
  let apart = 0;
  for (const left of count.values()) apart += Math.abs(left);
  return apart;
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
