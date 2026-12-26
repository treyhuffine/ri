import type { Attachment } from '@/db/types';
import { displaySkillReferences } from '@/lib/agent-skills/parse-invocation';
import { parseEntitySegments } from '@/lib/entity-refs/parse-markers';
import { messagePreview } from '@/lib/utils/message-preview';

/** A message's text with its files by name and its references by kind, the way the message box showed them as chips. */
export function withReferenceNames(content: string, attachments: readonly Attachment[] = []): string {
  const names = new Map(attachments.map((attachment) => [attachment.fileName, attachment.originalName]));
  return parseEntitySegments(displaySkillReferences(content)).map((segment) => {
    if (segment.kind === 'text') return segment.text;
    const { marker } = segment;
    if (marker.kind === 'file') return names.get(marker.fileName) || 'a file';
    if (marker.kind === 'remote') return `@${marker.recordKind}`;
    return `@${marker.kind}`;
  }).join('');
}

/** A queued message as one line. */
export function queuedMessagePreview(content: string, attachments: readonly Attachment[] = []): string {
  return messagePreview(withReferenceNames(content, attachments), 240) ?? '';
}
