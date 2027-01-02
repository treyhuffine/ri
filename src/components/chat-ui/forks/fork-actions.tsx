'use client';

import { createContext, useContext } from 'react';
import { Split } from 'lucide-react';
import { IconButton } from '@/components/system/icon-button';
import type { ChangedMessage } from '@/hooks/use-fork-chat';
import { useTouchFirst } from '@/hooks/use-touch-first';
import type { ChatEventDTO } from '@/lib/api/dto/chat-event';

/** `reply` goes on from after one of the agent's replies, in a new tab. `edit` changes one of the person's messages where it is. */
export type ForkKind = 'reply' | 'edit';

/** How a chat goes back to one of its messages where it's shown. Null where it can't, and then nothing offers to. */
export interface ForkControls {
  /** The chat on screen. A fork also shows messages that are in other chats. */
  chatId: string;
  /** Goes on from after a reply, in a new tab. */
  fork: (eventId: string) => void;
  /** Puts one of the person's messages in other words, and goes on from it. */
  edit: (message: Pick<ChatEventDTO, 'id' | 'sessionId'>, changed: ChangedMessage) => void;
  pending: boolean;
}
export const ForkContext = createContext<ForkControls | null>(null);

/** Goes on from a reply in a new tab. The chat it's in stays as it is. */
export function ForkButton({ eventId }: { eventId: string }) {
  const controls = useContext(ForkContext);
  const touch = useTouchFirst();
  if (!controls) return null;
  return (
    <IconButton
      type="button"
      label="Fork from here"
      tooltip="Fork from here in a new tab"
      variant="ghost"
      size={touch ? 'touch' : 'xs'}
      disabled={controls.pending}
      onClick={() => controls.fork(eventId)}
    >
      <Split size={11} />
    </IconButton>
  );
}
