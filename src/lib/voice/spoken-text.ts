import type { Change } from './spoken-draft';

/** What became of the places in a plain text box when its text changed from one to the other. */
export function textChange(before: string, after: string): Change {
  const most = Math.min(before.length, after.length);
  let start = 0;
  while (start < most && before[start] === after[start]) start++;
  let same = 0;
  while (same < most - start && before[before.length - 1 - same] === after[after.length - 1 - same]) same++;
  const end = before.length - same;
  const now = after.length - same;
  return {
    // Text typed at a place can end up on either side of it. The edges of something replaced stay its edges.
    to: (at, side) => at < start || (at === start && (end > start || side < 0)) ? at : at >= end ? at + now - end : side < 0 ? start : now,
    gone: (at) => at > start && at < end,
  };
}
