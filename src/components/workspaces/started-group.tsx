'use client';

import { useMemo, useState, type ReactNode } from 'react';
import { MenuAction } from '@/components/system/menu-action';
import { useCoordinatorName } from '@/hooks/use-user-state';
import type { RailSession } from '@/lib/api/sessions';
import { coverAttachmentUrl } from '@/lib/attachments/view';
import { formatCompactRelative } from '@/lib/utils/relative-time';
import { railCounts } from '@/lib/sessions/rail-unread';
import { entryNewest, groupRecentSessions, startedByTitle, type StartedBy } from '@/lib/sessions/started-by';
import { cn } from '@/lib/utils';
import { CoordinatorAvatar } from '@/components/shared/coordinator-mark';
import { WorkspaceAvatar } from './workspace-avatar';
import { StartedDisclosure } from './started-group-heading';
import { useOpenStartedParent } from './started-mark';
import { useOpenStartedGroups } from '@/lib/client/started-folds';
import { useWorkActivity } from '@/contexts/work-context';
import { useWorkspaceSelection } from './workspace-selection-context';

/**
 * The line under a chat that started others: how many, and what they're
 * doing. Only the chevron folds or unfolds them. Its counts are
 * the only summary a folded group needs: the header's pills list a chat
 * that waits on you directly.
 */
export function StartedFoldLine({
  title,
  touch = false,
  count,
  needs,
  unread,
  working,
  open,
  onToggle,
  className,
}: {
  title: string;
  touch?: boolean;
  count: number;
  needs: number;
  unread: number;
  working: number;
  open: boolean;
  onToggle: () => void;
  className?: string;
}) {
  const sep = <span aria-hidden className="text-[9.5px] text-muted-foreground/40">·</span>;
  return (
    <div className={cn('flex min-w-0 flex-wrap items-center gap-x-1 text-left', className)}>
      <StartedDisclosure title={title} open={open} onToggle={onToggle} touch={touch} />
      <span className="flex-shrink-0 text-[9.5px] text-muted-foreground/75">{count} started</span>
      {needs > 0 && <>{sep}<span className="flex-shrink-0 text-[9.5px] text-amber-600 dark:text-amber-400">{needs} {needs === 1 ? 'needs' : 'need'} you</span></>}
      {unread > 0 && <>{sep}<span className="flex-shrink-0 text-[9.5px] font-medium text-foreground/80">{unread} unread</span></>}
      {working > 0 && <>{sep}<span className="flex-shrink-0 text-[9.5px] text-emerald-700 dark:text-emerald-400">{working} working</span></>}
    </div>
  );
}

/**
 * A main chat as the head of the chats it started. Recent lists an agent's
 * chats, not its main chat, so this row stands in for it while it has
 * started chats in the list. It opens that main chat.
 */
function StarterRow({ startedBy, newest, touch }: { startedBy: StartedBy; newest: RailSession; touch?: boolean }) {
  const coordinatorName = useCoordinatorName();
  const title = startedByTitle(startedBy, coordinatorName);
  const open = useOpenStartedParent(startedBy);
  return (
    <MenuAction
      type="button"
      density={touch ? 'normal' : 'compact'}
      size={touch ? 'touch' : undefined}
      onClick={open}
      aria-label={`Open ${title}`}
      data-starter-row={startedBy.address}
      className="relative flex items-start gap-1.5 text-left"
    >
      {startedBy.kind === 'home' ? (
        <span className="mt-px flex h-5 w-5 flex-shrink-0 items-center justify-center"><CoordinatorAvatar size="sm" /></span>
      ) : (
        <WorkspaceAvatar
          wsImage={coverAttachmentUrl(startedBy.workspaceAttachments)}
          wsEmoji={startedBy.workspaceEmoji}
          wsName={startedBy.workspaceName ?? 'Agent'}
        />
      )}
      <span className="min-w-0 flex-1 leading-tight">
        <span className="flex items-baseline gap-1.5">
          <span className="min-w-0 flex-1 truncate text-[11.5px] font-medium text-foreground/90">{title}</span>
          <span className="flex-shrink-0 text-[9px] text-muted-foreground/60">{formatCompactRelative(newest.lastActivityAt ?? newest.lastOutcomeEventAt ?? newest.startedAt)}</span>
        </span>
        <span className="mt-0.5 block truncate text-[9.5px] text-muted-foreground/70">{startedBy.kind === 'home' ? 'Main chat' : startedBy.workspaceName}</span>
      </span>
    </MenuAction>
  );
}

/** A starter's row, the fold line under it, and its started chats when open. */
export function RecentGroup({
  parent,
  startedBy,
  childSessions,
  newest,
  open,
  onToggle,
  renderRow,
  touch,
}: {
  parent: RailSession | null;
  startedBy: StartedBy;
  childSessions: RailSession[];
  newest: RailSession;
  open: boolean;
  onToggle: () => void;
  renderRow: (session: RailSession, groupAddress?: string) => ReactNode;
  touch?: boolean;
}) {
  const { activeSessionId, pendingInputSessionIds, streamingSessionIds } = useWorkActivity();
  const activeChildId = childSessions.find((s) => s.id === activeSessionId || s.otherTabs?.some(tab => tab.id === activeSessionId))?.id ?? null;
  const [foldedFor, setFoldedFor] = useState<string | null>(null);
  const shown = open || (activeChildId !== null && foldedFor !== activeChildId);
  const toggle = () => {
    const next = !shown;
    // Automatic reveal need not be stored. An explicit fold still closes it.
    if (open !== next) onToggle();
    setFoldedFor(next ? null : activeChildId);
  };
  const counts = railCounts(childSessions, pendingInputSessionIds, streamingSessionIds);
  const title = startedByTitle(startedBy, useCoordinatorName());
  return (
    <div className="flex flex-col" data-started-group={startedBy.address}>
      {parent ? (
        renderRow(parent)
      ) : (
        <StarterRow startedBy={startedBy} newest={newest} touch={touch} />
      )}
      <StartedFoldLine
        title={title}
        touch={touch}
        count={childSessions.length}
        {...counts}
        open={shown}
        onToggle={toggle}
        className="ml-[30px] mr-1"
      />
      {shown && (
        <div className="mb-1 ml-[18px] mt-0.5 border-l border-border pl-1">
          {childSessions.map((s) => <div key={s.id}>{renderRow(s, startedBy.address)}</div>)}
        </div>
      )}
    </div>
  );
}

/** The agent's chooser and lists use Recent's grouping and persisted folds. */
export function GroupedSessionList({ sessions, workspaceId, renderRow, touch }: {
  sessions: RailSession[];
  workspaceId: string;
  renderRow: (session: RailSession, groupAddress?: string) => ReactNode;
  touch?: boolean;
}) {
  const selecting = useWorkspaceSelection()?.selecting ?? false;
  const [openGroups, toggleGroup] = useOpenStartedGroups();
  const entries = useMemo(() => groupRecentSessions(sessions, new Set([workspaceId])), [sessions, workspaceId]);
  if (selecting) return sessions.map((s) => <div key={s.id}>{renderRow(s)}</div>);
  return entries.map((entry) => entry.kind === 'row' ? <div key={entry.key}>{renderRow(entry.session)}</div> : <RecentGroup
    key={entry.key}
    parent={entry.parent}
    startedBy={entry.startedBy}
    childSessions={entry.children}
    newest={entryNewest(entry)}
    open={openGroups.has(entry.key)}
    onToggle={() => toggleGroup(entry.key)}
    renderRow={renderRow}
    touch={touch}
  />);
}
