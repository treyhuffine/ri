'use client';

import { GitBranch, Pin } from 'lucide-react';
import { useDashboard } from '@/contexts/dashboard-context';
import { coverAttachmentUrl } from '@/lib/attachments/view';
import { formatCompactRelative } from '@/lib/utils/relative-time';
import { splitHighlight, type HighlightSegment } from '@/lib/search/highlight';
import { chatTitle, placeholderTitleClass, type ChatTitle } from '@/lib/sessions/chat-title';
import { cn } from '@/lib/utils';
import type { RailSession } from '@/lib/api/sessions';
import { hasChatStatus, StatusPip, useChatStatus } from './chat-status';
import { ROW_ACTIONS_GIVE_WAY, SessionRowActions } from './session-row-actions';
import { useSessionRowHover } from './session-hover-context';
import { SelectionCheck, useRowSelection } from './workspace-selection-context';
import { executionView } from '@/lib/client/active-view';
import { ChatStatusLine } from './chat-status-line';
import { WorkspaceAvatar } from './workspace-avatar';
import { StartedMark } from './started-mark';

interface HistoryRowProps {
  session: RailSession;
  /** When set (search results), renders a highlighted transcript snippet
   *  beneath the workspace/branch line. Match terms are wrapped in the
   *  `@/lib/search/highlight` sentinels. */
  snippet?: string | null;
  onOpenWorkspaceSettings?: (workspaceId: string) => void;
  onOpenLauncher?: (workspaceId: string) => void;
  /**
   * The address of the group this row sits in, under the chat that started
   * it. Its mark would only repeat what the indent says, so it shows only
   * for a chat a sibling started (docs/started-chats.md).
   */
  groupAddress?: string;
}

/**
 * One row in the rail's Recent tab. Two-line layout:
 *
 *   Line 1 — execution label (bold when unread), with the right-edge date.
 *   Line 2 — workspace name · branch, or the chat's status line when its
 *            agent set one (docs/chat-status-lines.md): what it did or
 *            what it needs from you. The avatar still names the agent.
 *
 * The avatar carries the workspace identity so a vertical scan parses
 * "which project did this work happen in" before reading the label, and its
 * corner carries the chat's status, the same dot as the agent tree (needs
 * input, working, unread, background). No diff stats: in the rail they don't
 * help decide where to go, they live in the execution's header.
 *
 * Archived sessions render muted but still navigable so the user can
 * jump back into past work; the row's `isArchived` flag just tones the
 * left edge so the eye reads the active rows first. They carry no status.
 *
 * On hover the date gives way to the pin toggle and the kebab
 * (`SessionRowActions`). Archived rows can't be pinned, so they get the
 * kebab alone.
 *
 * While the rail selects chats to archive, a click (or Enter) ticks the row
 * instead of opening it, and Shift-click ticks every row from the last one
 * ticked. A checkbox sits before the avatar, which stays so each row still
 * says whose it is. The actions and the hover preview step aside. Archived
 * rows can't be ticked.
 */
export function HistoryRow({
  session,
  snippet,
  onOpenWorkspaceSettings,
  onOpenLauncher,
  groupAddress,
}: HistoryRowProps) {
  const { activeSessionId, setActiveView } = useDashboard();
  const status = useChatStatus(session);
  const { rowRef, onMouseEnter, onMouseLeave, closeNow } = useSessionRowHover(session.id);

  const isActive = activeSessionId === session.id;
  const isArchived = session.status === 'archived';
  // Only active executions live in the rail, so only they can be pinned.
  // Archived rows carry a cleared pin and drop the pin toggle entirely.
  const isPinned = !isArchived && !!session.execution?.pinnedAt;
  const { selectable, selected, toggle } = useRowSelection(session.id, { enabled: !isArchived });

  const handleOpen = (e: { shiftKey: boolean; currentTarget: Element }) => {
    if (selectable) {
      toggle(e);
      return;
    }
    closeNow();
    setActiveView(executionView(session.id));
  };

  const { text: label, kind } = sessionDisplayTitle(session);
  const labelIsPlaceholder = kind !== 'title';

  const wsName = session.workspaceName ?? 'Agent removed';
  const wsImage = coverAttachmentUrl(session.workspaceAttachments);
  const wsEmoji = session.workspaceEmoji;
  const branch = session.branchName;

  const timestamp = sessionRankedAt(session);

  return (
    <div
      ref={rowRef}
      onClick={handleOpen}
      onMouseEnter={selectable ? undefined : onMouseEnter}
      onMouseLeave={selectable ? undefined : onMouseLeave}
      role="button"
      aria-pressed={selectable ? selected : undefined}
      data-select-row={selectable ? session.id : undefined}
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          handleOpen(e);
        }
      }}
      className={cn(
        'relative group flex items-start gap-1.5 px-2 py-1.5 rounded-md transition-colors text-left cursor-pointer',
        selectable
          // Shift-click ranges, so it mustn't select the text between.
          ? cn('select-none', selected ? 'bg-primary/10' : 'hover:bg-muted/40')
          : isActive ? 'bg-secondary' : 'hover:bg-muted/40',
        isArchived && !isActive && 'opacity-60',
      )}
    >
      {selectable && (
        <span className="mt-px flex h-5 flex-shrink-0 items-center">
          <SelectionCheck checked={selected} />
        </span>
      )}
      <span className="relative flex-shrink-0">
        <WorkspaceAvatar wsImage={wsImage} wsEmoji={wsEmoji} wsName={wsName} />
        {hasChatStatus(status) && (
          // A disc of the row's background keeps the dot legible on any avatar.
          <span className="absolute -top-1 -right-1 flex rounded-full bg-background p-[2px]">
            <StatusPip {...status} />
          </span>
        )}
      </span>

      <div className="flex-1 min-w-0 flex items-start">
        <div className="flex-1 min-w-0 leading-tight">
          <div className="flex items-baseline gap-1.5">
            <span className="flex min-w-0 flex-1 items-center gap-1">
              {session.startedBy && session.startedBy.address !== groupAddress && <StartedMark startedBy={session.startedBy} />}
              <span
                className={cn(
                  'min-w-0 flex-1 text-[11.5px] truncate',
                  labelIsPlaceholder
                    ? placeholderTitleClass(kind)
                    : 'font-medium text-foreground/90',
                  status.isUnread && !labelIsPlaceholder && 'font-semibold text-foreground',
                )}
              >
                {label}
              </span>
            </span>
            <span className={cn('text-[9px] text-muted-foreground/60 flex-shrink-0', !selectable && ROW_ACTIONS_GIVE_WAY)}>
              {formatCompactRelative(timestamp)}
            </span>
          </div>
          <div className="flex items-center gap-1.5 text-[9.5px] text-muted-foreground/70 mt-0.5 min-w-0">
            {isPinned && (
              <Pin size={9} className="fill-current text-muted-foreground/50 flex-shrink-0 -rotate-45" aria-label="Pinned" />
            )}
            {status.turnStatus ? (
              <ChatStatusLine status={status.turnStatus} />
            ) : (
              <>
                <span className="truncate">{wsName}</span>
                {/* Ticking, the agent's name matters more than the branch. */}
                {branch && !selectable && (
                  <span className="flex items-center gap-0.5 truncate min-w-0">
                    <GitBranch size={8} className="opacity-60 flex-shrink-0" />
                    <span className="truncate">{branch}</span>
                  </span>
                )}
              </>
            )}
          </div>
          {snippet && <SearchSnippet snippet={snippet} />}
        </div>

        {/* Beside the title line, pulled up so it doesn't push the row taller. */}
        {!selectable && <SessionRowActions
          sessionId={session.id}
          executionId={session.executionId ?? null}
          workspaceId={session.workspaceId ?? null}
          isUnread={status.isUnread || status.isPending}
          isPinned={isArchived ? undefined : isPinned}
          label={label}
          onOpenWorkspaceSettings={onOpenWorkspaceSettings}
          onOpenLauncher={onOpenLauncher}
          className="-my-1"
        />}
      </div>
    </div>
  );
}

/**
 * A chat's name in history and search: one-per-chat, so prefer the chat's own
 * label (sibling chats on one execution stay distinguishable), then its first
 * message until the label arrives, then the execution title for a brand-new
 * chat with nothing sent.
 */
export function sessionDisplayTitle(session: RailSession): ChatTitle {
  return chatTitle(session, { own: true });
}

/**
 * The instant a history row is ranked by, which is also the one it displays,
 * so a session that sorts to Today never reads "3 weeks ago" next to its own
 * position.
 */
export function sessionRankedAt(session: RailSession): string | null {
  return session.lastActivityAt ?? session.lastOutcomeEventAt ?? session.startedAt;
}

/**
 * Transcript snippet line for search results. Splits on the highlight
 * sentinels and wraps matched terms so the reason this row matched is obvious
 * at a glance. Two-line clamp keeps rows scannable.
 */
export function SearchSnippet({ snippet }: { snippet: string }) {
  return (
    <p className="mt-0.5 text-[9.5px] leading-snug text-muted-foreground/75 line-clamp-2">
      <HighlightedText segments={splitHighlight(snippet)} />
    </p>
  );
}

/** Text with its matched parts marked, inline, the way snippets mark them. */
export function HighlightedText({ segments }: { segments: readonly HighlightSegment[] }) {
  return segments.map((seg, i) =>
    seg.highlighted ? (
      <mark key={i} className="rounded-[2px] bg-primary/20 px-0.5 text-foreground/90">
        {seg.text}
      </mark>
    ) : (
      <span key={i}>{seg.text}</span>
    ),
  );
}

export { WorkspaceAvatar } from './workspace-avatar';
