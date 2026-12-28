'use client';
import { useHomeStorageScope } from '@/components/home/home-context';
import { StatusBadge } from '@/components/system/status-badge';

import { SegmentedList } from '@/components/system/segmented-control';

import { IconButton } from '@/components/system/icon-button';
import { Button } from '@/components/system/button';
import { ChevronLeft, GitBranch, Plus } from 'lucide-react';
import { useAgentExecutions } from '@/hooks/use-agent';
import { useRunOn } from '@/hooks/use-workspaces';
import { openLauncher } from '@/components/workspaces/launcher/launcher-store';
import type { WorkspaceRecord } from '@/db/types';
import { cn } from '@/lib/utils';
import { AgentIcon } from './agent-icon';
import { AGENT_PANE_LABEL } from '@/lib/client/agent-view-tab';
import { agentToolTabs } from './agent-tools';
import type { AgentPane } from './agent-view';
import { Tip } from '@/components/ui/tip';
import { WorkbenchToggles } from '@/components/executions/workbench/workbench-toggles';

/** Shorter names for the phone's one row of tabs, where all of them fit at 375px. Each keeps its full name for a screen reader. */
const PHONE_LABEL: Partial<Record<AgentPane, string>> = { browser: 'Web', review: 'PRs' };

/** Home-relative display of an absolute path, the way a shell prompt shows it. */
function displayPath(path: string): string {
  const home = path.match(/^\/(?:Users|home)\/[^/]+/)?.[0];
  return home ? `~${path.slice(home.length)}` : path;
}

/**
 * The agent view's header: who the agent is, where it lives, how much of
 * its work is running or waiting on you, and the way to start more. Then
 * the execution view's labeled **Terminal** and **Tools** toggles
 * (`WorkbenchToggles`), the same buttons and hotkeys in the same place, so
 * the two pages work alike. The agent's icon, name and folder are what tell
 * this page from a chat's, which leads with the agent › chat title.
 */
export function AgentHeader({
  workspace,
  terminal,
  tools,
  onBack,
  tabs,
}: {
  workspace: WorkspaceRecord;
  /** The terminal drawer's toggle. Left out where there's no terminal (a phone or tablet). */
  terminal?: { open: boolean; onToggle: () => void };
  /** The tools panel's toggle, with what it reopens. Left out in one-pane mode, which has the tabs. */
  tools?: { open: boolean; onToggle: () => void; showLabel: string };
  /** Phone layout: a back button to the agents list. */
  onBack?: () => void;
  /**
   * One pane at a time (a phone, a narrow window): tabs for the agent (its
   * main chat) and each tool, in place of the Tools toggle. Drawn in the
   * view's own `SegmentedRoot`, which holds the pick.
   */
  tabs?: boolean;
}) {
  const { working, needsYou } = useAgentExecutions(workspace.id);
  const tabsForPane = agentToolTabs(false, 'overview', !useHomeStorageScope());
  const archived = workspace.status === 'archived';

  return (
    <header className="@container flex-shrink-0 touch-pan-x border-b border-border min-w-0">
      <div className="flex items-center gap-3 px-4 py-2 min-w-0">
        {onBack && (
          <IconButton onClick={onBack} label="Back" variant="ghost" size="sm" className="-ml-2">
            <ChevronLeft size={20} />
          </IconButton>
        )}
        <AgentIcon workspace={workspace} size="md" />
        <div className="min-w-0">
          <div className="flex items-center gap-2 min-w-0">
            <h1 className="truncate text-[13px] font-semibold text-foreground">{workspace.name}</h1>
            {archived && (
              <StatusBadge className="flex-shrink-0">
                Archived
              </StatusBadge>
            )}
          </div>
          <AgentFolderLine workspace={workspace} />
        </div>

        {/* Beside the name, so it reads as this agent's action. The app-wide
          CREATE owns the top-right corner. */}
        {!archived && (
          <Button
            onClick={() => openLauncher(workspace.id)}
            aria-label="New chat"
            variant="primary"
            size="sm"
            className="flex flex-shrink-0 items-center gap-1.5"
          >
            <Plus size={12} strokeWidth={2.5} />
            <span className="hidden @[520px]:inline">New chat</span>
          </Button>
        )}

        <div className="flex-1" />

        <div className="hidden @[420px]:flex items-center gap-1.5 flex-shrink-0">
          <CountPill count={working.length} label="working" tone="working" />
          <CountPill count={needsYou.length} label="need you" singular="needs you" tone="attention" />
        </div>

        {(terminal || tools) && (
          // Badges fold below 900px of header, labels below 640px, as the
          // execution header's do at its own widths.
          <div className="flex flex-shrink-0 items-center gap-2">
            <WorkbenchToggles
              terminal={terminal}
              tools={tools}
              fold={{ label: '@max-[640px]:hidden', kbd: '@max-[900px]:hidden' }}
            />
          </div>
        )}
      </div>
      {tabs && (
        <div className="flex px-3 pb-2">
          <SegmentedList<AgentPane>
            ariaLabel={`${workspace.name} tabs`}
            size="touch"
            stretch
            distribution="natural"
            options={[
              { value: 'chat', label: AGENT_PANE_LABEL },
              ...tabsForPane.map(({ id, label }) => ({
                value: id,
                label: PHONE_LABEL[id] ?? label,
                ariaLabel: PHONE_LABEL[id] ? label : undefined,
                // What wants you, else what's running: a phone has no room for the pills above.
                ...(id === 'overview'
                  ? {
                      count: needsYou.length || working.length,
                      countStyle: 'badge' as const,
                      tone: needsYou.length ? ('attention' as const) : ('working' as const),
                    }
                  : {}),
              })),
            ]}
          />
        </div>
      )}
    </header>
  );
}

function CountPill({
  count,
  label,
  singular,
  tone,
}: {
  count: number;
  label: string;
  singular?: string;
  tone: 'working' | 'attention';
}) {
  if (count === 0) return null;
  return (
    <StatusBadge tone={(tone === 'working' ? "success" : "warning")}
      className="flex items-center gap-1"
    >
      <span
        className={cn(
          'w-1.5 h-1.5 rounded-full',
          tone === 'working' ? 'bg-emerald-500 animate-pulse' : 'bg-amber-500',
        )}
      />
      {count} {count === 1 && singular ? singular : label}
    </StatusBadge>
  );
}

/**
 * The agent's folder, on the device it lives on (P3.5): its folder there
 * and that device's name when it isn't the home. An agent set up only on
 * a laptop has no folder at home to show.
 */
function AgentFolderLine({ workspace }: { workspace: WorkspaceRecord }) {
  const { data: runOn } = useRunOn(workspace.id);
  const livesOn = runOn?.livesOn ?? null;
  const elsewhere = livesOn && !livesOn.isHome ? livesOn : null;
  const folder = elsewhere ? elsewhere.folder : workspace.cwd;
  return (
    <div className="flex items-center gap-1.5 min-w-0 text-[10.5px] text-muted-foreground/75">
      {workspace.isGit && <GitBranch size={10} className="flex-shrink-0" aria-label="Git repository" />}
      {folder && (
        <Tip label={elsewhere ? `${folder} on ${elsewhere.name}` : folder}>
          <span className="truncate font-mono">
            {displayPath(folder)}
          </span>
        </Tip>
      )}
      {elsewhere && <span className="flex-shrink-0">on {elsewhere.name}</span>}
    </div>
  );
}
