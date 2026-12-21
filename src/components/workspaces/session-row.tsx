'use client';

import { useDashboard } from '@/contexts/dashboard-context';
import type { StartedFields } from '@/lib/sessions/started-by';
import type { ChatSessionWithExecution } from '@/lib/api/dto/records';
import { cn } from '@/lib/utils';
import { formatCompactRelative } from '@/lib/utils/relative-time';
import { GitBranch, Moon, Pin } from 'lucide-react';

import { executionView } from '@/lib/client/active-view';
import { unreadTabId } from '@/lib/sessions/rail-unread';
import { hasChatStatus, StatusPip, useChatStatus } from './chat-status';
import { useSessionRowHover } from './session-hover-context';
import { ROW_ACTIONS_GIVE_WAY, SessionRowActions } from './session-row-actions';
import { SelectionCheck, useRowSelection } from './workspace-selection-context';
import { Tip } from '@/components/ui/tip';
import { useDismissRailFlyout } from './rail-flyout';
import { ChatAskSize, ChatStatusLine } from './chat-status-line';
import { StartedMark } from './started-mark';

interface SessionRowProps {
  session: ChatSessionWithExecution & StartedFields;
  showWorkspaceLabel?: string;
  /**
   * Which surface this row is rendered on. Same session can render in
   * both `tree` (canonical home, under its workspace) and `needs-review`
   * (top-of-rail triage surface). Tree gets the full background-fill
   * selection state; needs-review gets a slim left accent so the two
   * duplicates don't compete visually when both are active.
   */
  variant?: 'tree' | 'needs-review';
  /** True when the parent workspace is git-backed — gates the
   *  "Execution from git…" item in the kebab menu. */
  workspaceIsGit?: boolean;
  /** Open the workspace settings sheet from the kebab menu. */
  onOpenWorkspaceSettings?: (id: string) => void;
  /** Open the "create from PR/branch/issue" modal for this row's workspace. */
  onOpenLauncher?: (workspaceId: string) => void;
  /**
   * Suppress the inline "pinned" marker. Set by the Pinned group, where a
   * per-row pin glyph would just repeat the section title. The pin beside
   * the kebab still offers Unpin regardless. Everywhere else the marker stays
   * on so a pinned execution is recognizable in its natural home under its
   * workspace.
   */
  hidePinMarker?: boolean;
  /** Suppress the mark when the group already names the starter. */
  groupAddress?: string;
  /**
   * `compact` is the agents-first rail's thread row (docs/rail-agents-first.md):
   * one line, label then a right-aligned cluster (pin, where it runs, time)
   * that gives way to the pin toggle and the kebab on hover. `regular` is
   * the two-line row (Pinned, Needs you). Neither shows diff stats: in the
   * rail they don't help decide where to go, they live in the execution's
   * header.
   */
  density?: 'regular' | 'compact';
  /**
   * Idle past the inactive threshold (src/lib/sessions/inactive.ts). The row
   * dims, marks its age with a moon, and adds Archive to its hover actions,
   * so stale work is one click from gone.
   */
  inactive?: boolean;
}

/**
 * One session under a workspace. Two-line anatomy:
 *
 *   Line 1 — identity: the label, full width.
 *   Line 2 — metadata: timestamp, then (needs-review only) the
 *            workspace tag, then diff stats when non-zero.
 *
 * Line 2 always exists (the timestamp anchors it) so the async diff
 * stats can never change row height — they append after the static
 * tokens into empty space. Rows used to grow a second line when stats
 * landed, shifting every row below mid-click. Static content first,
 * async content last; nothing on screen ever moves.
 *
 * Pip-on-the-left makes the rail scannable: your eye runs the left
 * edge, picks out the colored rows, ignores the rest. On hover the pin
 * toggle and the kebab (`SessionRowActions`) take the end of the row,
 * and the title truncates before them rather than running under them.
 */
export function SessionRow({
  session,
  showWorkspaceLabel,
  variant = 'tree',
  workspaceIsGit,
  onOpenWorkspaceSettings,
  onOpenLauncher,
  hidePinMarker,
  groupAddress,
  density = 'regular',
  inactive = false,
}: SessionRowProps) {
  const { activeSessionId, activeExecutionId, setActiveView, pendingInputSessionIds, streamingSessionIds } = useDashboard();
  const status = useChatStatus(session);
  const { isPending } = status;
  const unreadId = session.status === 'active' ? unreadTabId(session, pendingInputSessionIds, streamingSessionIds) : undefined;
  const isUnread = !!unreadId;
  // Never route away from a question. Mark as read still targets the reply,
  // while selection and archive keep the execution.
  const targetId = isPending ? session.id : unreadId ?? session.id;
  const { rowRef, onMouseEnter, onMouseLeave, closeNow } = useSessionRowHover(targetId);
  const dismissFlyout = useDismissRailFlyout();

  // Multi-select for bulk archive lives only on the canonical tree row;
  // the needs-review duplicate stays plain navigation so a session can't
  // present two checkboxes. Selection is off outside the rail's list (e.g.
  // Pinned), which keeps the row inert there.
  const { selectable, selected, toggle } = useRowSelection(session.id, { enabled: variant === 'tree' });

  // Activity, not outcome: this is the row's rank made visible. The unread
  // derivation above deliberately stays on `lastOutcomeEventAt`.
  const timestamp = session.lastActivityAt ?? session.lastOutcomeEventAt ?? session.startedAt;
  // This row stands for an execution (its primary chat). It's "active"
  // when the open view is its primary chat OR — in the tree — any sibling
  // chat of the same execution (tracked via activeExecutionId), so opening
  // a different chat from the in-execution history doesn't drop the
  // highlight onto nothing. needs-review rows stay strict (per-chat).
  const isActive =
    activeSessionId === session.id ||
    (variant === 'tree' &&
      !!session.executionId &&
      activeExecutionId === session.executionId);

  // Read receipt fires on navigate-away, not click-in (handled in
  // ExecutionView's cleanup). Clicking the row stays cheap and the
  // rail's buckets don't reshuffle out from under the user. In selection
  // mode the same click toggles the checkbox instead of navigating, so
  // the whole row is the hit target.
  const handleOpen = (e: { shiftKey: boolean; currentTarget: Element }) => {
    if (selectable) {
      toggle(e);
      return;
    }
    closeNow();
    dismissFlyout?.();
    setActiveView(executionView(targetId));
  };

  // Title by the execution (stable across its chats), falling back to the
  // primary chat's label for legacy executions that were never named.
  // Null on both until the first user message derives one — show a muted
  // placeholder until then so the row stays orientable.
  const label = session.execution?.label ?? session.label ?? 'Untitled';
  const labelIsPlaceholder = !(session.execution?.label ?? session.label);
  const isPinned = !!session.execution?.pinnedAt;

  // Hidden in selection mode: the row's only job then is to toggle, and a
  // per-row pin or menu would invite a one-off action that competes with
  // the batch one.
  const actions = !selectable && (
    <SessionRowActions
      sessionId={session.id}
      readSessionId={unreadId ?? session.id}
      executionId={session.executionId ?? null}
      workspaceId={session.workspaceId ?? null}
      isUnread={isUnread || isPending}
      isPinned={isPinned}
      archivable={inactive}
      label={label}
      onOpenWorkspaceSettings={onOpenWorkspaceSettings}
      onOpenLauncher={onOpenLauncher}
    />
  );

  return (
    <div
      ref={rowRef}
      onClick={handleOpen}
      // Suppress the hover preview while selecting — the user is scanning
      // checkboxes, not previewing transcripts, and a popped panel would
      // just cover the rows they're trying to tick.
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
        'relative w-full group flex gap-2 pr-1.5 rounded-md transition-[color,background-color,opacity] text-left cursor-pointer',
        // Compact: 32px, inset so the dot sits under the agent's icon.
        density === 'compact' ? 'items-center pl-4 h-8' : 'items-start pl-5 py-1',
        inactive && !isActive && !selected && 'opacity-60 hover:opacity-100',
        selectable
          // Shift-click ranges, so it mustn't select the text between.
          ? selected
            ? 'select-none bg-primary/10 text-foreground'
            : 'select-none text-muted-foreground hover:bg-muted/40 hover:text-foreground'
          : isActive
            ? variant === 'needs-review'
              // Needs-review variant defers the background fill to the
              // canonical tree row below; the accent comes from the
              // absolute bar below so the rounded corners stay clean
              // and the row's horizontal padding stays intact.
              ? 'text-foreground'
              : 'bg-secondary text-foreground'
            : 'text-muted-foreground hover:bg-muted/40 hover:text-foreground',
      )}
    >
      {/* Slim selection accent for the needs-review duplicate. Sits
          inside the row's rounded corners, transparent at rest,
          inherits the foreground color when active. Separate element
          (not a border) so it doesn't fight with rounded-md or eat
          into the row's left padding. */}
      {variant === 'needs-review' && (
        <span
          aria-hidden
          className={cn(
            'absolute left-1 top-1 bottom-1 w-[2px] rounded-full transition-colors',
            isActive ? 'bg-foreground' : 'bg-transparent',
          )}
        />
      )}
      {/* Pip centers against line 1 (the title), not the whole row —
          it reads with the label, and the metadata line below stays
          visually subordinate. In selection mode the pip is swapped for
          a checkbox in the same slot so nothing shifts. */}
      <span className="flex h-4 items-center flex-shrink-0">
        {selectable ? (
          <SelectionCheck checked={selected} />
        ) : (
          // Idle rows keep the branch glyph, so the row still parses as an
          // execution at rest.
          <StatusPip {...status} isUnread={isUnread} idle={<GitBranch size={10} className="flex-shrink-0 opacity-50" />} />
        )}
      </span>
      {density === 'compact' ? (
        <>
          {session.startedBy && session.startedBy.address !== groupAddress && <StartedMark startedBy={session.startedBy} />}
          <span
            className={cn(
              'flex-1 min-w-0 truncate text-[11px]',
              labelIsPlaceholder ? 'italic text-muted-foreground/70' : 'font-medium',
              isUnread && !labelIsPlaceholder && 'font-semibold text-foreground',
            )}
          >
            {label}
          </span>
          {/* Static tokens only, so nothing arrives late and moves. The
              actions take this slot on hover. */}
          <span className="flex flex-shrink-0 items-center">
            <span
              className={cn(
                'flex items-center gap-1.5 text-[9px] leading-none',
                !selectable && ROW_ACTIONS_GIVE_WAY,
              )}
            >
              {isPinned && !hidePinMarker && (
                <Pin size={9} className="text-muted-foreground/50 fill-current -rotate-45" aria-label="Pinned" />
              )}
              {session.location && !session.location.isHome && (
                <Tip label={`Runs on ${session.location.name}`}>
                  <span className="max-w-[5rem] truncate text-muted-foreground/60">
                    {session.location.name}
                  </span>
                </Tip>
              )}
              {inactive && <Moon size={9} className="text-muted-foreground/60" aria-label="Inactive" />}
              <span className="text-muted-foreground/60 tabular-nums">{formatCompactRelative(timestamp)}</span>
            </span>
            {actions}
          </span>
        </>
      ) : (
        // The actions end the row, beside both lines, so the title and the
        // metadata line truncate before them.
        <div className="flex-1 min-w-0 flex items-center">
          <div className="flex-1 min-w-0">
            <span className="flex min-w-0 items-center gap-1">
              {session.startedBy && session.startedBy.address !== groupAddress && <StartedMark startedBy={session.startedBy} />}
              <span
                className={cn(
                  'block min-w-0 flex-1 text-[11px] truncate',
                  labelIsPlaceholder ? 'italic text-muted-foreground/70' : 'font-medium',
                  isUnread && !labelIsPlaceholder && 'font-semibold text-foreground',
                )}
              >
                {label}
              </span>
            </span>
            {/* The status line its agent set (docs/chat-status-lines.md):
                what it did, or what it needs from you. Part of the row's
                data, so it never arrives late. */}
            <ChatStatusLine status={session.turnStatus} className="mt-0.5" />
            {/* Metadata line: the timestamp anchors it, then the workspace
                tag (Pinned and Unread), where it runs and, at its end, how
                much of your time an ask takes. */}
            <div className="flex items-center gap-1.5 mt-0.5 text-[9px] leading-none">
              {/* The checkbox has the dot's slot. A chat still working or
                  waiting on you is worth seeing before archiving it. */}
              {selectable && (isUnread || hasChatStatus(status)) && <StatusPip {...status} isUnread={isUnread} />}
              {isPinned && !hidePinMarker && (
                <Pin
                  size={9}
                  className="text-muted-foreground/50 fill-current flex-shrink-0 -rotate-45"
                  aria-label="Pinned"
                />
              )}
              {inactive && (
                <Moon size={9} className="text-muted-foreground/60 flex-shrink-0" aria-label="Inactive" />
              )}
              <Tip label={inactive ? `Inactive: no activity for ${formatCompactRelative(timestamp)}` : undefined}>
                <span
                  className="text-muted-foreground/60 flex-shrink-0"
                >
                  {formatCompactRelative(timestamp)}
                </span>
              </Tip>
              {showWorkspaceLabel && (
                <span className="text-muted-foreground/50 truncate">· {showWorkspaceLabel}</span>
              )}
              {/* Work away from the home says where (P3.1). The home's own stays quiet. */}
              {session.location && !session.location.isHome && (
                <Tip label={`Runs on ${session.location.name}`}>
                  <span className="text-muted-foreground/60 truncate">· {session.location.name}</span>
                </Tip>
              )}
              <ChatAskSize status={session.turnStatus} />
            </div>
          </div>
          {actions}
        </div>
      )}
    </div>
  );
}
