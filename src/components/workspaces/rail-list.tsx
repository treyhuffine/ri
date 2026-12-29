'use client';

import { SegmentedRoot, SegmentedList, SegmentedPanel } from '@/components/system/segmented-control';

import { IconButton } from '@/components/system/icon-button';
import type { ReactNode } from 'react';
import { Archive, Plus } from 'lucide-react';
import type { RailTab } from '@/lib/client/rail-tab';
import { useOptionalHomeContext } from '@/components/home/home-context';

import { WorkspaceNav } from './workspace-nav';
import { HistoryView } from './history-view';
import { PinnedRail } from './pinned-rail';
import { WorkspaceCreateModal } from './workspace-create-modal';
import { openWorkspaceCreate, setWorkspaceCreateOpen, useWorkspaceCreateOpen } from './workspace-create-store';
import { openArchiveChats } from './archive-chats-store';
import { useDismissRailFlyout } from './rail-flyout';

/**
 * The rail's list of work, shared by the wide rail and the collapsed rail's
 * Agents flyout. One header row, then the list. Two lists, the same work
 * two ways:
 *
 *   - **Agents** (`workspace`): the agent tree, each agent with its
 *     executions. Houses the agent actions (create, setup, reorder, archive).
 *   - **Recent** (`history`): every execution, newest first in date groups,
 *     with an agent filter. The only list that shows archived work.
 *
 * Work by status lives in the header's pills, from every view, so the rail
 * doesn't repeat it.
 */

/**
 * The list's header: which list, and the list's actions. Agents | Recent is
 * a segmented switch at the left (`ListSwitch`), so the header is still one
 * row and the switch reads as the list's title. Archive chats sits at the right
 * on both lists and opens its window (`ArchiveChatsModal`), then New agent on
 * Agents.
 */
export function RailListHeader({ tab }: { tab: RailTab }) {
  const createOpen = useWorkspaceCreateOpen();
  const canConfigure = useOptionalHomeContext()?.capabilities.configureAgents ?? true;
  const dismissFlyout = useDismissRailFlyout();

  return (
    <div className="flex min-h-[32px] items-center gap-2 border-y border-border/40 px-3">
      <ListSwitch />
      <div className="flex-1" />
      <div className="flex items-center gap-1">
        <IconButton
          type="button"
          onClick={() => {
            dismissFlyout?.();
            openArchiveChats();
          }}
          label="Archive chats"
          tooltip="Archive chats"
          variant="ghost"
          size="sm"
        >
          <Archive size={12} />
        </IconButton>

        {tab === 'workspace' && canConfigure && (
          <IconButton
            type="button"
            label="New agent"
            variant="ghost"
            size="sm"
            onClick={openWorkspaceCreate}
          >
            <Plus />
          </IconButton>
        )}
      </div>
      <WorkspaceCreateModal open={createOpen} onOpenChange={setWorkspaceCreateOpen} />
    </div>
  );
}

/**
 * Agents | Recent: both lists in one soft track, the open one raised, the
 * kind of switch the Agent | Document toggle on tasks and notes is. In
 * sentence case on purpose: in the rail, sentence case is what you click
 * (New chat, Board) and small caps label a group (Pinned, Needs you), so
 * the switch can't pass for one more heading.
 */
function ListSwitch() {
  return (
    <SegmentedList
      ariaLabel="Rail list"
      options={[
        { value: 'workspace', label: 'Agents' },
        { value: 'history', label: 'Recent' },
      ]}
    />
  );
}

export function RailListRoot({
  tab,
  onSelect,
  children,
}: {
  tab: RailTab;
  onSelect: (next: RailTab) => void;
  children: ReactNode;
}) {
  return (
    <SegmentedRoot mode="tabs" value={tab} onChange={onSelect}>
      {children}
    </SegmentedRoot>
  );
}

/**
 * Pinned executions, then the chosen list. Pins sit above both lists, so
 * the work you keep close is one glance away whichever list is open.
 * Renders nothing for pins when there are none.
 */
export function RailListBody({ tab }: { tab: RailTab }) {
  return (
    <SegmentedPanel value={tab} asChild aria-label={tab === 'history' ? 'Recent' : 'Agents'}>
      <div className="pt-1">
        <PinnedRail />
        {tab === 'history' ? <HistoryView /> : <WorkspaceNav />}
      </div>
    </SegmentedPanel>
  );
}
