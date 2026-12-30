'use client';

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { AlertCircle, CheckCheck, Circle, Clock, Zap } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/system/button';
import { Card } from '@/components/system/card';
import { IconButton } from '@/components/system/icon-button';
import { ListToolbar } from '@/components/shared/list-toolbar';
import type { BucketId } from '@/components/workspaces/bucket-config';
import { NearScreen } from '@/components/workspaces/near-screen';
import { OlderChatsToggle } from '@/components/workspaces/older-chats-toggle';
import { StartedGroupHeading } from '@/components/workspaces/started-group-heading';
import type { AnswerPlace } from '@/contexts/answered-context';
import { WorkContext, useWorkActivity, useWorkNavigation } from '@/contexts/work-context';
import { useActivityBuckets } from '@/hooks/use-activity-buckets';
import { useArchiveExecution } from '@/hooks/use-archive-execution';
import { revealedColumns, useBoardColumns } from '@/hooks/use-board-columns';
import { useMarkSessionRead, useRailSessions, useSettleAsk, useWorkspaces } from '@/hooks/use-workspaces';
import { clearBoardFocus, closeTaskBoard, keepingBoard, setBoardShowOlder, showBoardChat, useBoardState } from '@/lib/client/task-board';
import { startedByOfActivity } from '@/lib/sessions/activity-buckets';
import { stackStartedChats, type StartedBy } from '@/lib/sessions/started-by';
import {
  COLUMN_OF_BUCKET, WORK_COLUMNS, WORK_COLUMN_DEFAULTS, finishInRun, groupAsks, holdOpenCard, runPlace, startRun, visitRun, workColumns,
  type BoardRun, type WorkColumnId, type WorkColumns, type WorkItem,
} from '@/lib/sessions/work-board';
import { isSessionUnread } from '@/lib/utils/session-sort';
import { cn } from '@/lib/utils';
import { BoardChat } from './board-chat';
import { ColumnPicker, HiddenColumnsEmpty } from './column-picker';
import { WorkCard, workItemIdentity } from './work-card';

const COLUMN: Record<WorkColumnId, { label: string; accent: string; icon: ReactNode; empty: string }> = {
  needsYou: { label: 'Needs you', accent: 'text-amber-600 dark:text-amber-400', icon: <AlertCircle size={13} />, empty: 'Nothing is waiting on you' },
  finished: { label: 'Finished', accent: 'text-foreground', icon: <Circle size={10} className="fill-amber-500 text-amber-500" />, empty: 'Nothing new to read' },
  working: { label: 'Working', accent: 'text-emerald-600 dark:text-emerald-400', icon: <Zap size={13} />, empty: 'No agent is working' },
  quiet: { label: 'Quiet', accent: 'text-muted-foreground', icon: <Clock size={13} />, empty: 'No quiet chats' },
};
const COLUMN_OPTIONS = WORK_COLUMNS.map((id) => ({ id, label: COLUMN[id].label }));
/** Long enough to see what was sent or taken off, and take it back. */
const TAKE_BACK_MS = 8_000;
/** A card's height before it has ever been drawn. */
const CARD_HEIGHT = 170;

/**
 * Board's agents view as a place to work from, not a map of where to go
 * (docs/board-trial.md): answer on the card, or open the chat over the board
 * and go through the column.
 */
export function WorkBoard({ focusBucket }: { focusBucket: BucketId | null }) {
  const navigation = useWorkNavigation();
  const activity = useWorkActivity();
  // Archiving the chat the page underneath is on leaves it for its agent, as
  // anywhere else, and the board you archived it from stays up.
  const routed = useMemo(() => ({
    ...navigation,
    leaveChat: (workspaceId: string | null) => {
      keepingBoard(() => {
        if (workspaceId) navigation.openAgent(workspaceId);
        else navigation.goHome();
      });
    },
  }), [navigation]);
  return <WorkContext navigation={routed} activity={activity}><Columns focusBucket={focusBucket} /></WorkContext>;
}

function Columns({ focusBucket }: { focusBucket: BucketId | null }) {
  const { recent, all, afterDays } = useActivityBuckets();
  const { showOlder, chatId } = useBoardState();
  const rail = useRailSessions();
  const agents = useWorkspaces({ status: 'active' });
  const recentColumns = useMemo(() => workColumns(recent), [recent]);
  const allColumns = useMemo(() => workColumns(all), [all]);
  const shown = showOlder ? allColumns : recentColumns;
  const { visible, setVisible } = useBoardColumns<WorkColumnId>('ri.board.columns.work', WORK_COLUMNS, WORK_COLUMN_DEFAULTS);
  const focus = focusBucket && COLUMN_OF_BUCKET[focusBucket];
  const columns = revealedColumns(WORK_COLUMNS, visible, focus);
  const olderCount = columns.reduce((count, id) => count + allColumns[id].length - recentColumns[id].length, 0);
  const loading = rail.isPending || agents.isPending;
  const error = rail.isError || agents.isError;

  const boardRef = useRef<HTMLDivElement>(null);
  const targetRef = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (!focus) return;
    const frame = requestAnimationFrame(() => {
      targetRef.current?.scrollIntoView({ block: 'nearest', inline: 'center' });
      targetRef.current?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [focus]);

  const run = useRun(chatId, shown, allColumns, loading);
  const { open, go, close, finish, current } = run;
  const drawn = useMemo(() => holdOpenCard(shown, run.run, allColumns), [shown, run.run, allColumns]);
  const actions = useWorkActions(finish);
  const card = (item: WorkItem, column: WorkColumnId, showFrom = true) => (
    <NearScreen key={item.key} estimate={CARD_HEIGHT}>
      {() => <WorkCard item={item} column={column} showFrom={showFrom} open={!!chatId && current === item.key}
        onOpen={() => open(item, column)} onSent={() => finish(item.key)} onSettle={() => actions.settle(item)} onRead={() => actions.read(item)} onArchive={actions.archiver(item)} />}
    </NearScreen>
  );

  /** Focus goes back to the card the chat came from, or its column once it has left it, so the keyboard keeps its place. */
  const { column } = run;
  const closeChat = useCallback(() => {
    close();
    requestAnimationFrame(() => {
      const board = boardRef.current;
      const from = current && board?.querySelector<HTMLElement>(`[data-board-card="${CSS.escape(current)}"] [data-board-open]`);
      (from || (column && board?.querySelector<HTMLElement>(`[data-column="${column}"]`)))?.focus({ preventScroll: !from });
    });
  }, [close, current, column]);

  return <div data-work-board className="flex min-h-0 flex-1 flex-col md:relative">
    <ListToolbar className="flex-wrap">
      <p className="mr-auto hidden min-w-0 text-xs text-muted-foreground md:block">Answer on a card, or click it to open the chat here</p>
      <ColumnPicker columns={COLUMN_OPTIONS} visible={columns} onChange={(next) => {
        setVisible(next);
        clearBoardFocus();
      }} />
    </ListToolbar>
    {olderCount > 0 && <div className="border-b border-border px-3 py-1.5">
      <OlderChatsToggle count={olderCount} afterDays={afterDays} shown={showOlder} onShownChange={setBoardShowOlder} />
    </div>}
    {focus && !visible.includes(focus) && <p className="px-4 pt-2 text-xs text-muted-foreground" role="status">
      Showing {COLUMN[focus].label} for this visit. Your saved columns are unchanged.
    </p>}
    {error && <div role="alert" className="px-4 py-2 text-xs text-destructive">
      Activity could not be refreshed. <Button type="button" onClick={() => void Promise.all([rail.refetch(), agents.refetch()])} variant="link" size="sm">Try again</Button>
    </div>}
    <div ref={boardRef} className="min-h-0 flex-1 overflow-x-auto p-3"
      // The board around the cards puts the chat away, as it does a note slid over a page.
      onClick={(e) => { if (chatId && e.target instanceof Element && !e.target.closest('[data-board-card], button, a, textarea')) closeChat(); }}>
      <div className="flex h-full gap-3">
        {columns.length === 0 && <HiddenColumnsEmpty onShowAll={() => setVisible([...WORK_COLUMNS])} />}
        {columns.map((id) => {
          const { label, accent, icon, empty } = COLUMN[id];
          const items = drawn[id];
          return <section key={id} aria-label={label} tabIndex={-1} data-column={id} ref={id === focus ? targetRef : undefined}
            className={cn(
              'flex min-h-0 flex-col rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-ring',
              id === 'needsYou' ? 'min-w-[min(20rem,82vw)] flex-[1.35]' : 'min-w-[min(17.5rem,82vw)] flex-1',
              id === focus && 'ring-1 ring-primary/50',
            )}>
            <div className={cn('mb-2 flex h-7 shrink-0 items-center gap-2 px-2', accent)}>
              {icon}<h2 className="text-xs font-semibold">{label}</h2>
              <span className="flex-1 text-xs tabular-nums text-muted-foreground">{loading ? '' : items.length}</span>
              {id === 'finished' && items.length > 1 && (
                <IconButton type="button" size="sm" label="Mark all as read" onClick={() => items.forEach(actions.read)}><CheckCheck /></IconButton>
              )}
            </div>
            <div className="min-h-0 flex-1 space-y-2 overflow-y-auto rounded-lg bg-muted/40 p-2 [scrollbar-width:thin]">
              {loading && !items.length ? <div aria-busy="true" aria-label={`Loading ${label}`} className="h-28 animate-pulse rounded-lg bg-muted" /> : null}
              {!loading && !error && !items.length && <p className="px-3 py-8 text-center text-xs text-muted-foreground">{empty}</p>}
              {id === 'needsYou'
                // An ask never folds away under the chat that started it: each one waits on you by itself.
                ? groupAsks(items).map((group) => <section key={group.id} aria-label={group.label} className="space-y-2 pb-1">
                  <h3 className="flex items-center gap-1.5 px-1 pt-1 text-[11px] font-medium text-muted-foreground">{group.label}<span className="tabular-nums opacity-70">{group.items.length}</span></h3>
                  {group.items.map((item) => card(item, id))}
                </section>)
                : stackStartedChats(items, 'unread', (item) => startedByOfActivity(item.row)).map((entry) => entry.kind === 'stack'
                  ? <Stack key={entry.key} startedBy={entry.startedBy} count={entry.items.length} holdOpen={entry.items.some((item) => item.key === current)}>{entry.items.map((item) => card(item, id, false))}</Stack>
                  : card(entry.item, id))}
            </div>
          </section>;
        })}
      </div>
    </div>
    {chatId && <BoardChat chatId={chatId} columnLabel={run.column ? COLUMN[run.column].label : 'Chat'} place={run.place}
      answerPlace={run.answerPlace} onGo={go} onShow={showBoardChat} onClose={closeChat} onFull={run.full}
      onSettle={run.item?.turnStatus?.needsYou && run.item.chatId === chatId ? () => actions.settle(run.item!) : null}
      onArchive={run.item && actions.archiver(run.item)} onLeft={run.left} />}
  </div>;
}

/** Siblings one chat started, folded into one card with a link to it. */
function Stack({ startedBy, count, holdOpen, children }: { startedBy: StartedBy; count: number; holdOpen: boolean; children: ReactNode }) {
  const [opened, setOpened] = useState(false);
  // Going through the column brings a folded chat up, and its card has to be there to come back to.
  const open = opened || holdOpen;
  return <div className={cn('relative', !open && 'pb-2')} data-started-stack={startedBy.address}>
    {!open && <>
      <div aria-hidden className="absolute inset-x-3 bottom-0 h-4 rounded-b-lg border border-border bg-card" />
      <div aria-hidden className="absolute inset-x-1.5 bottom-1 h-4 rounded-b-lg border border-border bg-card" />
    </>}
    <Card padding="xs" shadow className="relative">
      <StartedGroupHeading startedBy={startedBy} count={count} open={open} onToggle={() => setOpened(!open)} onPick={closeTaskBoard} />
    </Card>
    {open && <div className="ml-2 mt-1.5 flex flex-col gap-2 border-l border-border pl-2">{children}</div>}
  </div>;
}

/** The tabs of an item with a reply you haven't read. */
function unreadTabs({ row }: WorkItem): string[] {
  if (row.kind === 'agent') return [row.id];
  return [row.session, ...(row.session.otherTabs ?? [])].filter(isSessionUnread).map((tab) => tab.id);
}

/** What a card or the open chat can do to its chat without a reply. `finish` moves the open chat on. */
function useWorkActions(finish: (key: string) => void) {
  const markRead = useMarkSessionRead();
  const settleAsk = useSettleAsk();
  const { archive } = useArchiveExecution();
  const read = (item: WorkItem) => { for (const id of unreadTabs(item)) markRead.mutate(id); };
  return {
    read,
    settle: (item: WorkItem) => {
      const { chatId: id, turnStatus } = item;
      if (!turnStatus) return;
      settleAsk.mutate({ id, at: turnStatus.at, settled: true });
      read(item);
      finish(item.key);
      toast('Taken off Needs you', {
        description: turnStatus.line,
        duration: TAKE_BACK_MS,
        action: { label: 'Undo', onClick: () => settleAsk.mutate({ id, at: turnStatus.at, settled: false }) },
      });
    },
    /** Null for a main chat, which isn't archived from here. */
    archiver: (item: WorkItem) => {
      if (item.row.kind === 'agent') return null;
      const { session } = item.row;
      return () => {
        finish(item.key);
        void archive({ id: session.id, executionId: session.executionId, workspaceId: session.workspaceId, label: workItemIdentity(item).title });
      };
    },
  };
}

/**
 * The run through a column behind the open chat (`BoardRun`): where it is,
 * and where it goes once the chat on screen is answered, settled or archived.
 * The open chat is in the address, so a reload picks up at the same chat.
 */
function useRun(chatId: string | null, shown: WorkColumns, everything: WorkColumns, loading: boolean) {
  const qc = useQueryClient();
  const navigation = useWorkNavigation();
  const activity = useWorkActivity();
  const [run, setRun] = useState<BoardRun | null>(null);
  const items = useMemo(() => new Map(WORK_COLUMNS.flatMap((column) => everything[column].map((item) => [item.key, item] as const))), [everything]);

  if (!chatId && run) setRun(null);
  // Opened from the address: go on through the column the chat is in now.
  if (chatId && !run && !loading) {
    const column = WORK_COLUMNS.find((id) => everything[id].some((item) => holds(item, chatId)));
    const key = column && everything[column].find((item) => holds(item, chatId))!.key;
    setRun(column && key ? startRun(everything, column, key) : { column: 'needsYou', keys: shown.needsYou.map((item) => item.key), current: null, seen: [], done: [] });
  }

  const place = run ? runPlace(run, shown, everything) : { position: 0, total: 0, previous: null, next: null, afterDone: null };
  const show = useCallback((key: string) => {
    const item = items.get(key);
    if (!item) return;
    setRun((prev) => prev && visitRun(prev, key));
    showBoardChat(item.chatId);
  }, [items]);

  // Answering resolves after the click that sent it, so it reads where things stand by then.
  const latest = useRef({ run, items, shown, everything });
  useEffect(() => { latest.current = { run, items, shown, everything }; });

  /** Done with a chat: bring up the next, or go back to the board after the last. */
  const finish = useCallback((key: string) => {
    const now = latest.current;
    if (!now.run) return;
    const after = finishInRun(now.run, key);
    setRun(after);
    if (now.run.current !== key) return;
    const next = runPlace(after, now.shown, now.everything).afterDone;
    if (next) {
      setRun(visitRun(after, next));
      showBoardChat(now.items.get(next)!.chatId);
    } else {
      showBoardChat(null);
      toast.success(`That was the last one in ${COLUMN[after.column].label}`);
    }
  }, []);

  const answerPlace = useMemo<AnswerPlace>(() => ({
    sentFrom: 'board_chat',
    onAnswered: (id, kind) => {
      const { run: now, items: known } = latest.current;
      const item = now?.current ? known.get(now.current) : undefined;
      // Writing to a chat that's working steers it, and you may well go on. Only an answer moves on.
      if (!now || !item || !holds(item, id) || (now.column !== 'needsYou' && now.column !== 'finished')) return;
      if (kind === 'request' && (qc.getQueryData<unknown[]>(['session', id, 'pending-input'])?.length ?? 0) > 1) return;
      const { title } = workItemIdentity(item);
      finish(item.key);
      toast('Sent', {
        description: title,
        duration: TAKE_BACK_MS,
        action: { label: 'Go back', onClick: () => {
          setRun((prev) => (prev ? visitRun(prev, item.key) : startRun(latest.current.everything, now.column, item.key)));
          showBoardChat(id);
        } },
      });
    },
  }), [finish, qc]);

  return {
    run,
    current: run?.current ?? null,
    column: run?.column ?? null,
    item: run?.current ? items.get(run.current) ?? null : null,
    place,
    answerPlace,
    go: show,
    finish,
    open: (item: WorkItem, column: WorkColumnId) => {
      setRun(startRun(shown, column, item.key));
      showBoardChat(item.chatId);
    },
    close: useCallback(() => { showBoardChat(null); }, []),
    /** The chat's own page. The board's address stays behind it in history, so Back returns here. */
    full: (id: string) => {
      if (activity.activeSessionId === id) closeTaskBoard();
      else navigation.openExecution(id);
    },
    /** The chat archived itself (its git chip, its menu): on to the next, and off the page underneath if it's there too. */
    left: (workspaceId: string | null) => {
      if (activity.activeSessionId === chatId) navigation.leaveChat?.(workspaceId);
      if (run?.current) finish(run.current);
      else showBoardChat(null);
    },
  };
}

/** Whether a chat is one of an item's tabs. */
function holds({ row, chatId }: WorkItem, id: string): boolean {
  return chatId === id || row.id === id || (row.kind === 'execution' && !!row.session.otherTabs?.some((tab) => tab.id === id));
}
