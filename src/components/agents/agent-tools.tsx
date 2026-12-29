'use client';

import type { PrMentionItem } from '@/components/chat/editor/github-refs/types';
import { SegmentedRoot, SegmentedList, SegmentedPanel } from '@/components/system/segmented-control';

import { ReviewTool } from '@/components/code-review/review-tool';
import { useHomeStorageScope } from '@/components/home/home-context';
import { Button } from '@/components/system/button';
import { IconButton } from '@/components/system/icon-button';
import { useElementWidth } from '@/hooks/use-element-width';
import { useViewportTier } from '@/hooks/use-viewport-tier';
import { useState, type ReactNode } from 'react';
import { AppWindow, CornerDownRight, FolderTree, GitPullRequest, Globe, MessagesSquare, Settings2, X, type LucideIcon } from 'lucide-react';
import { useStartedSummary } from '@/hooks/use-started-chats';
import { StartedChatsView } from '@/components/executions/workbench/started-chats-view';
import type { WorkspaceRecord } from '@/db/types';
import type { AgentTab } from '@/types/dashboard';
import { cn } from '@/lib/utils';
import { AgentOverview } from './agent-overview';
import { AgentFiles } from './agent-files';
import { AgentPreview } from './agent-preview';
import { AgentSetup } from './agent-setup';
import type { AppDraftPart } from '@/lib/client/app-chat-intent';
import { BrowserView } from '@/components/browser/browser-view';

import { BesideFileTab, BesideFileView } from '@/components/chat-ui/artifacts/artifact-beside';
import { PanelWindowControls, panelTabClass } from '@/components/executions/workbench/panel-strip';
import { AgentBesideChat, BesideChatTabLabel } from './agent-beside-chat';

/**
 * The tools, in order: the panel's tabs, and the rows of the box shown while
 * it's closed. The terminal isn't one: it's the drawer across the bottom,
 * as in an execution (docs/agents-view-spec.md §10).
 */
/** The tabs to show: Started chats once the main chat has started one, or while it's the tab on screen. */
export function agentToolTabs(hasStarted: boolean, current: AgentTab, canReview: boolean) {
  return AGENT_TOOL_TABS.filter((t) => t.id === 'review' ? canReview : t.id !== 'started' || hasStarted || current === 'started');
}

export const AGENT_TOOL_TABS: ReadonlyArray<{ id: AgentTab; label: string; Icon: LucideIcon }> = [
  // Mostly the agent's chats, so it says so. The id stays: URLs and saved tabs use it.
  { id: 'overview', label: 'Chats', Icon: MessagesSquare },
  // The chats its main chat started (docs/started-chats.md). Shown once it has any.
  { id: 'started', label: 'Started chats', Icon: CornerDownRight },
  { id: 'files', label: 'Files', Icon: FolderTree },
  { id: 'preview', label: 'Preview', Icon: AppWindow },
  { id: 'browser', label: 'Browser', Icon: Globe },
  { id: 'review', label: 'Code review', Icon: GitPullRequest },
  { id: 'setup', label: 'Setup', Icon: Settings2 },
];

/** A chat open beside the main chat, as a tab in the tools (docs/agents-view-spec.md, "Chats beside the agent"). */
export interface BesideChatTab {
  id: string;
  /** Its tab is in front. */
  active: boolean;
  onShow: () => void;
  /** Put it away. The chat itself keeps going. */
  onClose: () => void;
  /** Show another chat in its place. */
  onOpenChat: (chatId: string) => void;
  onOpenFull: (chatId: string) => void;
}

/**
 * The agent view's tools panel beside the main chat, with the execution
 * view's strip (`WorkbenchPanel`): underlined tabs whose labels fold to icons
 * in a narrow panel, then expand and close at the right. Keyed by agent in
 * `AgentView`, so moving to another agent starts fresh. One pane at a time
 * has no panel: its tabs are in the header, over `AgentToolPanels`.
 *
 * A file or a chat opened from the main chat joins the strip after the
 * tools, in front until another tab is picked, with × to put it away.
 */
export function AgentTools({
  workspace,
  tab,
  onSelectTab,
  onAddToChat,
  onAddParts,
  file,
  chat,
  panel,
}: {
  workspace: WorkspaceRecord;
  tab: AgentTab;
  onSelectTab: (tab: AgentTab) => void;
  onAddToChat: (pull: PrMentionItem) => void;
  /** Something from the Browser, for the chat's message box. */
  onAddParts: (parts: AppDraftPart[]) => void;
  /** The file beside the main chat: its surface, whether its tab is in front, and how to bring it there. */
  file?: { host: string; active: boolean; onShow: () => void } | null;
  /** The chat beside the main chat. */
  chat?: BesideChatTab | null;
  /** Expand and close. */
  panel: { maximized: boolean; onToggleMaximize: () => void; onClose: () => void };
}) {
  const [measure, width] = useElementWidth<HTMLDivElement>();
  const tier = useViewportTier();
  const chatActive = !!chat?.active;
  const fileActive = !!file?.active && !chatActive;
  const toolActive = !fileActive && !chatActive;
  const started = useStartedSummary({ workspaceId: workspace.id });
  const tabs = agentToolTabs(started.count > 0, tab, !useHomeStorageScope());

  return (
    <SegmentedRoot asChild mode="tabs" value={toolActive ? tab : null} onChange={onSelectTab}>
      <div ref={measure} className="@container/panel flex h-full min-h-0 min-w-0 flex-col bg-background">
        <div
          className={cn(
            'flex flex-shrink-0 items-center gap-0.5 border-b border-border pl-1 pr-1.5',
            tier === 'phone' ? 'h-11' : 'h-9',
          )}
        >
          <SegmentedList
            ariaLabel="Agent tools"
            size={tier === 'phone' ? 'touch' : 'compact'}
            iconOnly={tier !== 'phone' && (width ?? 0) < 650}
            options={tabs.map((t) => ({
              value: t.id,
              label: t.label,
              icon: <t.Icon />,
              onDoubleClick: panel.onToggleMaximize,
            }))}
          />
          {/* Outside the tab list, which may hold only tabs: these two carry their ×. */}
          {file && (
            <BesideFileTab
              host={file.host}
              active={fileActive}
              onSelect={file.onShow}
              className={cn('gap-0.5', panelTabClass(fileActive))}
            />
          )}
          {chat && (
            <div className={cn('flex min-w-0 shrink items-center gap-0.5', panelTabClass(chatActive))}>
              <Button
                type="button"
                aria-pressed={chatActive}
                onClick={chat.onShow}
                variant="link"
                size="sm"
                className="flex min-w-0 items-center gap-1.5 self-stretch justify-start"
              >
                <BesideChatTabLabel chatId={chat.id} />
              </Button>

              <IconButton
                type="button"
                onClick={chat.onClose}
                label="Put away the chat beside"
                tooltip="Put it away. The chat keeps going."
                variant="ghost"
                size="sm"
                className="ml-1 inline-flex shrink-0 items-center justify-center"
              >
                <X size={11} />
              </IconButton>
            </div>
          )}
          <span className="flex-1" />
          <PanelWindowControls
            maximized={panel.maximized}
            onToggleMaximize={panel.onToggleMaximize}
            onClose={panel.onClose}
          />
        </div>
        <div className="flex-1 min-h-0 relative">
          <AgentToolPanels workspace={workspace} tab={tab} onSelectTab={onSelectTab} onAddToChat={onAddToChat} onAddParts={onAddParts} toolActive={toolActive} />
          {/* Mounted while there's a file, like a visited tab, so a PDF keeps its page behind another tab. */}
          {file && (
            <div
              inert={!fileActive}
              className={cn(
                'absolute inset-0 flex flex-col min-h-0',
                fileActive ? 'z-20' : 'pointer-events-none opacity-0',
              )}
            >
              <BesideFileView host={file.host} />
            </div>
          )}
          {/* Mounted while it's open, behind another tab too, so its draft and scroll survive a look at Overview. */}
          {chat && (
            <div
              inert={!chatActive}
              className={cn(
                'absolute inset-0 flex flex-col min-h-0',
                chatActive ? 'z-30' : 'pointer-events-none opacity-0',
              )}
            >
              <AgentBesideChat
                chatId={chat.id}
                agent={workspace}
                active={chatActive}
                onOpenChat={chat.onOpenChat}
                onOpenFull={chat.onOpenFull}
                onClose={chat.onClose}
              />
            </div>
          )}
        </div>
      </div>
    </SegmentedRoot>
  );
}

/**
 * What the tabs show, inside whichever tabs pick them: the panel's strip, or
 * the header's tabs in one-pane mode. A tab stays mounted once visited, so
 * the file tree keeps its expanded folders and a preview its page when the
 * user flips between tabs.
 */
export function AgentToolPanels({
  workspace,
  tab,
  onSelectTab,
  startedInChats = false,
  toolActive = true,
  onAddToChat,
  onAddParts,
}: {
  workspace: WorkspaceRecord;
  /** The tab in front, or null while the main chat is. */
  tab: AgentTab | null;
  onSelectTab: (tab: AgentTab) => void;
  /** Started chats is a filter in Chats rather than a tab (one-pane mode). */
  startedInChats?: boolean;
  toolActive?: boolean;
  onAddToChat: (pull: PrMentionItem) => void;
  /** Something from the Browser, for the chat's message box. */
  onAddParts: (parts: AppDraftPart[]) => void;
}) {
  const canReview = !useHomeStorageScope();
  const shown = startedInChats && tab === 'started' ? 'overview' : tab;
  // Every tab the user has opened in this agent, the current one included.
  // Derived during render, so a tab that arrives through the URL mounts
  // straight away.
  const [visited, setVisited] = useState<ReadonlySet<AgentTab>>(() => new Set(shown ? [shown] : []));
  if (shown && !visited.has(shown)) setVisited(new Set(visited).add(shown));

  const body = (id: AgentTab): ReactNode => {
    switch (id) {
      case 'overview':
        return (
          <AgentOverview
            workspace={workspace}
            onSelectTab={onSelectTab}
            startedShown={startedInChats ? tab === 'started' : undefined}
          />
        );
      case 'started':
        return <StartedChatsView scope={{ workspaceId: workspace.id }} starter="The agent" />;
      case 'files':
        return <AgentFiles workspace={workspace} />;
      case 'preview':
        return <AgentPreview workspace={workspace} active={tab === 'preview'} onOpenSetup={() => onSelectTab('setup')} />;
      case 'browser':
        return toolActive && tab === 'browser' ? <BrowserView workspaceId={workspace.id} onAddToChat={onAddParts} /> : null;
      case 'review':
        return canReview ? <ReviewTool scope={'agent:' + workspace.id} place={workspace.id} owner={{ workspaceId: workspace.id }} active={toolActive && tab === id} onAddToChat={onAddToChat} /> : null;
      case 'setup':
        return <AgentSetup workspace={workspace} />;
    }
  };

  return AGENT_TOOL_TABS.filter((t) => visited.has(t.id)).map((t) => (
    // Inactive tabs stay laid out (so a preview or a file keeps its size) but
    // are transparent and inert. Not `visibility: hidden`, which a descendant
    // that sets `visibility: visible` would override and paint through the
    // tab on screen.
    <SegmentedPanel
      key={t.id}
      value={t.id}
      preserveLayout
      className="@container/panel absolute inset-0 flex flex-col min-h-0"
    >
      {body(t.id)}
    </SegmentedPanel>
  ));
}
