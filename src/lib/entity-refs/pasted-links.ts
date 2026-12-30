/**
 * Task and note links in pasted text (`[[note:<id>]]`, what Copy link copies
 * and `@` writes), so a message box or a document shows them as the chips `@`
 * makes rather than as their marks.
 */
import { parseEntitySegments } from './parse-markers';

export interface PastedLink {
  kind: 'task' | 'note';
  id: string;
  /** The Home it names, or null for a record in the Home whose text this is. */
  homeId: string | null;
}

/** Content for a Tiptap paragraph. */
type Inline = Record<string, unknown>;

function linkIn(segment: ReturnType<typeof parseEntitySegments>[number]): PastedLink | null {
  if (segment.kind === 'text') return null;
  const { marker } = segment;
  if (marker.kind === 'task' || marker.kind === 'note') return { kind: marker.kind, id: marker.id, homeId: null };
  if (marker.kind === 'remote' && marker.recordKind !== 'area') return { kind: marker.recordKind, id: marker.id, homeId: marker.homeId };
  return null;
}

/**
 * Pasted text line by line with `chip` standing in for each link, or null
 * when there's nothing to stand in for and it should paste as it always does.
 * A link `chip` returns null for, and every other kind of mark, stays text.
 */
export function pastedLines(text: string, chip: (link: PastedLink) => Inline | null): Inline[][] | null {
  if (!text.includes('[[')) return null;
  let chips = 0;
  const lines = text.replace(/\r\n?/g, '\n').split('\n').map((line) => {
    const inline: Inline[] = [];
    for (const segment of parseEntitySegments(line)) {
      const link = linkIn(segment);
      const node = link && chip(link);
      if (node) chips += 1;
      const words = segment.kind === 'text' ? segment.text : segment.raw;
      if (node) inline.push(node);
      else if (words) inline.push({ type: 'text', text: words });
    }
    return inline;
  });
  return chips > 0 ? lines : null;
}
