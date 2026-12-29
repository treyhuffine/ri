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
import { messageRequest, type SentMessage } from './chat-message';

/** As long as a title gets (`cleanChatTitle`), so a wide header doesn't fill with the message. */
export const STAND_IN_TITLE_MAX = 60;

/** A first message as the title it stands in for, or null when it has no words to show. */
export function standInTitle(message: SentMessage, attachments: readonly Pick<Attachment, 'fileName' | 'originalName'>[] = []): string | null {
  const text = withReferenceNames(messageRequest(message), attachments);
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
  /** That title is being made. */
  titleOnItsWay?: boolean;
  /** The chat's first message, for its other tabs, while it has no title. */
  chatStandIn?: { title: string; onItsWay: boolean } | null;
  /** The chat it's a tab of, whose title the lists and the header show. */
  execution?: { label?: string | null } | null;
}

export interface ChatTitle {
  text: string;
  /** `standIn` is the first message in a title's place, `untitled` a chat with nothing sent yet. */
  kind: 'title' | 'standIn' | 'untitled';
  /** Its title is being made, so it can't be renamed yet. */
  onItsWay: boolean;
}

/**
 * A chat's title, or what stands in for it. A list or a header shows the
 * chat's (`execution.label`), stable across its tabs. `own` is for places
 * where each tab is its own row: its own title, then its own first message.
 */
export function chatTitle(chat: TitledChat | null | undefined, { own = false, untitled = 'Untitled' }: { own?: boolean; untitled?: string } = {}): ChatTitle {
  const label = own ? chat?.label : chat?.execution?.label ?? chat?.label;
  if (label) return { text: label, kind: 'title', onItsWay: false };
  const onItsWay = chat?.titleOnItsWay ?? false;
  if (!own && chat?.chatStandIn) return { text: chat.chatStandIn.title, kind: 'standIn', onItsWay: chat.chatStandIn.onItsWay || onItsWay };
  if (chat?.standInTitle) return { text: chat.standInTitle, kind: 'standIn', onItsWay };
  if (chat?.execution?.label) return { text: chat.execution.label, kind: 'title', onItsWay: false };
  return { text: untitled, kind: 'untitled', onItsWay };
}

/** How a title that isn't one yet looks: greyed, and slanted when it's only the word "Untitled". */
export function placeholderTitleClass(kind: ChatTitle['kind']): string | null {
  if (kind === 'title') return null;
  return kind === 'untitled' ? 'italic text-muted-foreground/70' : 'text-muted-foreground/70';
}
