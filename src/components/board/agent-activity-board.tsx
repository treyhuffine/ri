'use client';
import { Card } from '@/components/system/card';

import { Button } from '@/components/system/button';
import { useEffect, useRef, useState } from 'react';
import { useDashboard } from '@/contexts/dashboard-context';
import { useActivityBuckets } from '@/hooks/use-activity-buckets';
import { useRailSessions, useWorkspaces } from '@/hooks/use-workspaces';
import { useBoardColumns, revealedColumns } from '@/hooks/use-board-columns';
import { BUCKET_ORDER, BUCKET_CONFIG, type BucketId } from '@/components/workspaces/bucket-config';
import { AgentIcon } from '@/components/agents/agent-icon';
import { activityDestination, startedByOfActivity, type ActivityItem } from '@/lib/sessions/activity-buckets';
import { stackStartedChats, type StartedBy } from '@/lib/sessions/started-by';
import { StartedFromLine } from '@/components/workspaces/started-mark';
import { ChatAskSize } from '@/components/workspaces/chat-status-line';
import { StartedGroupHeading } from '@/components/workspaces/started-group-heading';
import { clearBoardFocus, closeTaskBoard, setBoardShowOlder, useBoardState } from '@/lib/client/task-board';
import { latestActivityAt } from '@/lib/utils/session-sort';
import { formatCompactRelative } from '@/lib/utils/relative-time';
import { agentVoice } from '@/lib/utils/agent-rail';
import { chatTitle, placeholderTitleClass } from '@/lib/sessions/chat-title';
import { cn } from '@/lib/utils';
import { ColumnPicker, HiddenColumnsEmpty } from './column-picker';
import { ListToolbar } from '@/components/shared/list-toolbar';
import { OlderChatsToggle } from '@/components/workspaces/older-chats-toggle';
import { agentView, executionView } from '@/lib/client/active-view';
import { opensInWindow } from '@/lib/client/open-window';

const COLUMN_OPTIONS = BUCKET_ORDER.map((id) => ({ id, label: BUCKET_CONFIG[id].label }));

export function AgentActivityBoard({ focusBucket }: { focusBucket: BucketId | null }) {
  const { recent, all, afterDays } = useActivityBuckets();
  const { showOlder } = useBoardState();
  const buckets = showOlder ? all : recent;
  const rail = useRailSessions();
  const agents = useWorkspaces({ status: 'active' });
  const { visible, setVisible } = useBoardColumns('ri.board.columns.activity', BUCKET_ORDER, BUCKET_ORDER);
  const columns = revealedColumns(BUCKET_ORDER, visible, focusBucket);
  const olderCount = columns.reduce((count, id) => count + all[id].length - recent[id].length, 0);
  const targetRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!focusBucket) return;
    const frame = requestAnimationFrame(() => {
      targetRef.current?.scrollIntoView({ block: 'nearest', inline: 'center' });
      targetRef.current?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [focusBucket]);

  const loading = rail.isPending || agents.isPending;
  const error = rail.isError || agents.isError;
  return <div className="flex min-h-0 flex-1 flex-col">
    <ListToolbar className="flex-wrap">
      <p className="mr-auto text-xs text-muted-foreground">Live conversations by attention and activity</p>
      <ColumnPicker columns={COLUMN_OPTIONS} visible={columns} onChange={(next) => {
        // A deliberate picker change adopts the currently displayed selection.
        setVisible(next);
        clearBoardFocus();
      }} />
    </ListToolbar>
    {olderCount > 0 && <div className="border-b border-border px-3 py-1.5">
      <OlderChatsToggle count={olderCount} afterDays={afterDays} shown={showOlder} onShownChange={setBoardShowOlder} />
    </div>}
    {focusBucket && !visible.includes(focusBucket) && <p className="px-4 pt-2 text-xs text-muted-foreground" role="status">
      Showing {BUCKET_CONFIG[focusBucket].label} for this visit. Your saved columns are unchanged.
    </p>}
    {error && <div role="alert" className="px-4 py-2 text-xs text-destructive">
      Activity could not be refreshed. <Button
        type="button"
        onClick={() => void Promise.all([rail.refetch(), agents.refetch()])}
        variant="link"
        size="sm"
      >Try again</Button>
    </div>}
    <div className="min-h-0 flex-1 overflow-x-auto p-3">
      <div className="flex h-full gap-3">
        {columns.length === 0 && <HiddenColumnsEmpty onShowAll={() => setVisible([...BUCKET_ORDER])} />}
        {columns.map((id) => {
          const cfg = BUCKET_CONFIG[id];
          return <section key={id} aria-label={cfg.label} tabIndex={-1}
            ref={id === focusBucket ? targetRef : undefined}
            className={cn('flex min-h-0 min-w-[280px] flex-1 flex-col rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-ring', id === focusBucket && 'ring-1 ring-primary/50')}>
            <div className={cn('mb-2 flex items-center gap-2 px-2 py-1', cfg.accentClass)}>
              {cfg.icon}<h2 className="flex-1 text-xs font-semibold">{cfg.label}</h2>
              <span className="text-xs tabular-nums text-muted-foreground">{loading ? '' : buckets[id].length}</span>
            </div>
            <div className="min-h-0 flex-1 space-y-2 overflow-y-auto rounded-lg bg-muted/40 p-2 [scrollbar-width:thin]">
              {loading && !buckets[id].length ? <div aria-busy="true" aria-label={`Loading ${cfg.label}`} className="h-28 animate-pulse rounded-lg bg-muted" /> : null}
              {!loading && !error && !buckets[id].length && <p className="px-3 py-8 text-center text-xs text-muted-foreground">No conversations here</p>}
              {stackStartedChats(buckets[id], id, startedByOfActivity).map((entry) => entry.kind === 'stack'
                ? <ActivityStack key={entry.key} startedBy={entry.startedBy} rows={entry.items} />
                : <ActivityCard key={entry.item.id} row={entry.item} />)}
            </div>
          </section>;
        })}
      </div>
    </div>
  </div>;
}

function ActivityCard({ row, showFrom = true }: { row: ActivityItem; showFrom?: boolean }) {
  const { openExecution, openAgent } = useDashboard();
  const main = row.kind === 'agent' ? row.item : null;
  const session = row.kind === 'execution' ? row.session : null;
  const turnStatus = row.kind === 'execution' ? row.turnStatus : null;
  const name = main?.workspace.name ?? session?.workspaceName ?? 'No agent';
  const identity = main?.workspace ?? {
    name, attachments: session?.workspaceAttachments ?? [], emoji: session?.workspaceEmoji ?? null, areaId: session?.workspaceAreaId ?? null,
  };
  const { text: title, kind } = main ? { text: `${name}'s main chat`, kind: 'title' as const } : chatTitle(session, { untitled: 'Untitled chat' });
  // A chat's own line: what it waits on, else what its agent said at the end of its turn (docs/chat-status-lines.md).
  const context = main ? agentVoice({ activity: main.activity, waitingOn: main.chat.waitingOn, preview: main.chat.preview, purpose: main.workspace.purpose }).text
    : session?.waitingOn ?? turnStatus?.line ?? (session?.label !== title ? session?.label : null);
  const at = main ? latestActivityAt(main.chat) : session?.lastActivityAt ?? session?.startedAt;
  const ago = formatCompactRelative(at);
  const destination = activityDestination(row);
  // The column says the state, so the card carries no status line. Time rides the agent row.
  return <Card as="button" padding="md" shadow type="button" {...opensInWindow(destination.kind === 'agent' ? agentView(destination.id) : executionView(destination.id))} onClick={() => {
    closeTaskBoard();
    if (destination.kind === 'agent') openAgent(destination.id);
    else openExecution(destination.id);
  }} className="w-full text-left">
    <span className="mb-1.5 flex items-center gap-2 text-xs text-muted-foreground">
      <AgentIcon workspace={identity} size="sm" /><span className="min-w-0 flex-1 truncate">{name}</span>
      <ChatAskSize status={turnStatus} />
      {at && ago && <time dateTime={at} className="shrink-0 text-[11px] tabular-nums">{ago}</time>}
    </span>
    <span className={cn('line-clamp-3 block text-sm font-medium', placeholderTitleClass(kind))}>{title}</span>
    {showFrom && session?.startedBy && <StartedFromLine startedBy={session.startedBy} className="mt-1 text-xs" />}
    {context && <span className="mt-1 block line-clamp-3 whitespace-pre-wrap break-words text-xs leading-relaxed text-muted-foreground">{context}</span>}
  </Card>;
}

/** Siblings keep their state column, with a link to their parent and a separate fold. */
function ActivityStack({ startedBy, rows }: { startedBy: StartedBy; rows: ActivityItem[] }) {
  const [open, setOpen] = useState(false);
  const sessions = rows.flatMap((row) => (row.kind === 'execution' ? [row.session] : []));
  if (!sessions.length) return null;
  return <div className={cn('relative', !open && 'pb-2')} data-started-stack={startedBy.address}>
    {!open && <>
      <div aria-hidden className="absolute inset-x-3 bottom-0 h-4 rounded-b-lg border border-border bg-card" />
      <div aria-hidden className="absolute inset-x-1.5 bottom-1 h-4 rounded-b-lg border border-border bg-card" />
    </>}
    <Card padding="xs" shadow className="relative">
      <StartedGroupHeading startedBy={startedBy} count={sessions.length} open={open} onToggle={() => setOpen((v) => !v)} onPick={closeTaskBoard} />
    </Card>
    {open && <div className="ml-2 mt-1.5 flex flex-col gap-2 border-l border-border pl-2">
      {rows.map((row) => <ActivityCard key={row.id} row={row} showFrom={false} />)}
    </div>}
  </div>;
}
