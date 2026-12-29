/**
 * What a chat is called on screen (docs/background-ai.md, "Until the title
 * arrives"). A chat has no title until Ri suggests one, a few seconds after
 * its first message goes out. Until then that message stands in: one line of
 * it, cut short. Nothing stores it. It's derived from the message wherever a
 * chat is read (`standInTitle` on the row), so the title replaces it by
 * arriving, and no rename, search or agent ever takes it for the chat's name.
 */
import type { Attachment } from '@/db/types';
import { withReferenceNames } from '@/lib/entity-refs/reference-names';
import { messagePreview } from '@/lib/utils/message-preview';

/** As long as a title gets (`cleanChatTitle`), so a wide header doesn't fill with the message. */
export const STAND_IN_TITLE_MAX = 60;

/** A first message as the title it stands in for, or null when it has no words to show. */
export function standInTitle(content: string | null | undefined, attachments: readonly Pick<Attachment, 'fileName' | 'originalName'>[] = []): string | null {
  if (!content) return null;
  const text = withReferenceNames(content, attachments);
  // A preview skips code and tables. A message that is nothing else still says more than "Untitled".
  return messagePreview(text, STAND_IN_TITLE_MAX)
    ?? messagePreview(text.replace(/```\w*|\|/g, ' ').replace(/\s+/g, ' '), STAND_IN_TITLE_MAX);
}

/** The names a chat can go by, as every read of one carries them. */
export interface TitledChat {
  /** This tab's own title. */
  label?: string | null;
  /** Its first message, while it has no title of its own. */
  standInTitle?: string | null;
  /** The chat it's a tab of, whose title the lists and the header show. */
  execution?: { label?: string | null } | null;
}

export interface ChatTitle {
  text: string;
  /** `standIn` is the first message in a title's place, `untitled` a chat with nothing sent yet. */
  kind: 'title' | 'standIn' | 'untitled';
}

/**
 * A chat's title, or what stands in for it. A list or a header shows the
 * chat's (`execution.label`), stable across its tabs. `own` is for places
 * where each tab is its own row: its own title, then its own first message.
 */
export function chatTitle(chat: TitledChat | null | undefined, { own = false, untitled = 'Untitled' }: { own?: boolean; untitled?: string } = {}): ChatTitle {
  const label = own ? chat?.label : chat?.execution?.label ?? chat?.label;
  if (label) return { text: label, kind: 'title' };
  if (chat?.standInTitle) return { text: chat.standInTitle, kind: 'standIn' };
  if (chat?.execution?.label) return { text: chat.execution.label, kind: 'title' };
  return { text: untitled, kind: 'untitled' };
}

/** How a title that isn't one yet looks: greyed, and slanted when it's only the word "Untitled". */
export function placeholderTitleClass(kind: ChatTitle['kind']): string | null {
  if (kind === 'title') return null;
  return kind === 'untitled' ? 'italic text-muted-foreground/70' : 'text-muted-foreground/70';
}
