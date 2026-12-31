'use client';
import { InlineAction } from '@/components/system/inline-action';

import { StatusBadge } from '@/components/system/status-badge';

import { IconButton } from '@/components/system/icon-button';
import { useMemo, useRef } from 'react';
import { ArrowUpRight, ChevronRight, Plus } from 'lucide-react';
import { useSortable } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { useDashboard } from '@/contexts/dashboard-context';
import { useUpdateWorkspace, useWorkspaceSessions, useRailSessions } from '@/hooks/use-workspaces';
import { useAgentViewMode } from '@/lib/client/agent-view-mode';
import { sortSessionsHotnessDesc } from '@/lib/utils/session-sort';
import { chatCounts } from '@/lib/sessions/chat-rollup';
import { cn } from '@/lib/utils';
import { hot } from '@/lib/_debug/hot-path';
import type { WorkspaceWithCounts } from '@/db/types';
import { SessionRow } from './session-row';
import { GroupedSessionList } from './started-group';
import { InactiveFold } from './inactive-fold';
import { useInactivity } from '@/hooks/use-inactivity';
import { useOpenChatAgentId } from '@/hooks/use-open-chat-agent';
import { useFoldShown } from '@/lib/client/rail-fold';
import { Tip } from '@/components/ui/tip';
import { AgentIcon } from '@/components/agents/agent-icon';
import { AgentChatsFlyout } from './agent-chats-flyout';
import { agentView } from '@/lib/client/active-view';
import { opensInWindow } from '@/lib/client/open-window';

interface WorkspaceRowProps {
  workspace: WorkspaceWithCounts;
  /** Open the agent's setup (its view, on the Setup tab), from a session row's menu. */
  onOpenSettings: (id: string) => void;
  /** Express lane — start immediately on remembered settings (shift-click). */
  onCreateExecution: (id: string) => void;
  /** Open the launcher seeded with this workspace. */
  onOpenLauncher: (id: string) => void;
  /** How many of its chats need you, where Board says so. Without it, the row counts for itself. */
  asks?: number;
}

/**
 * One agent (a workspace) in the left nav. The whole header is the drag
 * handle — dnd-kit's distance-activation constraint means a quick click
 * still fires, only deliberate drag motion reorders.
 *
 * Clicking the name opens the agent's view, or folds its list when the
 * trial preference says so (`agent-view-mode.ts`). The icon area swaps on
 * hover: agent icon (image / emoji / area fallback / folder default) by
 * default, the fold chevron when the pointer is over the row, and the
 * chevron always folds. The icon and name open no tooltip on hover, as in
 * the agents-first row. The ↗ and + actions keep theirs.
 *
 * The agent you're in is marked, as in the agents-first row: selected when
 * its page is open, or when one of its chats is and that chat's row isn't
 * showing. Its name says so with `aria-current`.
 *
 * Aggregates work off the row's pre-counted candidates plus the runtime
 * streaming map: any child currently piping live stdio outranks "needs
 * review" in the badge, and is subtracted from the review count so we
 * don't double-surface a session.
 */
export function WorkspaceRow({
  workspace,
  onOpenSettings,
  onCreateExecution,
  onOpenLauncher,
  asks,
}: WorkspaceRowProps) {
  const { streamingSessionIds, pendingInputSessionIds, activeView, activeSessionId, activeExecutionId, openAgent } =
    useDashboard();
  const { opensView } = useAgentViewMode();
  const isActive = activeView.kind === 'agent' && activeView.id === workspace.id;
  const updateWs = useUpdateWorkspace();
  const expanded = !workspace.collapsed;
  const header = useRef<HTMLDivElement>(null);
  // Child rows are sourced from the shared rail query below, not a per-workspace
  // `/sessions` fetch. `listRailSessions` is `listWorkspaceExecutions` scoped
  // wider (same joins, same primary-chat dedup, same order), and the rail is
  // already loaded here for the header counts, so filtering it by workspace
  // reproduces the per-workspace list with zero extra requests — instead of one
  // `/workspaces/:id/sessions` call per expanded workspace.
  //
  // Left wired but idle (passed null) rather than removed, so reverting is a
  // two-line change: capture `const { data: sessions } = useWorkspaceSessions(
  // expanded ? workspace.id : null)` here, and source `childSessions` from
  // `sessions` again below.
  useWorkspaceSessions(null);
  const { data: railData } = useRailSessions();
  const { isInactive, partition } = useInactivity();

  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: workspace.id,
  });

  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
  };

  // Re-sort children client-side so the hottest row stays at the top
  // regardless of the API's stored order. Uses the same hotness key as
  // the header's status pills so the two surfaces agree on ordering. Rows are the
  // rail's, filtered to this workspace's active sessions (see the note above).
  const childSessions = useMemo(
    () =>
      sortSessionsHotnessDesc(
        (railData?.sessions ?? []).filter(
          (s) => s.workspaceId === workspace.id && s.status === 'active',
        ),
      ),
    [railData?.sessions, workspace.id],
  );
  // Idle executions fold to the foot of the list (src/lib/sessions/inactive.ts).
  const { active: activeChildren, inactive: inactiveChildren } = useMemo(
    () => partition(childSessions),
    [partition, childSessions],
  );

  // Per-state counts for the header dots. Computed off the rail data
  // (cross-workspace, always loaded) so the indicators are accurate
  // whether the workspace is expanded or collapsed. Each chat counts once,
  // by what its tabs most need from you, as the header's pills count it
  // (chat-rollup.ts), so the totals never double-count.
  const counts = useMemo(() => {
    hot('memo WorkspaceRow.counts');
    return chatCounts(childSessions, pendingInputSessionIds, streamingSessionIds, isInactive);
  }, [childSessions, streamingSessionIds, pendingInputSessionIds, isInactive]);
  // `attention` rolls unread + needs-approval into one amber count — they
  // share the same urgency color across the app (NeedsReviewSection
  // header, the header's pills, here), so rendering them as two identical
  // amber pills would just look like a duplicate. The header's pills
  // still separate them into distinct buckets for triage.
  // With Home's three tabs it's Board's own count (docs/home-tabs.md).
  const attentionCount = asks ?? counts.needs + counts.unread;
  const hasAnyCount = counts.working > 0 || attentionCount > 0;

  // Which agent you're in: its own page, or one of its chats whose row isn't
  // showing (its list folded, the chat folded with the inactive ones, or
  // archived). Where the chat's row shows, that row is the selection.
  const [inactiveShown] = useFoldShown(`inactive:agent:${workspace.id}`);
  const holdsOpenChat = useOpenChatAgentId() === workspace.id;
  const isOpen = (s: (typeof childSessions)[number]) =>
    activeSessionId === s.id || (!!s.executionId && activeExecutionId === s.executionId);
  const listsOpen =
    expanded && (activeChildren.some(isOpen) || (inactiveShown && inactiveChildren.some(isOpen)));
  const current = isActive ? 'page' : holdsOpenChat && !listsOpen ? 'true' : undefined;

  const toggleCollapse = () => {
    updateWs.mutate({ id: workspace.id, collapsed: expanded });
  };
  const open = () => (opensView ? openAgent(workspace.id) : toggleCollapse());
  const chats = (
    <div className="space-y-0.5">
      <GroupedSessionList sessions={activeChildren} workspaceId={workspace.id} renderRow={(s, groupAddress) => (
        <SessionRow
          session={s}
          groupAddress={groupAddress}
          workspaceIsGit={workspace.isGit}
          onOpenWorkspaceSettings={onOpenSettings}
          onOpenLauncher={onOpenLauncher}
        />
      )} />
      <InactiveFold
        sectionId={`agent:${workspace.id}`}
        count={inactiveChildren.length}
        className="pl-8"
      >
        <GroupedSessionList sessions={inactiveChildren} workspaceId={workspace.id} renderRow={(s, groupAddress) => (
          <SessionRow
            session={s}
            groupAddress={groupAddress}
            workspaceIsGit={workspace.isGit}
            onOpenWorkspaceSettings={onOpenSettings}
            onOpenLauncher={onOpenLauncher}
            inactive
          />
        )} />
      </InactiveFold>
    </div>
  );

  return (
    <div ref={setNodeRef} data-agent-id={workspace.id} style={style} className={cn(isDragging && 'opacity-60')}>
      {/* Header — whole row is the drag handle (no icon needed).
          Inner action buttons stop pointerdown so clicking + or ⋮ never
          initiates a drag, even on slow clicks. */}
      <div
        ref={header}
        {...opensInWindow(agentView(workspace.id))}
        {...attributes}
        {...listeners}
        className={cn(
          'group flex items-center gap-1.5 px-1 py-1 rounded-md transition-colors cursor-grab active:cursor-grabbing select-none touch-none',
          current ? 'bg-secondary' : 'hover:bg-muted/40',
        )}
      >
        <div className="flex-1 flex items-center gap-1 min-w-0">
          {/* Icon swap on hover: emoji/image when idle, the fold chevron on hover. */}
          <IconButton
            onClick={toggleCollapse}
            label={expanded ? `Fold ${workspace.name}` : `Unfold ${workspace.name}`}
            variant="ghost"
            size="sm"
            focus="inside"
            className="relative flex items-center justify-center flex-shrink-0"
          >
            <span className="group-hover:hidden flex items-center justify-center">
              <AgentIcon workspace={workspace} size="sm" />
            </span>
            <ChevronRight
              size={13}
              className={cn(
                'hidden group-hover:block text-muted-foreground/80 transition-transform',
                expanded && 'rotate-90',
              )}
            />
          </IconButton>
          <AgentChatsFlyout
            name={workspace.name}
            enabled={!expanded && childSessions.length > 0 && !isDragging}
            hoverTarget={header}
            onClick={open}
            onNewChat={() => onOpenLauncher(workspace.id)}
            trigger={({ ref, onClick }) => (
              <InlineAction purpose="label"
                ref={ref}
                {...opensInWindow(agentView(workspace.id))}
                onClick={onClick}
                className="flex-1 min-w-0 text-left truncate"
                aria-current={current}
              >
                {workspace.name}
              </InlineAction>
            )}
          >
            {chats}
          </AgentChatsFlyout>
        </div>
        {/* Action buttons + status dots share the same horizontal slot.
            At rest the dots are visible and the buttons are invisible
            and non-interactive; on row hover the dots fade out and the
            buttons fade in. `pointer-events-none` on the buttons at
            rest keeps clicks under the dots from firing unseen actions. */}
        <div className="relative flex items-center gap-0.5">

            <IconButton
              {...opensInWindow(agentView(workspace.id))}
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                openAgent(workspace.id);
              }}
              label={`Open ${workspace.name}`}
              tooltip={`Open ${workspace.name}`}
              variant="ghost"
              size="sm"
              reveal
              focus="inside"
            >
              <ArrowUpRight size={13} />
            </IconButton>

            <IconButton
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                // Express lane: shift-click skips the modal and starts an
                // execution on this workspace's remembered settings, which
                // is what the bare ➕ used to do on every click.
                if (e.shiftKey) onCreateExecution(workspace.id);
                else onOpenLauncher(workspace.id);
              }}
              label="New chat"
              tooltip="New chat (shift-click to start one right away on the last settings)"
              variant="ghost"
              size="sm"
              reveal
              focus="inside"
            >
              <Plus size={13} />
            </IconButton>

          {hasAnyCount && (
            <div className="absolute inset-y-0 right-1 flex items-center gap-1 pointer-events-none group-hover:opacity-0 transition-opacity">
              {counts.working > 0 && <CountDot variant="working" count={counts.working} />}
              {attentionCount > 0 && <CountDot variant="attention" count={attentionCount} />}
            </div>
          )}
        </div>
      </div>

      {/* Sessions */}
      {expanded && (
        <div className="space-y-0.5 mt-0.5 mb-1">
          {childSessions.length === 0 ? (
            <div className="pl-5 py-1 text-[10px] italic text-muted-foreground/50">
              No chats yet
            </div>
          ) : (
            chats
          )}
        </div>
      )}
    </div>
  );
}

type CountVariant = 'working' | 'attention';

const COUNT_VARIANT_LABELS: Record<CountVariant, string> = {
  working: 'working',
  attention: 'needing attention',
};

/**
 * Tiny count pill rendered in the workspace header's status slot. One
 * pill per active state — working / awaiting approval / unread — with
 * the matching count inside. Hidden under the action buttons on row
 * hover so the buttons can take the slot back without layout shift.
 *
 * The same colors as the header's status pills, so a color means the
 * same thing wherever it appears.
 */
function CountDot({ variant, count }: { variant: CountVariant; count: number }) {
  return (
    <Tip label={`${count} ${COUNT_VARIANT_LABELS[variant]}`}>
      <StatusBadge tone={({working:"success",attention:"warning"} as const)[variant]} code
        className={cn("inline-flex items-center justify-center min-w-[14px]", "tabular-nums", variant === 'working' && "animate-pulse")}
        aria-label={`${count} ${COUNT_VARIANT_LABELS[variant]}`}
      >
        {count}
      </StatusBadge>
    </Tip>
  );
}
