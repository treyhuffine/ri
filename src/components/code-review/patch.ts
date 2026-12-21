import type { LineAnchor } from '@/lib/github/review/types';

export type PatchRow = { text: string; old?: number; next?: number; anchor?: LineAnchor };

/** GitHub anchors removed lines on the old side and context on the new side.
 * Hunk headers restart both counters. No-newline markers advance neither. */
export function patchRows(path: string, patch: string): PatchRow[] {
  const rows: PatchRow[] = [];
  let left = 0, right = 0;
  for (const text of patch.split('\n')) {
    const header = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(text);
    if (header) {
      left = Number(header[1]);
      right = Number(header[2]);
      rows.push({ text });
    } else if (text && (left || right)) {
      if (text.startsWith('-')) rows.push({ text, old: left, anchor: { path, line: left++, side: 'LEFT' } });
      else if (text.startsWith('+') || text.startsWith(' ')) {
        rows.push({ text, old: text[0] === ' ' ? left++ : undefined, next: right, anchor: { path, line: right++, side: 'RIGHT' } });
      } else rows.push({ text });
    }
  }
  return rows;
}
