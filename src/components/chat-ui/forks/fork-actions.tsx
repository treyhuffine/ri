'use client';

import { createContext, useContext } from 'react';
import { Split } from 'lucide-react';
import { IconButton } from '@/components/system/icon-button';
import type { ResentMessage } from '@/hooks/use-fork-chat';
import { useTouchFirst } from '@/hooks/use-touch-first';

/** `reply` goes on from after one of the agent's replies. `edit` changes one of the person's messages and sends it again. */
export type ForkKind = 'reply' | 'edit';

/** How a chat is forked where it's shown. Null where it can't be, and then nothing offers to. */
export interface ForkControls {
  /** The chat on screen. A fork also shows messages that are in other chats. */
  chatId: string;
  /** Goes on from after a reply, in a new tab. */
  fork: (eventId: string) => void;
  /** Sends a message again, changed, in a new tab from just before it. Resolves with how to show that tab, or null when it couldn't. */
  resend: (eventId: string, message: ResentMessage) => Promise<(() => void) | null>;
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
