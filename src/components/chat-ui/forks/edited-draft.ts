import type { Attachment } from '@/db/types';
import { ENTITY_CHIP_NAME, type EntityChipAttrs } from '@/components/chat/editor/entity-chip-node';
import { FILE_CHIP_NAME, type FileChipAttrs } from '@/components/chat/editor/file-chip-node';
import { textToDocJSON } from '@/components/chat/editor/history-recall';
import { parseEntitySegments } from '@/lib/entity-refs/parse-markers';

/** Where a message's new words are kept, like any draft, so they outlive a look at another chat and the message is still open on the way back. */
export const editKey = (eventId: string) => `edit:${eventId}`;

export interface ReferenceTitle {
  title: string | null;
  status?: string;
}

/**
 * A sent message back in the message box as it was written, files and
 * references included, ready to change. `titles` names what it refers to, by
 * `<kind>:<id>`. A file the message no longer has keeps its marker as text.
 */
export function messageDraft(content: string, attachments: readonly Attachment[], titles: ReadonlyMap<string, ReferenceTitle>) {
  const files = new Map(attachments.map((file) => [file.fileName, file]));
  const inline: unknown[] = parseEntitySegments(content).flatMap((segment): unknown[] => {
    if (segment.kind === 'text') return textToDocJSON(segment.text).content[0]?.content ?? [];
    const { marker, raw } = segment;
    if (marker.kind === 'file') {
      const file = files.get(marker.fileName);
      return [file ? { type: FILE_CHIP_NAME, attrs: { ...file, pending: false, pendingId: '' } satisfies FileChipAttrs } : { type: 'text', text: raw }];
    }
    // A record in another Home has no chip in the box, and its marker sends the same.
    if (marker.kind === 'remote') return [{ type: 'text', text: raw }];
    const id = marker.kind === 'scratchpad' ? '' : marker.id;
    const named = titles.get(`${marker.kind}:${id}`);
    return [{ type: ENTITY_CHIP_NAME, attrs: { kind: marker.kind, id, title: named?.title ?? '', status: named?.status ?? '' } satisfies EntityChipAttrs }];
  });
  return { type: 'doc', content: [inline.length > 0 ? { type: 'paragraph', content: inline } : { type: 'paragraph' }] };
}
