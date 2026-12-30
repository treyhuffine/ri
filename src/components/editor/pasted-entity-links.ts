import { pastedLines } from '@/lib/entity-refs/pasted-links';
import type { EntityLinkAttrs } from './entity-link-node';

/**
 * Pasted text for a note or task with its links as chips, or null when it has
 * none. A line is a paragraph, as in any plain-text paste. A link that names
 * the Home that owns this text (`textHome`, a team's) drops the name: a bare
 * link means that Home already, and only a bare one counts as a reference there.
 */
export function pastedEntityLinks(text: string, textHome: string | null | undefined): Record<string, unknown>[] | null {
  const lines = pastedLines(text, (link) => ({
    type: 'entityLink',
    attrs: { ...link, homeId: link.homeId === textHome ? null : link.homeId } satisfies EntityLinkAttrs,
  }))?.filter((line) => line.length > 0);
  if (!lines) return null;
  const last = lines.at(-1)!;
  // Room to go on typing, as after a pick from the `@` menu.
  if (last.at(-1)?.type === 'entityLink') last.push({ type: 'text', text: ' ' });
  return lines.length === 1 ? last : lines.map((content) => ({ type: 'paragraph', content }));
}
