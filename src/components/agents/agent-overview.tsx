'use client';
import { StartedMark } from '@/components/workspaces/started-mark';
import { StartedChatsView } from '@/components/executions/workbench/started-chats-view';
import { useStartedSummary } from '@/hooks/use-started-chats';
import { InlineAction } from '@/components/system/inline-action';

import { StatusBadge } from '@/components/system/status-badge';

import { Button } from '@/components/system/button';
import type { ReactNode } from 'react';
import { AppWindow, ExternalLink, ListTodo, Loader2, Moon, Pin, Plus } from 'lucide-react';
import { useWorkNavigation, useWorkActivity } from '@/contexts/work-context';
import { useAgentExecutions, useAgentPreviews, useAgentTasks } from '@/hooks/use-agent';
import { useDiffStats } from '@/hooks/use-workspaces';
import { openLauncher } from '@/components/workspaces/launcher/launcher-store';
import { DiffStatsPair } from '@/components/workspaces/diff-stats';
import { SessionRowMenu } from '@/components/workspaces/session-row-menu';
import { ChatAskSize, ChatStatusLine } from '@/components/workspaces/chat-status-line';
import { InactiveFold } from '@/components/workspaces/inactive-fold';
import { ChatLensBar, ChatLensPanel, ChatLenses } from '@/components/workspaces/chat-lens-bar';
import { useAgentChatLens, type AgentChatLens } from '@/lib/client/chat-lens';
import { harnessDefinition } from '@/lib/harness/registry';
import { formatCompactRelative } from '@/lib/utils/relative-time';
import type { RailSession } from '@/lib/api/sessions';
import type { AgentPreview } from '@/lib/api/agents';
import type { WorkspaceRecord } from '@/db/types';
import type { AgentTab } from '@/types/dashboard';
import { chatTitle, placeholderTitleClass } from '@/lib/sessions/chat-title';
import { cn } from '@/lib/utils';
import { BACKGROUND_DOT, BACKGROUND_LABEL, UNREAD_WHILE_WORKING_DOT, UNREAD_WITH_BACKGROUND_DOT } from '@/components/workspaces/activity-style';
import { rollUpChat } from '@/lib/sessions/chat-rollup';
import { Tip } from '@/components/ui/tip';
import { executionView } from '@/lib/client/active-view';
import { opensInWindow } from '@/lib/client/open-window';

type RowState = 'approve' | 'unread' | 'working' | 'idle';

/**
 * The agent's chats (docs/agents-view-spec.md Phase 7), under three tabs
 * (docs/chat-lenses.md): All, its pins and then every chat newest first, each
 * with a dot for its state; Unread, what wants you; Working, what's running.
 * Each tab carries its count, so the row of tabs says what needs you and
 * what's running before you pick one. The tab is remembered across agents.
 * All also holds the tasks its chats are working and its previews. On a phone
 * a fourth tab, Started, holds the chats its main chat started.
 */
export function AgentOverview({
  workspace,
  onSelectTab,
  startedShown,
}: {
  workspace: WorkspaceRecord;
  onSelectTab: (tab: AgentTab) => void;
  /**
   * Whether Started chats is picked, where it's a filter here: one pane at a
   * time (a phone), whose tabs have no room for one of its own. Left out
   * beside the main chat, where it has its tab.
   */
  startedShown?: boolean;
}) {
  const { needsYou, needsYouInactive, working, pinned, pinnedInactive, unpinned, unpinnedInactive, all, isLoading } =
    useAgentExecutions(workspace.id);
  const [savedLens, setLens] = useAgentChatLens();
  const started = useStartedSummary({ workspaceId: workspace.id });
  const hasStarted = startedShown !== undefined && (started.count > 0 || startedShown);
  const lens = startedShown ? 'started' : savedLens;
  const pickLens = (next: AgentChatLens | 'started') => {
    if (next === 'started') return onSelectTab('started');
    setLens(next);
    if (startedShown) onSelectTab('overview');
  };
  const archived = workspace.status === 'archived';

  if (isLoading) {
    return (
      <div className="flex-1 flex items-center justify-center">
        <Loader2 size={14} className="animate-spin text-muted-foreground" />
      </div>
    );
  }

  if (all.length === 0 && !hasStarted) {
    return (
      <div className="flex-1 flex items-center justify-center text-center px-8">
        <div>
          <p className="text-[13px] font-semibold text-foreground">No chats yet</p>
          <p className="text-[11px] text-muted-foreground/80 mt-1 max-w-xs">
            {archived
              ? 'This agent is archived.'
              : `Start a chat in ${workspace.name}, or ask the agent to start one for you.`}
          </p>
          {!archived && (
            <Button
              onClick={() => openLauncher(workspace.id)}
              variant="primary"
              size="md"
              className="mt-3 inline-flex items-center gap-1.5"
            >
              <Plus size={12} strokeWidth={2.5} />
              New chat
            </Button>
          )}
        </div>
      </div>
    );
  }

  return (
    <ChatLenses<AgentChatLens | 'started'> value={lens} onChange={pickLens} className="flex-1 min-h-0 flex flex-col">
      <div className="flex-shrink-0 px-3 pt-3 pb-2">
        <ChatLensBar<AgentChatLens | 'started'>
          label={`Show chats in ${workspace.name}`}
          options={[
            { value: 'all', label: 'All' },
            {
              value: 'unread',
              label: 'Unread',
              count: needsYou.length,
              tone: 'attention',
              pulse: needsYou.some((n) => n.bucket === 'needsApproval'),
            },
            { value: 'working', label: 'Working', count: working.length, tone: 'working' },
            ...(hasStarted
              ? [{ value: 'started' as const, label: 'Started', count: started.needs, tone: 'attention' as const, ariaLabel: 'Started chats' }]
              : []),
          ]}
        />
      </div>
      <ChatLensPanel value="all" className="flex-1 min-h-0 overflow-y-auto px-3 pb-3 space-y-5">
        {all.length === 0 && <LensEmpty text="No chats yet." />}
        {pinned.length + pinnedInactive.length > 0 && (
          <Section title="Pinned" icon={<Pin size={10} className="-rotate-45" />} count={pinned.length} showBody>
            {pinned.map((s) => (
              <ExecutionRow key={s.id} session={s} />
            ))}
            <InactiveFold sectionId={`overview:${workspace.id}:pinned`} count={pinnedInactive.length} className="pl-4">
              {pinnedInactive.map((s) => (
                <ExecutionRow key={s.id} session={s} inactive />
              ))}
            </InactiveFold>
          </Section>
        )}
        {unpinned.length + unpinnedInactive.length > 0 && (
          // Titled only under the pins, to tell the two apart. Alone, the tab says it.
          <Section title={pinned.length + pinnedInactive.length > 0 ? 'Recent' : undefined} count={0} showBody>
            {unpinned.map((s) => (
              <ExecutionRow key={s.id} session={s} />
            ))}
            <InactiveFold sectionId={`overview:${workspace.id}:recent`} count={unpinnedInactive.length} className="pl-4">
              {unpinnedInactive.map((s) => (
                <ExecutionRow key={s.id} session={s} inactive />
              ))}
            </InactiveFold>
          </Section>
        )}
        <AgentTasksSection workspaceId={workspace.id} />
        <AgentPreviewsSection workspaceId={workspace.id} onOpenPreviewTab={() => onSelectTab('preview')} />
      </ChatLensPanel>
      <ChatLensPanel value="unread" className="flex-1 min-h-0 overflow-y-auto px-3 pb-3">
        {needsYou.length + needsYouInactive.length === 0 && <LensEmpty text="Nothing waiting on you." />}
        <div className="space-y-px">
          {needsYou.map(({ session }) => (
            <ExecutionRow key={session.id} session={session} />
          ))}
        </div>
        <InactiveFold sectionId={`overview:${workspace.id}:needs`} count={needsYouInactive.length} className="pl-4">
          {needsYouInactive.map(({ session }) => (
            <ExecutionRow key={session.id} session={session} inactive />
          ))}
        </InactiveFold>
      </ChatLensPanel>
      <ChatLensPanel value="working" className="flex-1 min-h-0 overflow-y-auto px-3 pb-3">
        {working.length === 0 && <LensEmpty text="Nothing running right now." />}
        <div className="space-y-px">
          {working.map((s) => (
            <ExecutionRow key={s.id} session={s} />
          ))}
        </div>
      </ChatLensPanel>
      <ChatLensPanel value="started" className="flex flex-1 min-h-0 flex-col">
        <StartedChatsView scope={{ workspaceId: workspace.id }} starter="The agent" />
      </ChatLensPanel>
    </ChatLenses>
  );
}

function LensEmpty({ text }: { text: string }) {
  return <p className="px-1 pt-6 text-center text-[11px] text-muted-foreground/60">{text}</p>;
}

function Section({
  title,
  icon,
  count,
  tone,
  empty,
  showBody = false,
  children,
}: {
  /** None for a list the tab above already names. */
  title?: string;
  icon?: ReactNode;
  count: number;
  tone?: 'attention' | 'working';
  /** Shown when the section has nothing. Sections without it hide instead. */
  empty?: string;
  /** Render the body even at a count of 0 (a section holding only folded inactive rows). */
  showBody?: boolean;
  children: ReactNode;
}) {
  return (
    <section>
      {title && <h3 className="flex items-center gap-1.5 px-1 mb-1 text-[10px] font-semibold text-muted-foreground">
        {icon}
        {title}
        {count > 0 && (
          <StatusBadge tone={(tone === 'attention' ? "warning" : (tone === 'working' ? "success" : "neutral"))}

          >
            {count}
          </StatusBadge>
        )}
      </h3>}
      {count === 0 && empty && !showBody ? (
        <p className="px-1 text-[11px] text-muted-foreground/60">{empty}</p>
      ) : (
        <div className="space-y-px">{children}</div>
      )}
    </section>
  );
}

/**
 * One chat: label, diff, harness and last activity. It stands for all the
 * chat's tabs (chat-rollup.ts): its dot sums them up, and it opens the tab
 * that needs you.
 */
function ExecutionRow({ session, inactive = false }: { session: RailSession; inactive?: boolean }) {
  const { openExecution } = useWorkNavigation();
  const { activeSessionId, activeExecutionId, pendingInputSessionIds, streamingSessionIds, backgroundSessionIds } = useWorkActivity();
  const { bucket, openTabId, unreadTabIds, turnStatus, dot } = rollUpChat(session, pendingInputSessionIds, streamingSessionIds, backgroundSessionIds);
  const state: RowState = bucket === 'needsApproval' ? 'approve' : bucket === 'unread' ? 'unread' : bucket === 'working' ? 'working' : 'idle';
  const isActive = activeSessionId === session.id || (!!session.executionId && activeExecutionId === session.executionId);
  const { data: diffStats } = useDiffStats(session.id, session.executionId ?? null);
  const { text: label, kind } = chatTitle(session);
  const untitled = kind !== 'title';
  const timestamp = session.lastActivityAt ?? session.lastOutcomeEventAt ?? session.startedAt;
  const isPinned = !!session.execution?.pinnedAt;

  return (
    <div
      role="button"
      tabIndex={0}
      {...opensInWindow(executionView(openTabId))}
      onClick={() => openExecution(openTabId)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          openExecution(openTabId);
        }
      }}
      className={cn(
        'group flex items-center gap-2 px-2 py-1.5 rounded-md cursor-pointer transition-[color,background-color,opacity]',
        isActive ? 'bg-secondary' : 'hover:bg-muted/50',
        inactive && !isActive && 'opacity-60 hover:opacity-100',
      )}
    >
      <StateDot state={state} background={dot.isBackground} alsoWorking={dot.isStreaming} />
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 items-center gap-1">
          {session.startedBy && <StartedMark startedBy={session.startedBy} />}
          <span
            className={cn(
              'min-w-0 flex-1 truncate text-[12px]',
              untitled ? placeholderTitleClass(kind) : 'text-foreground/90',
              state === 'unread' && !untitled ? 'font-semibold' : 'font-medium',
            )}
          >
            {label}
          </span>
        </div>
        {/* What its agent said it needs or did (docs/chat-status-lines.md). */}
        <ChatStatusLine status={turnStatus} className="mt-0.5 text-[11px]" />
        <div className="flex items-center gap-1.5 text-[10px] text-muted-foreground/70">
          <span>{harnessDefinition(session.harness).name}</span>
          <DiffStatsPair stats={diffStats} className="text-[9.5px]" />
          <ChatAskSize status={turnStatus} />
        </div>
      </div>
      <div className="relative flex items-center flex-shrink-0 text-[10px] min-h-5">
        {/* The menu takes the age's place on hover. A touch screen shows both, side by side. */}
        <span className="transition-opacity pointer-coarse:mr-6 pointer-fine:group-hover:opacity-0 pointer-fine:group-has-data-[state=open]:opacity-0">
          {state === 'approve' ? (
            <span className="font-medium text-amber-500/90">approve</span>
          ) : state === 'working' ? (
            <span className="text-emerald-600/80 dark:text-emerald-400/80">working</span>
          ) : (
            <span className="inline-flex items-center gap-1 text-muted-foreground/70">
              {inactive && <Moon size={10} aria-label="Inactive" />}
              {formatCompactRelative(timestamp)}
            </span>
          )}
        </span>
        <SessionRowMenu
          sessionId={session.id}
          executionId={session.executionId ?? null}
          workspaceId={session.workspaceId ?? null}
          isUnread={state === 'unread'}
          unreadTabIds={unreadTabIds}
          isPinned={isPinned}
          label={label}
          className="absolute right-0 top-1/2 -translate-y-1/2"
        />
      </div>
    </div>
  );
}

/** `alsoWorking`: a new reply in one tab while another works (chat-rollup.ts). */
function StateDot({ state, background = false, alsoWorking = false }: { state: RowState; background?: boolean; alsoWorking?: boolean }) {
  const unreadWhileWorking = state === 'unread' && alsoWorking;
  return (
    <Tip label={unreadWhileWorking ? 'Working, unread reply in another tab' : background ? BACKGROUND_LABEL : undefined}>
      <span
        aria-hidden
        className={cn(
          'w-1.5 h-1.5 rounded-full flex-shrink-0',
          state === 'approve' && 'bg-amber-500',
          state === 'unread' && (unreadWhileWorking ? UNREAD_WHILE_WORKING_DOT : background ? UNREAD_WITH_BACKGROUND_DOT : 'bg-amber-500'),
          state === 'working' && 'bg-emerald-500 animate-pulse',
          state === 'idle' && (background ? BACKGROUND_DOT : 'bg-muted-foreground/25'),
        )}
      />
    </Tip>
  );
}

function AgentTasksSection({ workspaceId }: { workspaceId: string }) {
  const { openTask } = useWorkNavigation();
  const { data } = useAgentTasks(workspaceId);
  const tasks = data?.tasks ?? [];
  if (tasks.length === 0) return null;
  return (
    <Section title="Tasks" icon={<ListTodo size={10} />} count={tasks.length}>
      <div className="flex flex-wrap gap-1.5 px-1 pt-0.5">
        {tasks.map((t) => (
          <Tip key={t.id} label={t.title || 'Untitled'} onlyWhenTextHidden>
            <Button variant="secondary" size="xs"
              onClick={() => openTask(t.id)}

              data-status={t.status}
              className="inline-flex max-w-[16rem] items-center gap-1"
            >
              {t.status === 'in_progress' && <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-working" />}
              <span className="truncate">{t.title || 'Untitled'}</span>
            </Button>
          </Tip>
        ))}
      </div>
    </Section>
  );
}

function AgentPreviewsSection({ workspaceId, onOpenPreviewTab }: { workspaceId: string; onOpenPreviewTab: () => void }) {
  const { data } = useAgentPreviews(workspaceId);
  const previews = data?.previews ?? [];
  if (previews.length === 0) return null;
  return (
    <Section title="Preview" icon={<AppWindow size={10} />} count={previews.length}>
      {previews.map((p) => (
        <PreviewRow key={`${p.executionId}:${p.service ?? ''}`} preview={p} onOpen={onOpenPreviewTab} />
      ))}
    </Section>
  );
}

function PreviewRow({ preview, onOpen }: { preview: AgentPreview; onOpen: () => void }) {
  const running = preview.serverStatus === 'running';
  const url = preview.remoteUrl ?? preview.localUrl;
  const statusLabel =
    preview.serverStatus === 'running'
      ? preview.port ? `running on port ${preview.port}` : 'running'
      : preview.serverStatus === 'starting'
        ? 'starting'
        : preview.serverStatus === 'crashed'
          ? 'crashed'
          : 'stopped';
  return (
    <div className="flex items-center gap-2 px-2 py-1.5 rounded-md hover:bg-muted/50">
      <span
        aria-hidden
        className={cn(
          'w-1.5 h-1.5 rounded-full flex-shrink-0',
          running ? 'bg-emerald-500' : preview.serverStatus === 'crashed' ? 'bg-rose-500' : 'bg-muted-foreground/30',
        )}
      />
      <InlineAction  onClick={onOpen} className="min-w-0 flex-1 text-left">
        <div className="truncate text-[12px] font-medium text-foreground/90">
          {preview.label ?? preview.previewName}
          {preview.service ? <span className="text-muted-foreground/70"> · {preview.service}</span> : null}
        </div>
        <div className="text-[10px] text-muted-foreground/70">{statusLabel}</div>
      </InlineAction>
      {running && url && (
        <a
          href={url}
          target="_blank"
          rel="noreferrer"
          className="flex items-center gap-1 text-[10.5px] text-primary hover:underline flex-shrink-0"
        >
          Open
          <ExternalLink size={10} />
        </a>
      )}
    </div>
  );
}
