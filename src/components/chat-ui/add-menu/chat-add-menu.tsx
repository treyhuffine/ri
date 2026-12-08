'use client';

/**
 * The + in an existing chat: the message rows, then what can happen around
 * this chat. Each row offers something the chat can really do right now, and
 * a row with nothing behind it isn't there. Its rows are built only while the
 * menu is open, since every composer carries one.
 */

import { useRef, useState, type ComponentProps, type RefObject } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ClockArrowUp, FolderPlus, Plug } from 'lucide-react';
import { Popover, PopoverAnchor, PopoverContent } from '@/components/system/popover';
import { SendLaterPicker } from '@/components/chat-ui/queue/send-later-picker';
import type { SendLaterChoice } from '@/components/chat-ui/queue/send-later-repeat';
import { useMessageQueue } from '@/hooks/use-message-queue';
import { useTouchFirst } from '@/hooks/use-touch-first';
import { LinkedFolderDefiner } from '@/components/agents/agent-folders';
import { useChatCapabilities } from '@/components/chat-ui/chat-capabilities';
import type { ChatInputEditorHandle } from '@/components/chat/editor/chat-input-editor';
import { usePersonalServices } from '@/components/home/use-personal-services';
import { AppCompanionRows } from '@/components/apps/app-companion-rows';
import { ChatAppToolsDialog, ChatAppToolsRow } from '@/components/apps/chat-app-tools';
import { useSettingsLink } from '@/components/settings/settings-destination';
import { DropdownMenuSeparator } from '@/components/system/menu';
import { useSession } from '@/hooks/use-execution';
import { useAgentFolders, useMentionAgents, useWorkspace } from '@/hooks/use-workspaces';
import { trpc } from '@/lib/trpc/client';
import { AddMenuRow, ComposerAddMenu } from './composer-add-menu';
import { ComposerMentionRows } from './composer-mention-rows';

type Opened = 'folder' | 'apps' | null;

export function ChatAddMenu({ sessionId, onSendLater, history, ...menu }: Omit<ComponentProps<typeof ComposerAddMenu>, 'children' | 'mentions' | 'afterCloseRef'> & {
  sessionId: string;
  /**
   * Send later (docs/send-later.md): the time, or the repeat, picked from
   * the row's picker. The composer then sends the message it holds that way.
   * Without it, the row doesn't show.
   */
  onSendLater?: (choice: SendLaterChoice) => void;
  /** This chat's History in the picker, and how to show one of its messages. */
  history?: { sessionId: string; onShow: (eventId: string) => void };
}) {
  const [opened, setOpened] = useState<Opened>(null);
  const [pickingTime, setPickingTime] = useState(false);
  const afterCloseRef = useRef<(() => void) | null>(null);
  const touch = useTouchFirst();
  const { data: queue } = useMessageQueue(sessionId, !!onSendLater);
  return (
    <>
      <Popover open={pickingTime} onOpenChange={setPickingTime}>
        <PopoverAnchor asChild>
          <span className="inline-flex">
            <ComposerAddMenu {...menu} afterCloseRef={afterCloseRef} mentions={<MentionRows sessionId={sessionId} editor={menu.editor} />}>
              <ChatRows
                sessionId={sessionId}
                onOpen={setOpened}
                onSendLater={onSendLater ? () => { afterCloseRef.current = () => setPickingTime(true); } : undefined}
              />
            </ComposerAddMenu>
          </span>
        </PopoverAnchor>
        <PopoverContent
          side="top"
          align="start"
          padding="xs"
          className="w-72"
          // A touch screen has no keyboard to move: nothing to focus, and no ring.
          onOpenAutoFocus={touch ? (event) => event.preventDefault() : undefined}
        >
          <SendLaterPicker
            limit={queue?.limit}
            touch={touch}
            holdTip={touch}
            autoFocus={!touch}
            onPick={(at) => {
              setPickingTime(false);
              onSendLater?.({ kind: 'once', at });
            }}
            onRepeat={(repeat) => {
              setPickingTime(false);
              onSendLater?.({ kind: 'repeat', repeat });
            }}
            history={history && { sessionId: history.sessionId, onShow: (eventId) => { setPickingTime(false); history.onShow(eventId); } }}
          />
        </PopoverContent>
      </Popover>
      {opened === 'folder' && <LinkFolderDialog sessionId={sessionId} onClose={() => setOpened(null)} />}
      <ChatAppToolsDialog chatId={sessionId} open={opened === 'apps'} onOpenChange={(open) => setOpened(open ? 'apps' : null)} />
    </>
  );
}

/**
 * The kinds worth a row, each opening the `@` menu narrowed to it. Apps are
 * one row, not one per app or account: an account's logo, status and access
 * are already what the narrowed list shows, and a Home can hold dozens of
 * them. The other kinds are a chip away in Mention anything.
 */
function MentionRows({ sessionId, editor }: {
  sessionId: string;
  editor: RefObject<ChatInputEditorHandle | null>;
}) {
  const agents = useMentionAgents(useChatCapabilities().coordination !== false);
  const { data: apps } = useQuery(trpc.chatSources.search.queryOptions({ chatId: sessionId, query: '', filter: 'app' }, { enabled: !!sessionId, staleTime: 15_000 }));
  return <ComposerMentionRows editor={editor} agents={agents.length > 0} apps={(apps?.total ?? 0) > 0} />;
}

function ChatRows({ sessionId, onOpen, onSendLater }: {
  sessionId: string;
  onOpen: (opened: Opened) => void;
  /** The Send later row: once the menu closes, its time picker opens. */
  onSendLater?: () => void;
}) {
  const { data: chat } = useSession(sessionId);
  const personalServices = usePersonalServices();
  const openPlugins = useSettingsLink('plugins');
  // Loaded before the pick, so Link a folder opens on the tap.
  const folderAgentId = personalServices ? chat?.workspaceId ?? null : null;
  useWorkspace(folderAgentId);
  useAgentFolders(folderAgentId);
  if (!chat) return null;
  return (
    <>
      <DropdownMenuSeparator />
      {onSendLater && <AddMenuRow icon={ClockArrowUp} onSelect={onSendLater}>Send later</AddMenuRow>}
      {folderAgentId && <AddMenuRow icon={FolderPlus} onSelect={() => onOpen('folder')}>Link a folder</AddMenuRow>}
      <ChatAppToolsRow chatId={chat.id} onOpen={() => onOpen('apps')} />
      <AppCompanionRows chatId={chat.id} />
      {personalServices && openPlugins && (
        <>
          <DropdownMenuSeparator />
          <AddMenuRow icon={Plug} onSelect={openPlugins}>Add apps</AddMenuRow>
        </>
      )}
    </>
  );
}

/** Linked folders belong to the agent, so this adds one for all of its chats. */
function LinkFolderDialog({ sessionId, onClose }: { sessionId: string; onClose: () => void }) {
  const { data: chat } = useSession(sessionId);
  const workspaceId = chat?.workspaceId ?? null;
  const { data: workspace } = useWorkspace(workspaceId);
  const { data: folders } = useAgentFolders(workspaceId);
  const on = folders?.devices[0];
  if (!workspace || !on) return null;
  return <LinkedFolderDefiner workspace={workspace} on={on} editing={null} open onOpenChange={(open) => { if (!open) onClose(); }} />;
}
