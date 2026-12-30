'use client';

import { useRef, useState } from 'react';
import { Forward, Link2 } from 'lucide-react';
import { SendRecordToChat, type ShareableRecord } from '@/components/chat-ui/coordination/send-record-to-chat';
import { renderEntityLinkMarkdown } from '@/components/editor/entity-link-marker';
import { useOptionalHomeContext } from '@/components/home/home-context';
import { MenuAction } from '@/components/system/menu-action';
import { copyText } from '@/lib/clipboard';

/**
 * What a note or task gives a chat, for every menu it has: Send to chat, and
 * Copy link, which copies what `@` writes (`[[note:<id>]]`), so it pastes as
 * the same chip. A team's record names its team, so its link works from My Ri
 * too (docs/team-links.md). A team's view has none of the person's own chats,
 * so there it's Copy link alone.
 *
 * Put `items` in the menu, give its content `onCloseAutoFocus`, and render
 * `window` outside anything that opens on a click: a click in a window reaches
 * whatever drew it.
 */
export function useRecordShare(record: ShareableRecord | null | undefined) {
  const home = useOptionalHomeContext();
  const teamId = home?.home.kind === 'team' ? home.home.id : null;
  const [sending, setSending] = useState<ShareableRecord | null>(null);
  const picked = useRef(false);

  return {
    items: record ? <>
      {!teamId && <MenuAction kind="menu" onSelect={() => { picked.current = true; }}><Forward size={12} /> Send to chat</MenuAction>}
      <MenuAction kind="menu" onSelect={() => void copyText(renderEntityLinkMarkdown(record.kind, record.id, teamId), 'Link copied')}><Link2 size={12} /> Copy link</MenuAction>
    </> : null,
    // The window waits for the menu to give focus back, so closing the window returns it to the menu's button.
    onCloseAutoFocus: () => {
      if (!picked.current) return;
      picked.current = false;
      if (record) setSending({ kind: record.kind, id: record.id, title: record.title });
    },
    window: sending ? <SendRecordToChat record={sending} onClose={() => setSending(null)} /> : null,
  };
}
