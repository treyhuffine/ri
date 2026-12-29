'use client';

import { createContext, useContext } from 'react';
import { Pencil, Split } from 'lucide-react';
import { IconButton } from '@/components/system/icon-button';
import { useTouchFirst } from '@/hooks/use-touch-first';
import type { ChatEventDTO } from '@/lib/api/dto/chat-event';

export type ForkKind = 'reply' | 'edit';
export type ForkableEvent = Pick<ChatEventDTO, 'id' | 'content' | 'attachments'>;

/** How a chat is forked where it's shown. Null where it can't be, and then nothing offers to. */
export interface ForkControls {
  /** `reply` goes on from after one of the agent's replies. `edit` goes back to before the person's message, to send it again. */
  fork: (kind: ForkKind, event: ForkableEvent) => void;
  pending: boolean;
}
export const ForkContext = createContext<ForkControls | null>(null);

const ACTIONS = {
  reply: { label: 'Fork from here', tooltip: 'Fork from here in a new tab', Icon: Split },
  edit: { label: 'Edit and resend', tooltip: 'Edit and resend in a new tab', Icon: Pencil },
};

/** Goes on from a message in a new tab. The chat it's in stays as it is. */
export function ForkButton({ kind, event }: { kind: ForkKind; event: ForkableEvent }) {
  const controls = useContext(ForkContext);
  const touch = useTouchFirst();
  if (!controls) return null;
  const { label, tooltip, Icon } = ACTIONS[kind];
  return (
    <IconButton
      type="button"
      label={label}
      tooltip={tooltip}
      variant="ghost"
      size={touch ? 'touch' : 'xs'}
      reveal={kind === 'edit'}
      disabled={controls.pending}
      onClick={() => controls.fork(kind, event)}
    >
      <Icon size={11} />
    </IconButton>
  );
}
