'use client';
import { MenuAction } from '@/components/system/menu-action';

import { Button } from '@/components/system/button';
import { useState } from 'react';
import { useDashboard } from '@/contexts/dashboard-context';
import { useActivityBuckets } from '@/hooks/use-activity-buckets';
import { startedByOfActivity, type ActivityItem } from '@/lib/sessions/activity-buckets';
import { stackStartedChats, type StartedBy } from '@/lib/sessions/started-by';
import { openBoard } from '@/lib/client/task-board';
import { useRailSessions } from '@/hooks/use-workspaces';
import {
  BUCKET_CONFIG,
  BUCKET_ORDER,
  type BucketId,
} from '@/components/workspaces/bucket-config';
import { chatTitle, placeholderTitleClass } from '@/lib/sessions/chat-title';
import { cn } from '@/lib/utils';
import type { RailSession } from '@/lib/api/sessions';
import { executionView } from '@/lib/client/active-view';
import { AgentAttentionRow } from '@/components/workspaces/agent-attention-row';
import { ChatAskSize, ChatStatusLine } from '@/components/workspaces/chat-status-line';
import { AgentIcon } from '@/components/agents/agent-icon';
import { Tip } from '@/components/ui/tip';
import { Maximize2 } from 'lucide-react';
import type { ChatTurnStatus } from '@/lib/sessions/turn-status';
import { BackgroundTasksPill } from './background-tasks-pill';
import { StatusPill } from './status-pill';
import { StartedMark } from '@/components/workspaces/started-mark';
import { StartedGroupHeading } from '@/components/workspaces/started-group-heading';
import { OlderChatsToggle } from '@/components/workspaces/older-chats-toggle';

// The HUD's compact status overview stays visible regardless of rail collapse.
// Its popovers and Agent Activity share the same rows. A row opens the chat,
// and Board expands that bucket. Empty pills stay dimmed in stable positions.

export function RailStatusPills() {
  const { data } = useRailSessions();
  const { recent, all, afterDays } = useActivityBuckets();

  return (
    <div className="flex items-center gap-1">
      {BUCKET_ORDER.map((bucketId) => (
        <ActivityStatusPill
          key={bucketId}
          bucketId={bucketId}
          recentItems={recent[bucketId]}
          allItems={all[bucketId]}
          afterDays={afterDays}
        />
      ))}
      <BackgroundTasksPill chats={data?.backgroundChats ?? []} />
    </div>
  );
}

interface ActivityStatusPillProps {
  bucketId: BucketId;
  recentItems: ActivityItem[];
  allItems: ActivityItem[];
  afterDays: number | null;
}

function ActivityStatusPill({ bucketId, recentItems, allItems, afterDays }: ActivityStatusPillProps) {
  const cfg = BUCKET_CONFIG[bucketId];
  const [showOlder, setShowOlder] = useState(false);
  const items = showOlder ? allItems : recentItems;
  const olderCount = allItems.length - recentItems.length;
  return (
    <StatusPill
      {...cfg}
      count={items.length}
      hasContent={allItems.length > 0}
      footer={olderCount > 0 && <div className="border-t border-border/40 px-3 py-2">
        <OlderChatsToggle count={olderCount} afterDays={afterDays} shown={showOlder} onShownChange={setShowOlder} />
      </div>}
      action={(close) => (
        <Tip label={`Show ${cfg.label} in Agent Activity`}>
          <Button
            type="button"
            aria-label={`Expand ${cfg.label} in Board`}
            onClick={() => {
              close();
              // Let the popover restore focus before the Board captures its opener.
              requestAnimationFrame(() => openBoard({ focusBucket: bucketId, ...(showOlder ? { showOlder: true } : {}) }));
            }}
            variant="secondary"
            size="sm"
            className="ml-1 inline-flex items-center gap-1"
          ><Maximize2 className="size-3" />Board</Button>
        </Tip>
      )}
    >
      {(close) => (
        <>
          {!items.length && <p className="px-3 py-4 text-xs text-muted-foreground">No recent chats here</p>}
          {stackStartedChats(items, bucketId, startedByOfActivity).map((entry) => entry.kind === 'stack' ? (
            <PillStack key={entry.key} startedBy={entry.startedBy} rows={entry.items} onPick={close} />
          ) : entry.item.kind === 'agent' ? (
            <AgentAttentionRow key={entry.item.id} item={entry.item.item} variant="pill" onPick={close} />
          ) : (
            <PillSessionRow key={entry.item.id} session={entry.item.session} openTabId={entry.item.openTabId} turnStatus={entry.item.turnStatus} onPick={close} />
          ))}
        </>
      )}
    </StatusPill>
  );
}

interface PillSessionRowProps {
  session: RailSession;
  /** The tab behind this list: the question, the newest reply or the running turn. */
  openTabId: string;
  /** What that tab's agent said at the end of its turn. */
  turnStatus: ChatTurnStatus | null;
  onPick: () => void;
  /** Off inside a stack, whose head already says who started them. */
  showMark?: boolean;
}

function PillSessionRow({ session, openTabId, turnStatus, onPick, showMark = true }: PillSessionRowProps) {
  const { activeExecutionId, setActiveView } = useDashboard();
  const isActive = !!session.executionId && activeExecutionId === session.executionId;
  // Rail rows are one-per-execution, so title by the stable execution label
  // (survives "new chat"); fall back to the chat label for legacy/orphaned rows.
  const { text: label, kind } = chatTitle(session);
  const labelIsPlaceholder = kind !== 'title';
  const wsName = session.workspaceName ?? 'No agent';

  const handleOpen = () => {
    setActiveView(executionView(openTabId));
    onPick();
  };

  return (
    <MenuAction selected={!!((isActive))} density="compact"
      type="button"
      onClick={handleOpen}
      className="w-full flex items-start gap-1.5 text-left"
    >
      <AgentIcon workspace={{ name: wsName, attachments: session.workspaceAttachments, emoji: session.workspaceEmoji, areaId: session.workspaceAreaId }} size="sm" />
      <div className="flex-1 min-w-0 leading-tight">
        <div className="flex min-w-0 items-center gap-1">
          {session.startedBy && showMark && <StartedMark startedBy={session.startedBy} />}
          <span className={cn(
            'min-w-0 flex-1 text-[11.5px] truncate',
            labelIsPlaceholder ? placeholderTitleClass(kind) : 'font-medium text-foreground/90',
          )}>
            {label}
          </span>
        </div>
        {/* What its agent said at the end of its turn, and the size of your part (docs/chat-status-lines.md). */}
        <ChatStatusLine status={turnStatus} className="mt-0.5" />
        <div className="flex min-w-0 items-center gap-2 mt-0.5 text-[10px] text-muted-foreground/70">
          <span className="min-w-0 truncate">{wsName}</span>
          <ChatAskSize status={turnStatus} />
        </div>
      </div>
    </MenuAction>
  );
}

/**
 * Siblings in one status list keep a parent link and a separate disclosure.
 * The list's count still counts each (docs/started-chats.md).
 */
function PillStack({ startedBy, rows, onPick }: { startedBy: StartedBy; rows: ActivityItem[]; onPick: () => void }) {
  const [open, setOpen] = useState(false);
  const chats = rows.flatMap((row) => (row.kind === 'execution' ? [row] : []));
  if (!chats.length) return null;
  return (
    <div className="flex flex-col" data-started-stack={startedBy.address}>
      <StartedGroupHeading startedBy={startedBy} count={chats.length} open={open} onToggle={() => setOpen((v) => !v)} onPick={onPick} />
      {open && (
        <div className="ml-[14px] border-l border-border pl-0.5">
          {chats.map((chat) => <PillSessionRow key={chat.id} session={chat.session} openTabId={chat.openTabId} turnStatus={chat.turnStatus} onPick={onPick} showMark={false} />)}
        </div>
      )}
    </div>
  );
}
