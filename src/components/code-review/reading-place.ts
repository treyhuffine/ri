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

/** A line's row in an editor, or null when it isn't drawn: far from the view, or folded. */
function drawn(view: EditorView, line: number) {
  const { from } = view.state.doc.line(line);
  if (from < view.viewport.from || from > view.viewport.to) return null;
  const { node } = view.domAtPos(from);
  return (node instanceof HTMLElement ? node : node.parentElement)?.closest<HTMLElement>('.cm-line') ?? null;
}

/** The first of these rows, top to bottom, that reaches below a height on screen. */
function rowAt(rows: Iterable<HTMLElement>, y: number) {
  for (const row of rows) {
    const { top, bottom } = row.getBoundingClientRect();
    if (bottom > y) return { row, covers: top <= y };
  }
  return null;
}

/**
 * The diff line at a height on screen, in whichever view the file shows. In
 * split it's the new side's, unless that side is blank there, beside deleted
 * code, and the old side is what you're reading. On a bar of folded lines it's
 * the first line below the bar, and past the end it's the last one.
 */
function lineAt(section: HTMLElement, y: number): Spot | null {
  const split = editors(section);
  if (split) {
    const found = ([['RIGHT', split[1]], ['LEFT', split[0]]] as const).flatMap(([side, view]) => {
      if (!view?.state.doc.length) return [];
      const rows = [...view.contentDOM.querySelectorAll<HTMLElement>('.cm-line')];
      const at = rowAt(rows, y);
      const row = at?.row ?? rows.at(-1);
      return row ? [{ side, line: view.state.doc.lineAt(view.posAtDOM(row)).number, covers: !!at?.covers }] : [];
    });
    const spot = found.find(line => line.covers) ?? found[0];
    return spot ? { side: spot.side, line: spot.line } : null;
  }
  const rows = [...section.querySelectorAll<HTMLElement>('[data-line]')];
  const match = /^(LEFT|RIGHT)(\d+)$/.exec((rowAt(rows, y)?.row ?? rows.at(-1))?.dataset.line ?? '');
  return match && { side: match[1] as Spot['side'], line: Number(match[2]) };
}

/** Of the lines either side of the one wanted, the nearer, and the next one on a tie. */
const nearer = (before: number, after: number, wanted: number) => wanted - before < after - wanted;

/**
 * The unified row that stands for a line: its own, or the nearest on that
 * side when split showed it as unchanged code the patch leaves out.
 */
export function rowFor(rows: PatchRow[], spot: Spot) {
  let last = -1, before = 0;
  for (let i = 0; i < rows.length; i++) {
    // By its number on that side, which an unchanged line has on both.
    const line = spot.side === 'LEFT' ? rows[i].old : rows[i].next;
    if (line === undefined) continue;
    if (line >= spot.line) return last >= 0 && nearer(before, line, spot.line) ? last : i;
    [last, before] = [i, line];
  }
  return last;
}

/** Where a line's text is on screen now, or null while the file's view is still being built. */
function lineBox(section: HTMLElement, spot: Spot): { top: number; height: number } | null {
  const split = editors(section);
  if (split) {
    const view = split[spot.side === 'LEFT' ? 0 : 1];
    if (!view || spot.line > view.state.doc.lines) return null;
    const row = drawn(view, spot.line);
    if (row) return row.getBoundingClientRect();
    // Not drawn yet: where the editor expects it. Its block also holds the blank space that lines it up with the other side.
    const block = view.lineBlockAt(view.state.doc.line(spot.line).from);
    const text = (Array.isArray(block.type) && block.type.find(part => part.type === BlockType.Text)) || block;
    return { top: view.documentTop + text.top, height: text.height };
  }
  // The same choice as `rowFor`, among the rows drawn, which always include the one it picks.
  const side = spot.side === 'LEFT' ? 'old' : 'next';
  let row: HTMLElement | null = null;
  let last = 0;
  for (const candidate of section.querySelectorAll<HTMLElement>(`[data-${side}]`)) {
    const line = Number(candidate.dataset[side]);
    if (line >= spot.line) {
      if (!row || !nearer(last, line, spot.line)) row = candidate;
      break;
    }
    [row, last] = [candidate, line];
  }
  return row && row.getBoundingClientRect();
}

/**
 * About half a row. The line you're reading is the one this far below the
 * file's header, not one the header leaves only a sliver of.
 */
const READING_DEPTH = 10;

/** A place in a file: a line, how far down its text you are, and the height on screen that's at. */
export interface Place { spot: Spot; share: number; y: number }

/** The place you're reading in a file, under its own header. */
export function readingPlace(section: HTMLElement): Place | null {
  const header = section.querySelector('header')?.getBoundingClientRect();
  const y = (header?.bottom ?? section.getBoundingClientRect().top) + READING_DEPTH;
  const spot = lineAt(section, y);
  const box = spot && lineBox(section, spot);
  if (!box) return null;
  // A long line can wrap onto more rows in one view than the other, so keep
  // the part of it you're at rather than its start, which may be off screen.
  const at = Math.min(Math.max(y, box.top), box.top + box.height);
  return { spot, share: box.height ? (at - box.top) / box.height : 0, y: at };
}

/** The height on screen a place is at now, or null while the file's view is still being built. */
export function placeNow(section: HTMLElement, { spot, share }: Place): number | null {
  const box = lineBox(section, spot);
  return box && box.top + share * box.height;
}
