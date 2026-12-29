import type { Attachment } from '@/db/types';
import { displaySkillReferences } from '@/lib/agent-skills/parse-invocation';
import { decodeSource, parseSourceMarkers } from '@/lib/chat-sources/reference';
import { parseEntitySegments } from './parse-markers';

/** A connected app as its chip would say it: the item picked in it, else the app. */
function sourceName(encoded: string): string {
  try {
    const ref = decodeSource(encoded);
    if (ref.kind === 'app') return '@app';
    return `@${ref.resource?.title ?? ref.resource?.name ?? ref.toolkitId}`;
  } catch {
    return '@app';
  }
}

/** A message's text with its files by name and its references by kind, the way the message box showed them as chips. */
export function withReferenceNames(content: string, attachments: readonly Pick<Attachment, 'fileName' | 'originalName'>[] = []): string {
  const names = new Map(attachments.map((attachment) => [attachment.fileName, attachment.originalName]));
  const text = parseSourceMarkers(content).map((segment) => (segment.type === 'text' ? segment.text : sourceName(segment.encoded))).join('');
  return parseEntitySegments(displaySkillReferences(text)).map((segment) => {
    if (segment.kind === 'text') return segment.text;
    const { marker } = segment;
    if (marker.kind === 'file') return names.get(marker.fileName) || 'a file';
    if (marker.kind === 'remote') return `@${marker.recordKind}`;
    return `@${marker.kind}`;
  }).join('');
}
