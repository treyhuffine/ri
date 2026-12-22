import { BlockType, EditorView } from '@codemirror/view';
import type { LineAnchor } from '@/lib/github/review/types';
import type { PatchRow } from './patch';

/** A diff line by side and number, the one name split and unified share for it. */
export type Spot = Pick<LineAnchor, 'side' | 'line'>;

/** The two editors of a split view, old side first, once it's built. */
function editors(section: HTMLElement) {
  const found = section.querySelectorAll<HTMLElement>('.cm-mergeView .cm-editor');
  return found.length === 2 ? [EditorView.findFromDOM(found[0]), EditorView.findFromDOM(found[1])] : null;
}

/** The height a line's own text starts at. Its block also holds the blank space that lines it up with the other side. */
function textTop(view: EditorView, line: number) {
  const block = view.lineBlockAt(view.state.doc.line(line).from);
  const text = Array.isArray(block.type) ? block.type.find(part => part.type === BlockType.Text) : null;
  return (text ?? block).top;
}

/**
 * The diff line at a height on screen, in whichever view the file shows. In
 * split it's the new side's, unless that side is blank there, beside deleted
 * code, and the old side is what you're reading. On a bar of folded lines it's
 * the first line below the bar, not one hidden inside it.
 */
export function lineAt(section: HTMLElement, y: number): Spot | null {
  const split = editors(section);
  if (split) {
    let nearest: Spot | null = null;
    for (const [side, view] of [['RIGHT', split[1]], ['LEFT', split[0]]] as const) {
      if (!view?.state.doc.length) continue;
      const height = y - view.documentTop;
      const block = view.elementAtHeight(height);
      const hidden = block.type === BlockType.WidgetRange;
      const spot = { side, line: view.state.doc.lineAt(hidden ? Math.min(block.to + 1, view.state.doc.length) : block.from).number };
      if (block.type === BlockType.Text && height >= block.top && height < block.bottom) return spot;
      nearest ??= spot;
    }
    return nearest;
  }
  for (const row of section.querySelectorAll<HTMLElement>('[data-line]')) {
    const match = /^(LEFT|RIGHT)(\d+)$/.exec(row.dataset.line ?? '');
    if (match && row.getBoundingClientRect().bottom > y) return { side: match[1] as Spot['side'], line: Number(match[2]) };
  }
  return null;
}

/** Of the lines either side of the one wanted, the nearer, and the next one on a tie. */
const nearer = (before: number, after: number, wanted: number) => wanted - before < after - wanted;

/**
 * The unified row that stands for a line: its own, or the nearest on that
 * side when split showed it as unchanged code the patch leaves out.
 */
export function rowFor(rows: PatchRow[], spot: Spot) {
  let last = -1;
  for (let i = 0; i < rows.length; i++) {
    const anchor = rows[i].anchor;
    if (anchor?.side !== spot.side) continue;
    if (anchor.line >= spot.line) return last >= 0 && nearer(rows[last].anchor!.line, anchor.line, spot.line) ? last : i;
    last = i;
  }
  return last;
}

/** Where a line is on screen now, or null while the file's view is still being built. */
export function lineTop(section: HTMLElement, spot: Spot): number | null {
  const split = editors(section);
  if (split) {
    const view = split[spot.side === 'LEFT' ? 0 : 1];
    return view && spot.line <= view.state.doc.lines ? view.documentTop + textTop(view, spot.line) : null;
  }
  // The same choice as `rowFor`, among the rows drawn, which always include the one it picks.
  let row: HTMLElement | null = null;
  let last = 0;
  for (const candidate of section.querySelectorAll<HTMLElement>(`[data-line^="${spot.side}"]`)) {
    const line = Number(candidate.dataset.line!.slice(spot.side.length));
    if (line >= spot.line) {
      if (!row || !nearer(last, line, spot.line)) row = candidate;
      break;
    }
    [row, last] = [candidate, line];
  }
  return row ? row.getBoundingClientRect().top : null;
}
