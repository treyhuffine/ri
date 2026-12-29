import type { Attachment } from '@/db/types';
import { withReferenceNames } from '@/lib/entity-refs/reference-names';
import { messagePreview } from '@/lib/utils/message-preview';

/** A queued message as one line. */
export function queuedMessagePreview(content: string, attachments: readonly Attachment[] = []): string {
  return messagePreview(withReferenceNames(content, attachments), 240) ?? '';
}
