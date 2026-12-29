'use client';
import type { StartedFields } from '@/lib/sessions/started-by';
import { useLiveBackgroundTasks } from '@/hooks/use-live-background-tasks';
import { StartedFromLink, StartedFromMenuItem } from '@/components/workspaces/started-mark';
import { PopoverPrimitive } from '@/components/system/popover';
import { Switch } from '@/components/ui/switch';
import { ChoiceRow } from '@/components/system/choice-row';

import { MenuAction } from '@/components/system/menu-action';
import { InlineAction } from '@/components/system/inline-action';

import { StatusBadge } from '@/components/system/status-badge';

import { useViewportTier } from '@/hooks/use-viewport-tier';

import { Field } from '@/components/system/field';

import { Button } from '@/components/system/button';
import { IconButton } from '@/components/system/icon-button';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/system/tooltip';
import { useWorkNavigation } from '@/contexts/work-context';
import type { WorkspaceRecord } from '@/db/types';
import { useArchiveExecution } from '@/hooks/use-archive-execution';
import { useRunsOnSeveralDevices } from '@/hooks/use-devices';
import { useUpdateSession } from '@/hooks/use-execution';
import { useOpenablePr } from '@/hooks/use-execution-actions';
import { useOpener } from '@/hooks/use-opener';
import { useMarkSessionRead, useMarkSessionUnread, usePinSession, useUnpinSession } from '@/hooks/use-workspaces';
import type { ChatSessionWithExecution } from '@/lib/api/dto/records';
import { detectClientPlatform, revealLabel } from '@/lib/client/deep-links';
import { useDeviceLabelMode } from '@/lib/client/device-label-mode';
import { useOpenInPreferredEditor } from '@/lib/client/editor-preference';
import { useTranscriptDensity } from '@/lib/client/transcript-density';
import { locationLabel, preparedFolder } from '@/lib/executions/location';
import { sessionFolder } from '@/lib/folders/source';
import { harnessDefinition, isKnownHarnessId, resumeCommandForHarness } from '@/lib/harness/registry';
import { cn } from '@/lib/utils';
import { isSessionUnread } from '@/lib/utils/session-sort';
import { Archive, ArrowUpRight, Check, ChevronLeft, Copy, Eye, EyeOff, FolderOpen, Loader2, MoreHorizontal, Pin, PinOff, Rows3, SquareArrowOutUpRight, Zap } from 'lucide-react';

import { useCallback, useState } from 'react';
import { toast } from 'sonner';
import { PrSuggestionRows } from './pr-suggestion';
import { usePrSuggestions } from '@/hooks/use-pr-suggestions';
import { ExecutionActionBar } from './action-bar/execution-action-bar';
import { PullWatchChip } from './action-bar/pull-watch-chip';
import { ChatStatusText, useChatStatus } from './chat-status';
import { ChatTitleInput, TITLE_ON_ITS_WAY, useChatRename } from './chat-title-rename';
import { ExecutionTaskChips } from './execution-task-chips';
import { RestartMenuItem } from './restart-menu-item';
import { ResyncMenuItem } from './resync-menu-item';
import { LocationMenu, MoveActions } from './transfer/location-menu';
import { Tip } from '@/components/ui/tip';
import { CoordinationSettings } from '@/components/chat-ui/coordination/controls';
import { MobileChatSwitcher } from './mobile-chat-switcher';
import { AgentIcon } from '@/components/agents/agent-icon';
import { WorkbenchToggles } from './workbench/workbench-toggles';

interface ExecutionHeaderProps {
  session: ChatSessionWithExecution & StartedFields;
  workspace: WorkspaceRecord | undefined;
  /** Phone: the back button. (Desktop closes from the top bar and ⌘E.) */
  onClose: () => void;
  /** Live runtime state from this session's dedicated status stream. */
  isRunning: boolean;
  /** Authoritative active child/process state from this session's runtime stream. */
  hasBackgroundTasks: boolean;
  /** Desktop: the labeled Terminal and Tools toggles. */
  workbench?: {
    terminalOpen: boolean;
    onToggleTerminal: () => void;
    panelOpen: boolean;
    onTogglePanel: () => void;
    /** What the Tools toggle reopens, for its tooltip. */
    panelLabel: string;
  };
  /** Phone: opens the Tools sheet. */
  onOpenTools?: () => void;
  /** A small status dot for the phone's Tools button (the app is running, failed…). */
  toolsBadgeClass?: string | null;
  /** Phone chat switcher: starts a new chat on this execution's worktree. */
  onNewChat?: () => void;
  newChatPending?: boolean;
}

/**
 * The execution's header. It holds which chat this is, the Terminal and
 * Tools toggles, and where its code stands. Anything else has a home
 * elsewhere: a tool in the Tools list, a setting or suggestion in the ⋯
 * menu, when it finished under its last message.
 *
 * Desktop, left to right: the agent and title with the ⋯ menu right after
 * it, the status while something is happening, the labeled Terminal and
 * Tools toggles, and at the far right the code: Live, the device, the PR and
 * the git chip (colored by state, with the one next step).
 *
 * When it's tight, parts give way in this order and nothing overlaps: the
 * shortcut badges, the review badge and "behind" note, the agent's name,
 * the toggle labels, then Live's word. The status folds and the title shortens in
 * between, and the menu and the git chip never do.
 *
 * Phone: back, the title with the status under it, a Tools button that
 * opens the tools sheet, and the menu. The git chip gets its own row below.
 */
export function ExecutionHeader({
  session,
  workspace,
  onClose,
  isRunning,
  hasBackgroundTasks,
  workbench,
  onOpenTools,
  toolsBadgeClass,
  onNewChat,
  newChatPending,
}: ExecutionHeaderProps) {
  const tier = useViewportTier();
  const isPhone = tier === 'phone';
  const { openAgent } = useWorkNavigation();
  const prSuggestions = usePrSuggestions(session, !!workspace?.isGit);
  const { archive } = useArchiveExecution();
  const markRead = useMarkSessionRead();
  const markUnread = useMarkSessionUnread();
  const pin = usePinSession();
  const unpin = useUnpinSession();

  // Click the title to rename it in place (chat-title-rename.tsx).
  const rename = useChatRename(session, { isRunning, isSettingUp: !!workspace?.isGit && !preparedFolder(session) });
  const displayLabel = rename.label;

  const isArchived = session.status === 'archived';
  // Which device it runs on, by name (P3.1): the exception only. Work on
  // the home is unlabeled unless this browser asked to always show it.
  const severalDevices = useRunsOnSeveralDevices();
  const { mode: labelMode } = useDeviceLabelMode();
  const where = locationLabel(session, severalDevices, labelMode);
  // The chip opens the moves this screen can make (P4.2).
  const locationChip = where ? <LocationMenu session={session} workspace={workspace} name={where} /> : null;

  // The chat's status in words, while there's something to say. When it
  // finished is under its last message. The bar is the whole chat's, beside
  // its title, so where the tab strip shows it says only what's true for every
  // tab (setting up, its computer away). Working, waiting on you and
  // background tasks belong to one tab, and that tab says them
  // (execution-chat-tabs.tsx). A phone has no tab strip and keeps them here.
  const tabsShow = !isPhone && !!session.executionId;
  const { subagents: runningSubagents } = useLiveBackgroundTasks(session.id);
  const chatStatus = useChatStatus({ session, workspace, isRunning, hasBackgroundTasks, waitingOnSubagents: runningSubagents.length });
  const statusEl = chatStatus.quiet || (tabsShow && chatStatus.tabOnly) ? null
    : <ChatStatusText status={chatStatus} fold={tier === 'desktop'} className={isPhone ? 'text-[11px]' : undefined} />;

  const handleArchive = () => {
    void archive({
      id: session.id,
      executionId: session.executionId,
      workspaceId: session.workspaceId,
      label: displayLabel,
    });
  };

  const labelElement = rename.editing ? (
    <ChatTitleInput rename={rename} className="flex-1" />
  ) : null;

  const archiveMenuItem = !isArchived && (
    <MenuAction density="compact" tone="error"
      onClick={handleArchive}
      className="w-full flex items-center gap-2"
    >
      <Archive size={11} />
      Archive chat
    </MenuAction>
  );

  // Read-state toggle for the session menu — the same affordance the rail
  // rows expose, brought inside the execution view (and, since this header
  // is the mobile chrome too, onto mobile). `isSessionUnread` is the shared
  // rule (later of outcome event / unread marker vs the read receipt); the
  // running guard is the overlay the rail applies via bucket priority so a
  // live session is never flagged "unread".
  const isUnread = !isRunning && isSessionUnread(session);

  const readStateMenuItem = isUnread ? (
    <MenuAction density="compact"
      onClick={() => markRead.mutate(session.id)}
      className="w-full flex items-center gap-2"
    >
      <Eye size={12} />
      Mark as read
    </MenuAction>
  ) : (
    <MenuAction density="compact"
      onClick={() => markUnread.mutate(session.id)}
      className="w-full flex items-center gap-2"
    >
      <EyeOff size={12} />
      Mark as unread
    </MenuAction>
  );

  // Pin toggle — the same rail affordance, reachable from inside the open
  // execution. Hidden for archived sessions (only active executions live in
  // the rail, and archiving clears the pin anyway). Requires an execution to
  // pin against.
  const isPinned = !!session.execution?.pinnedAt;
  const pinMenuItem = !isArchived && session.executionId ? (
    isPinned ? (
      <MenuAction density="compact"
        onClick={() => unpin.mutate(session.id)}
        className="w-full flex items-center gap-2"
      >
        <PinOff size={12} />
        Unpin from rail
      </MenuAction>
    ) : (
      <MenuAction density="compact"
        onClick={() => pin.mutate(session.id)}
        className="w-full flex items-center gap-2"
      >
        <Pin size={12} />
        Pin to rail
      </MenuAction>
    )
  ) : null;

  // Its folder wherever it runs, opened on that device for a browser there (P3.5).
  const openFolder = preparedFolder(session);
  const worktreeLinks = openFolder ? <WorktreeDeepLinks sessionId={session.id} worktreePath={openFolder} /> : null;

  // Detect Live mode: git workspace whose session points at the
  // workspace's own cwd instead of a per-session worktree. Non-git
  // workspaces also run in cwd by default but that's not "Live mode"
  // — the badge is specifically for "you opted into shared state on a
  // git workspace."
  const isLive =
    !!workspace?.isGit && !!session.worktreePath && session.worktreePath === workspace.cwd;
  const liveBadge = isLive ? <LiveBadge branch={session.branchName} /> : null;
  const providerResumeCommand = session.externalSessionId
    ? resumeCommandForHarness(session.harness, session.externalSessionId)
    : null;
  // The git chip also mounts for a linked PR alone (no worktree, archived,
  // non-git), where it shows just the PR link.
  const showGit =
    (!!workspace?.isGit && (!!preparedFolder(session) || !!session.setupError)) || session.prNumber != null;

  // One menu for passive details and meta actions, shared by both layouts.
  const menu = (align: 'start' | 'end', iconSize: number) => (
    <PopoverPrimitive.Root>
      <PopoverPrimitive.Trigger asChild>

          <IconButton
            type="button"
            label="Chat menu"
            tooltip="Chat menu"
            variant="ghost"
            size={iconSize === 16 ? "touch" : "sm"}
          >
            <MoreHorizontal size={iconSize} />
          </IconButton>

      </PopoverPrimitive.Trigger>
      <PopoverPrimitive.Portal>
        <PopoverPrimitive.Content padding="none"
          side="bottom"
          align={align}
          sideOffset={6}
          collisionPadding={12}
          className="z-50 max-h-[min(80vh,640px)] w-[min(22rem,calc(100vw-1.5rem))] overflow-y-auto pointer-events-auto outline-none"
        >
          <div className="p-1">
            {readStateMenuItem}
            {pinMenuItem}
            <MenuAction density="compact"
              type="button"
              disabled={rename.locked}
              onClick={rename.begin}
              className="w-full flex items-center gap-2"
            >
              <Pencil12 />
              Rename
            </MenuAction>
            <DensityMenuItem />
            {/* Up with the actions, not below the details block, where the
                menu's height cap used to push it out of sight. */}
            {archiveMenuItem}
          </div>

          {session.startedBy && <div className="border-t border-border p-1"><PopoverPrimitive.Close asChild><StartedFromMenuItem startedBy={session.startedBy} /></PopoverPrimitive.Close></div>}

          <details className="border-t border-border p-3 text-xs"><summary className="cursor-pointer font-medium">Chat collaboration</summary><div className="pt-3"><CoordinationSettings sessionId={session.id} /></div></details>

          {/* The links render nothing on a screen that can't open the folder
              (a browser on another device), so the section's divider and
              padding go with them rather than leaving an empty bar. */}
          {worktreeLinks && <div className="border-t border-border p-1.5 empty:hidden">{worktreeLinks}</div>}

          {/* With no device chip, moving it lives here (P4.2). */}
          {!locationChip && <MoveActionsSection session={session} workspace={workspace} />}

          <div className="h-px bg-border" />
          <div className="space-y-2 p-2">
            {prSuggestions.prs.length > 0 && (
              <div className="px-1">
                <div className="pb-1 text-[11px] leading-[1.4] font-medium text-muted-foreground/70">Mentioned in this chat</div>
                <PrSuggestionRows prs={prSuggestions.prs} onLink={prSuggestions.link} onDismiss={prSuggestions.dismiss} pending={prSuggestions.pending} error={prSuggestions.error} />
              </div>
            )}
            <LinkPrSection session={session} />
          </div>

          <div className="h-px bg-border" />
          <div className="p-1"><RestartMenuItem sessionId={session.id} /></div>
          <div className="p-1 pt-0"><ResyncMenuItem sessionId={session.id} imported={session.surfaceKind === 'imported_agent'} /></div>

          <div className="h-px bg-border" />
          <div className="p-3 space-y-2.5 text-[12px]">
            <DetailRow label="Agent" value={workspace?.name ?? '-'} valueClass="font-medium text-foreground" />
            {session.location && (
              <DetailRow label="Device" value={session.location.name} valueClass="text-foreground" />
            )}
            {workspace?.baseBranch && (
              <DetailRow label="Base" value={workspace.baseBranch} valueClass="font-mono text-foreground" />
            )}
            {session.branchName && (
              <DetailRow label="Branch" value={session.branchName} valueClass="font-mono text-foreground break-all" />
            )}
            {session.baseSha && (
              <DetailRow label="Base sha" value={`@${session.baseSha.slice(0, 7)}`} valueClass="font-mono text-foreground" />
            )}
            <DetailRow label="Status" value={chatStatus.label} valueClass="text-foreground" />
            <CopyableDetailRow label="Chat" value={session.id} copyLabel="chat ID" />
            {session.executionId && (
              // The chat tabs that share this folder, branch and terminal.
              // Code calls it the execution, people know it as a workstream.
              <CopyableDetailRow label="Workstream" value={session.executionId} copyLabel="workstream ID" />
            )}
            {session.externalSessionId && (
              <>
                <CopyableDetailRow
                  label={resumeIdLabel(session.harness)}
                  value={session.externalSessionId}
                  copyLabel={resumeIdLabel(session.harness)}
                />
                {providerResumeCommand && (
                  <CopyableDetailRow label="Resume" value={providerResumeCommand} copyLabel="resume command" />
                )}
              </>
            )}
            {preparedFolder(session) && (
              <DetailRow label="Path" value={preparedFolder(session)!} valueClass="font-mono text-[11px] text-foreground/80 break-all" />
            )}
            {session.startedAt && (
              <DetailRow label="Started" value={new Date(session.startedAt).toLocaleString()} valueClass="text-foreground/85" />
            )}
            {session.prNumber != null && (
              <DetailRow label="Linked PR" value={`#${session.prNumber}`} valueClass="font-mono text-foreground" />
            )}
          </div>
        </PopoverPrimitive.Content>
      </PopoverPrimitive.Portal>
    </PopoverPrimitive.Root>
  );

  return (
    <div className="flex-shrink-0 border-b border-border bg-background">
      {/* ─── Phone / tablet header (under lg) ────────────────────────── */}
      <div className={cn('lg:hidden flex items-center gap-1 px-2', isPhone ? 'py-1.5 min-h-[52px]' : 'py-2')}>
        <IconButton
          onClick={onClose}
          label="Back"
          variant="ghost"
          size="touch"
          className="-ml-1"
        >
          <ChevronLeft size={20} />
        </IconButton>

        <div className="flex-1 min-w-0">
          {isPhone && session.executionId ? (
            <>
              <MobileChatSwitcher
                sessionId={session.id}
                executionId={session.executionId}
                title={rename.title}
                // Gives way to a status: the line has room for one, and the icon says which agent.
                agentName={statusEl ? null : workspace?.name}
                meta={(statusEl || liveBadge || locationChip) && <>
                  {statusEl}
                  {liveBadge}
                  {locationChip}
                </>}
                agentIcon={workspace && <AgentIcon workspace={workspace} size="sm" />}
                onNewChat={onNewChat}
                newChatPending={newChatPending}
                renameInput={labelElement}
              />
            </>
          ) : (
            <>
              <div className="flex items-center gap-1.5 min-w-0">
                {workspace && <AgentIcon workspace={workspace} size="sm" />}
                {session.startedBy && <StartedFromLink startedBy={session.startedBy} className="-mx-1" />}
                {labelElement ?? (
                  <Tip label={rename.locked ? TITLE_ON_ITS_WAY : 'Rename'}>
                    <InlineAction purpose="heading"
                      type="button"
                      aria-disabled={rename.locked || undefined}
                      dimmed={rename.title.kind === 'standIn'}
                      onClick={rename.begin}
                      className={cn('truncate text-left cursor-text', rename.title.kind === 'untitled' && 'italic')}
                    >
                      {rename.title.text}
                    </InlineAction>
                  </Tip>
                )}
              </div>
              <div className="flex items-center gap-1.5 min-w-0 overflow-hidden pl-0.5 empty:hidden">
                {statusEl}
                {liveBadge}
                {locationChip}
              </div>
            </>
          )}
        </div>

        {onOpenTools && (
          <Button
            type="button"
            onClick={onOpenTools}
            variant="secondary"
            size={isPhone ? 'md' : 'touch'}
            className="relative flex flex-shrink-0 items-center gap-1.5"
          >
            Tools
            {toolsBadgeClass && <span aria-hidden className={cn('h-1.5 w-1.5 rounded-full', toolsBadgeClass)} />}
          </Button>
        )}
        {menu('end', 16)}
      </div>

      {/* ─── Desktop header (lg+) ────────────────────────────── */}
      <div data-slot="chat-bar" className="hidden lg:flex items-center gap-2 px-3 h-11 min-w-0">
        <div className="flex items-center gap-1.5 text-[12.5px] text-muted-foreground/80 min-w-0">
          {/* Breadcrumb: the agent opens its view, the way back up from
              the workbench to the oversight surface. */}
          {workspace ? (
            <Tip label={workspace.name} onlyWhenTextHidden>
              <Button
                type="button"
                onClick={() => openAgent(workspace.id)}
                // The name folds away in a narrow pane, leaving the icon.
                aria-label={workspace.name}
                variant="secondary"
                size="sm"
                className="flex items-center gap-1.5 min-w-0 flex-shrink-0 -mx-0.5"
              >
                <AgentIcon workspace={workspace} size="xs" />
                <span className="font-medium truncate max-w-[14rem] @max-[1000px]/exec:hidden">{workspace.name}</span>
              </Button>
            </Tip>
          ) : (
            <span className="font-medium truncate">Agent</span>
          )}
          <span className="text-muted-foreground/40 flex-shrink-0 @max-[760px]/exec:hidden" aria-hidden>›</span>
          {/* A chat another chat started, and the way back to it (docs/started-chats.md). */}
          {session.startedBy && <StartedFromLink startedBy={session.startedBy} className="-mx-1 @max-[760px]/exec:hidden" />}
          {labelElement ?? (
            <Tip label={rename.locked ? TITLE_ON_ITS_WAY : 'Rename'}>
              <InlineAction purpose="label"
                type="button"
                aria-disabled={rename.locked || undefined}
                dimmed={rename.title.kind === 'standIn'}
                onClick={rename.begin}
                className={cn('truncate text-left min-w-14 cursor-text', rename.title.kind === 'untitled' && 'italic')}
              >
                {rename.title.text}
              </InlineAction>
            </Tip>
          )}
          {/* Right after the title, so it's the chat's own menu and nothing can cover it. */}
          {menu('start', 14)}
        </div>

        {/* Folds to its dot before the title gives anything up. */}
        {statusEl && <div className="flex min-w-2 shrink-[100] items-center">{statusEl}</div>}

        <span className="flex-1" />

        {workbench && (
          <WorkbenchToggles
            terminal={{ open: workbench.terminalOpen, onToggle: workbench.onToggleTerminal }}
            tools={{ open: workbench.panelOpen, onToggle: workbench.onTogglePanel, showLabel: workbench.panelLabel }}
            fold={{ label: '@max-[860px]/exec:hidden', kbd: '@max-[1200px]/exec:hidden' }}
          />
        )}

        {/* Where the code stands: Live and the device beside the PR and the
            git chip they qualify. Hidden with its divider when there's none,
            since the chip renders nothing in some states (a clean worktree
            with no branch commits yet). */}
        <div
          data-slot="chat-code"
          className="flex flex-shrink-0 items-center gap-2 empty:hidden before:mx-1 before:h-5 before:w-px before:flex-shrink-0 before:bg-border before:content-['']"
        >
          {liveBadge}
          {locationChip}
          {workspace && (showGit ? <ExecutionActionBar session={session} workspace={workspace} fit /> : <PullWatchChip sessionId={session.id} />)}
        </div>
      </div>
      {/* What this workstream is working — one task or several. On phones this lives on the status pill shelf. */}
      {session.executionId && <div className="hidden md:block empty:hidden"><ExecutionTaskChips executionId={session.executionId} /></div>}
    </div>
  );
}

function Pencil12() {
  return (
    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z" />
    </svg>
  );
}

/**
 * Transcript density (condensed ↔ full feed), as a menu toggle. Persists
 * via the shared `useTranscriptDensity` preference, so it stays in sync
 * with the Settings control and across tabs.
 */
function DensityMenuItem() {
  const { density, toggle } = useTranscriptDensity();
  const condensed = density === 'condensed';
  return (
    <ChoiceRow asChild surface="plain" density="compact"><label className="flex w-full items-center gap-2">
      <Rows3 size={12} />
      <span className="flex-1">Condensed transcript</span>
      <Switch checked={condensed} onCheckedChange={toggle} aria-label="Condensed transcript" size="sm" />
    </label></ChoiceRow>
  );
}

/**
 * Amber "LIVE" pill — surfaces "this session is running in the
 * workspace folder on the current branch, no worktree isolation." Same
 * detection logic as the dispatcher's `liveMode` flag: git workspace
 * whose session.worktreePath matches workspace.cwd. Tooltip explains
 * the consequences for users who land on a Live session without
 * remembering they started one.
 */
function LiveBadge({ branch }: { branch: string | null }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <StatusBadge tone={"warning"}
          className={cn("inline-flex flex-shrink-0 items-center gap-1", "cursor-default")}
        >
          <Zap size={9} aria-hidden />
          <span className="@max-[760px]/exec:sr-only">Live</span>
        </StatusBadge>
      </TooltipTrigger>
      <TooltipContent side="bottom" sideOffset={4}>
        <div className="space-y-1 max-w-[260px]">
          <div className="font-semibold">Live session</div>
          <div className="text-[11px] opacity-90 leading-snug">
            Editing the agent&apos;s own folder directly on{' '}
            {branch ? (
              <span className="font-mono">{branch}</span>
            ) : (
              'the current branch'
            )}
            . No worktree isolation, commits land on that branch.
          </div>
        </div>
      </TooltipContent>
    </Tooltip>
  );
}

/**
 * "Reveal in Finder" / "Open in editor" links scoped to the worktree
 * root, opened on the device it's on for a browser there (P3.5).
 * Moving the work to another device goes through the location menu.
 */
function WorktreeDeepLinks({ sessionId, worktreePath }: { sessionId: string; worktreePath: string }) {
  const { opener } = useOpener(sessionFolder(sessionId), worktreePath);
  const { label, openInEditor } = useOpenInPreferredEditor(opener);
  const [revealing, setRevealing] = useState(false);
  const [opening, setOpening] = useState(false);

  const handleReveal = useCallback(async () => {
    if (revealing) return;
    setRevealing(true);
    try {
      if (!opener) return;
      const res = await opener.open(worktreePath, 'finder');
      if (!res.ok) toast.error(res.message ?? "Couldn't open the folder");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to open the folder');
    } finally {
      setRevealing(false);
    }
  }, [opener, worktreePath, revealing]);

  const handleOpenInEditor = useCallback(async () => {
    if (opening) return;
    setOpening(true);
    try {
      const res = await openInEditor(worktreePath);
      if (!res.ok) {
        toast.error(
          res.reason === 'not_installed'
            ? `${label} isn't installed or its CLI isn't on PATH`
            : (res.message ?? `Couldn't open in ${label}`),
        );
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : `Failed to open in ${label}`);
    } finally {
      setOpening(false);
    }
  }, [worktreePath, opening, openInEditor, label]);

  if (!opener) return null;

  const platform = detectClientPlatform();

  return (
    <div className="space-y-0.5">
      <MenuAction density="compact"
        type="button"
        onClick={handleReveal}
        disabled={revealing}
        className="w-full flex items-center gap-2"
      >
        {revealing ? <Loader2 size={12} className="animate-spin" /> : <FolderOpen size={12} />}
        {revealLabel(platform)}
      </MenuAction>
      <MenuAction density="compact"
        type="button"
        onClick={handleOpenInEditor}
        disabled={opening}
        className="w-full flex items-center gap-2"
      >
        {opening ? <Loader2 size={12} className="animate-spin" /> : <SquareArrowOutUpRight size={12} />}
        Open in {label}
      </MenuAction>
    </div>
  );
}

function DetailRow({
  label,
  value,
  valueClass,
}: {
  label: string;
  value: string;
  valueClass?: string;
}) {
  return (
    <div className="flex items-baseline gap-3">
      <span className="text-[10px] text-muted-foreground/70 w-20 flex-shrink-0">
        {label}
      </span>
      <span className={cn('flex-1 min-w-0 text-[12px]', valueClass)}>{value}</span>
    </div>
  );
}

/**
 * Detail row whose value is click-to-copy. Used for surfacing the
 * chat ID (the session), workstream ID (the execution), harness-side
 * session ID, and resume command. Visible only when bound, so optional
 * rows stay out of the way for fresh sessions.
 */
function CopyableDetailRow({
  label,
  value,
  copyLabel,
}: {
  label: string;
  value: string;
  copyLabel: string;
}) {
  const [copied, setCopied] = useState(false);
  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      toast.success(`Copied ${copyLabel}`);
      setTimeout(() => setCopied(false), 1200);
    } catch {
      toast.error('Copy failed');
    }
  };
  return (
    <div className="flex items-baseline gap-3">
      <span className="text-[10px] text-muted-foreground/70 w-20 flex-shrink-0">
        {label}
      </span>
      <Tip label={`Copy ${copyLabel}`}>
        <InlineAction code
          type="button"
          onClick={handleCopy}
          className={cn("group flex flex-1 min-w-0 items-center gap-1.5 text-left", "", "-mx-1")}
        >
          <span className="flex-1 min-w-0 truncate">{value}</span>
          {copied ? (
            <Check size={11} className="flex-shrink-0 text-emerald-500" />
          ) : (
            <Copy size={11} className="flex-shrink-0 text-muted-foreground/60 group-hover:text-muted-foreground" />
          )}
        </InlineAction>
      </Tip>
    </div>
  );
}

function resumeIdLabel(harness: string | null): string {
  return isKnownHarnessId(harness) ? `${harnessDefinition(harness).name} ID` : 'Resume ID';
}

interface LinkPrSectionProps {
  session: ChatSessionWithExecution;
}

/**
 * "Link this session to a PR by number/URL." Used when the PR's head
 * branch doesn't match the session's `branchName` — e.g. the PR was
 * opened from a fork, or the branch was renamed. The route prefers
 * the explicit link when set; clearing it falls back to branch match.
 */
function LinkPrSection({ session }: LinkPrSectionProps) {
  const compactFieldSize = useViewportTier() === 'phone' ? 'touch' : 'sm';

  const sessionId = session.id;
  const linkedNumber = session.prNumber ?? null;
  const openablePr = useOpenablePr(session);
  const [input, setInput] = useState('');
  const [error, setError] = useState<string | null>(null);
  const update = useUpdateSession();

  const handleLink = () => {
    const parsed = parsePrInput(input);
    if (!parsed) {
      setError('Paste a PR number or URL (e.g. 402 or https://github.com/owner/repo/pull/402).');
      return;
    }
    setError(null);
    update.mutate(
      { id: sessionId, prNumber: parsed },
      {
        onSuccess: () => setInput(''),
        onError: (err) => setError(err instanceof Error ? err.message : String(err)),
      },
    );
  };

  const handleUnlink = () => {
    setError(null);
    update.mutate({ id: sessionId, prNumber: null });
  };

  return (
    <div className="space-y-1.5">
      <div className="px-1 text-[11px] leading-[1.4] font-medium text-muted-foreground/70">
        Link PR
      </div>
      {linkedNumber != null ? (
        <div className="flex items-center justify-between gap-2 px-1 text-[12px]">
          <span className="text-foreground">
            Linked to{' '}
            {openablePr?.number === linkedNumber ? (
              <Tip label={`Open PR #${linkedNumber} on GitHub`}>
                <a
                  href={openablePr.url}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-0.5 font-mono underline-offset-2 hover:underline"
                >
                  #{linkedNumber}
                  <ArrowUpRight size={11} className="opacity-70" />
                </a>
              </Tip>
            ) : (
              <span className="font-mono">#{linkedNumber}</span>
            )}
          </span>
          <Button
            type="button"
            onClick={handleUnlink}
            disabled={update.isPending}
            variant="ghost"
            size="sm"
          >
            Unlink
          </Button>
        </div>
      ) : (
        <div className="flex items-center gap-1.5">
          <Field
            type="text"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                handleLink();
              }
            }}
            placeholder="PR number or URL"
            className="flex-1 min-w-0"
            aria-label={'PR number or URL'}
            size={compactFieldSize}
          />
          <Button
            type="button"
            onClick={handleLink}
            disabled={!input.trim() || update.isPending}
            variant="secondary"
            size="sm"
          >
            Link
          </Button>
        </div>
      )}
      {error && (
        <div className="px-1 text-[10.5px] text-destructive">{error}</div>
      )}
    </div>
  );
}

function parsePrInput(raw: string): number | null {
  const s = raw.trim();
  if (!s) return null;
  // Strip a leading `#` so "#402" works.
  const cleaned = s.replace(/^#/, '');
  // Plain integer.
  if (/^\d+$/.test(cleaned)) {
    const n = parseInt(cleaned, 10);
    return Number.isFinite(n) && n > 0 ? n : null;
  }
  // URL form: github.com/owner/repo/pull/<number>
  const m = s.match(/\/pull\/(\d+)(?:[/?#]|$)/);
  if (m) {
    const n = parseInt(m[1], 10);
    return Number.isFinite(n) && n > 0 ? n : null;
  }
  return null;
}

/** The moves from the … menu, divided off, or nothing when there are none. */
function MoveActionsSection({ session, workspace }: { session: ChatSessionWithExecution; workspace: WorkspaceRecord | null | undefined }) {
  if (!session.location || !workspace?.isGit) return null;
  return (
    <div className="border-t border-border p-1 empty:hidden">
      <MoveActions session={session} workspace={workspace} />
    </div>
  );
}
