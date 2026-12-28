import { GutterMarker, gutter } from '@codemirror/view';
import { buttonVariants } from '@/components/system/button';
import type { LineAnchor } from '@/lib/github/review/types';
import type { PatchRow } from './patch';

export function lineLabel(anchor: LineAnchor) {
  return 'Comment on ' + (anchor.side === 'LEFT' ? 'old' : 'new') + ' line ' + anchor.line;
}

class CommentMarker extends GutterMarker {
  constructor(readonly anchor: LineAnchor, readonly select: (a: LineAnchor) => void) { super(); }
  toDOM() {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = buttonVariants({ variant: 'ghost', size: 'xs' });
    // Match the line box even when the editor wraps a long line.
    button.style.height = '1.55em';
    button.setAttribute('aria-label', lineLabel(this.anchor));
    button.textContent = '+ ' + this.anchor.line;
    button.onclick = () => this.select(this.anchor);
    return button;
  }
}

export function commentGutters(rows: PatchRow[], select: (a: LineAnchor) => void) {
  const build = (side: LineAnchor['side']) => {
    const lines = new Map<number, LineAnchor>();
    for (const { anchor } of rows) if (anchor?.side === side) lines.set(anchor.line, anchor);
    return gutter({
      lineMarker(view, line) {
        const anchor = lines.get(view.state.doc.lineAt(line.from).number);
        return anchor ? new CommentMarker(anchor, select) : null;
      },
    });
  };
  return { left: build('LEFT'), right: build('RIGHT') };
}
