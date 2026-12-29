'use client';
import { PopoverPrimitive } from '@/components/system/popover';
import { MenuAction } from '@/components/system/menu-action';

import { Field } from '@/components/system/field';

import { IconButton } from '@/components/system/icon-button';

import { Button } from '@/components/system/button';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';

import { Plus, X, List, Loader2, Check } from 'lucide-react';
import {
  DndContext,
  closestCenter,
  MouseSensor,
  TouchSensor,
  KeyboardSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
} from '@dnd-kit/core';
import {
  SortableContext,
  horizontalListSortingStrategy,
  arrayMove,
  useSortable,
  sortableKeyboardCoordinates,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { generateKeyBetween } from 'fractional-indexing';
import {
  useExecutionChats,
  useCloseExecutionChat,
  useUpdateSession,
} from '@/hooks/use-execution';
import { sessionsApi, type ExecutionChatHistoryEntry } from '@/lib/api/sessions';
import { useWorkNavigation } from '@/contexts/work-context';
import { isSessionUnread, latestActivityAt } from '@/lib/utils/session-sort';
import { backfillSortKeys } from '@/lib/utils/bucket-placement';
import { timestampEpoch } from '@/lib/utils/timestamps';
import { chatTitle, placeholderTitleClass } from '@/lib/sessions/chat-title';
import { cn } from '@/lib/utils';
import { Tip } from '@/components/ui/tip';
import { TAB_ACTIVITY_LABEL, TabActivityDot, useTabActivity } from './tab-activity';

type ChatHistoryData = { sessions: ExecutionChatHistoryEntry[] };

function formatWhen(iso: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}

/**
 * Total order for the open tabs. Manually-ordered tabs (a `tabSortKey`,
 * a fractional index) sort first among themselves; unordered tabs — a
 * brand-new chat before it's ever been dragged — fall to the right in
 * creation order. Once anything is dragged the whole visible set gets
 * backfilled keys, so the mixed state is transient.
 */
export function byTabOrder(a: ExecutionChatHistoryEntry, b: ExecutionChatHistoryEntry): number {
  const ak = a.tabSortKey;
  const bk = b.tabSortKey;
  if (ak != null && bk != null) return ak < bk ? -1 : ak > bk ? 1 : 0;
  if (ak != null) return -1;
  if (bk != null) return 1;
  return timestampEpoch(a.startedAt) - timestampEpoch(b.startedAt);
}

/**
 * Chat tab strip — THE management surface for an execution's chats. Sits
 * between the execution HUD and the transcript in both the mobile and
 * desktop subtrees. Parallel chats on one worktree are the normal working
 * mode ("new chat" never closes anything), so the strip is always visible
 * for execution chats, like a browser's tab bar.
 *
 * - One tab per open (non-archived) chat plus the chat being viewed. Click
 *   switches; a switch never disturbs the worktree, terminal, or pane
 *   layout (those are execution-keyed, not chat-keyed). Drag to reorder —
 *   the manual order persists (`tabSortKey`, fractional index). By touch,
 *   press and hold a tab to pick it up; a plain swipe scrolls the strip.
 * - Each tab speaks for itself, the one you're on included: amber pulse =
 *   waiting on your answer, emerald pulse = working, sky ring = a background
 *   task (tab-activity.tsx). The bar above says only what's true for the
 *   whole chat. Primary dot + semibold = unread activity since last view, on
 *   tabs you aren't looking at.
 * - X closes: harness torn down, row archived. Closing the current tab
 *   lands on the most recent open sibling first. A lone tab has no X.
 * - Double-click a tab to rename the chat (`chat_sessions.label` — never
 *   the execution's title, which is edited in the header).
 * - The leading "All chats" button (list icon + count) opens a COMPLETE
 *   jump-list of every chat on this execution (open tabs included, current
 *   one marked), with "New chat" as its first row. Navigating from it never
 *   removes a chat from the list. Opening an archived chat there reactivates
 *   it via the view's auto-resume, graduating it back into a tab.
 * - Only the tabs scroll. + follows the last tab and pins to the edge once
 *   the tabs overflow, with a fade on whichever edge hides tabs.
 *
 * Freshness: the chat list is keyed by EXECUTION, so switching chats reuses
 * one stable cache entry (no blank flash, no per-chat duplicate queries) and
 * `isCurrent` is recomputed here from the viewed `sessionId`. The global
 * session stream invalidates it on any session change, with a 30s poll as
 * belt-and-suspenders for the executor's in-memory `running` flag.
 *
 * Mounted twice by design (mobile + desktop subtrees, see
 * project_composer_double_mount). Both instances observe the same query,
 * and edit state is per-instance + interaction-driven, so the hidden
 * mount stays inert.
 */
export function ExecutionChatTabs({
  sessionId,
  executionId,
  settingUp = false,
  onNewChat,
  newChatPending,
}: {
  /** The chat currently being viewed. */
  sessionId: string;
  /** The execution these chats belong to (stable across chat switches). */
  executionId: string;
  /** Its folder isn't ready, so a first message sent there is still waiting to run. */
  settingUp?: boolean;
  onNewChat?: () => void;
  newChatPending?: boolean;
}) {
  const { openExecution } = useWorkNavigation();
  const qc = useQueryClient();
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const [edges, setEdges] = useState<ScrollEdges>({ left: false, right: false });
  const updateEdges = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    const next = readEdges(el);
    setEdges((prev) => (prev.left === next.left && prev.right === next.right ? prev : next));
  }, []);
  const { data } = useExecutionChats(executionId, sessionId, { refetchInterval: 30_000 });
  const closeChat = useCloseExecutionChat();
  const updateSession = useUpdateSession();

  // Inline rename (double-click a tab). `editingId` is the chat being
  // renamed; `draft` holds the in-flight text.
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draft, setDraft] = useState('');

  const sensors = useSensors(
    // Small drag starts a reorder; a plain click (no movement) still
    // switches, and a double-click still renames.
    useSensor(MouseSensor, { activationConstraint: { distance: 5 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 250, tolerance: 5 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  // Warm EVERY sibling chat's full session row on mount so navigating to
  // one — a tab click or a pick from the history menu — switches instantly.
  // A cold session row makes ExecutionView drop to its full-view skeleton
  // AND makes the worktree-scoped panels (file tree, viewer, terminal)
  // blank to their "no scope yet" state until `useSession` resolves the
  // execution id — which reads as the whole session reloading. Archived
  // chats are prefetched here too (not lazily on menu-open) so a dropdown
  // pick gets the same generous lead time a tab does; warming only on
  // menu-open raced the click on slower machines. Prefetch dedupes by key,
  // so the double mount and repeated renders are harmless.
  const prefetchIds = [
    ...new Set((data?.sessions ?? []).filter((s) => s.id !== sessionId).map((s) => s.id)),
  ];
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => {
    for (const cid of prefetchIds) {
      void qc.prefetchQuery({
        queryKey: ['session', cid],
        queryFn: () => sessionsApi.get(cid),
        staleTime: 30_000,
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [prefetchIds.join(','), sessionId]);

  // Keep the current tab in view (a chat you just created lands at the end),
  // and keep the edge fades honest as the strip resizes.
  const tabKey = (data?.sessions ?? []).map((s) => `${s.id}:${s.status}:${s.tabSortKey ?? ''}`).join(',');
  const hasData = !!data;
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    el.querySelector<HTMLElement>('[data-current="true"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    updateEdges();
  }, [sessionId, tabKey, updateEdges]);
  useEffect(() => {
    const el = scrollRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(updateEdges);
    ro.observe(el);
    return () => ro.disconnect();
  }, [updateEdges, hasData]);

  if (!data) return null;

  // `isCurrent` is recomputed from the viewed chat rather than trusted from
  // the server response — the cache entry is shared across every chat of
  // the execution, so the server's per-request flag would be stale for all
  // but whichever chat happened to fetch it.
  const entries = data.sessions.map((s) => ({ ...s, isCurrent: s.id === sessionId }));
  const open = entries.filter((s) => s.status === 'active' || s.isCurrent);
  const tabs = [...open].sort(byTabOrder);
  const dragEnabled = tabs.length > 1;

  // The dropdown is a COMPLETE jump-list of every chat on this execution —
  // open tabs included — so navigating to one never drops it from the list
  // (the prior version listed only archived chats, and opening one made it
  // vanish). Server order is hotness, which reads as a "recent chats" menu.

  const handleClose = (entry: ExecutionChatHistoryEntry) => {
    if (entry.isCurrent) {
      // Land on the most recent remaining open chat BEFORE archiving the
      // one being viewed, so the view never points at a closed chat (the
      // auto-resume would just flip it right back on).
      const fallback = tabs.filter((t) => t.id !== entry.id).at(-1);
      if (!fallback) return;
      openExecution(fallback.id);
    }
    closeChat.mutate(entry.id);
  };

  const commitRename = (id: string, current: string | null) => {
    const next = draft.trim() || null;
    setEditingId(null);
    setDraft('');
    if (next === (current ?? null)) return; // no-op
    updateSession.mutate(
      { id, label: next },
      // The hook invalidates ['session', id]; the strip reads the
      // execution chat-list projection, so refresh that too.
      {
        onSuccess: () =>
          qc.invalidateQueries({
            predicate: (q) => q.queryKey[0] === 'execution' && q.queryKey[2] === 'chats',
          }),
      },
    );
  };

  const cacheKey = ['execution', executionId, 'chats'] as const;

  const handleDragEnd = (event: DragEndEvent) => {
    const { active, over } = event;
    if (!over || active.id === over.id) return;
    const oldIndex = tabs.findIndex((t) => t.id === active.id);
    const newIndex = tabs.findIndex((t) => t.id === over.id);
    if (oldIndex === -1 || newIndex === -1) return;

    // Backfill any null keys in the current visible order first, so the
    // moved tab lands between two real neighbors (generateKeyBetween(null,
    // null) would collide across drags). Mirrors the task-list reorder.
    const keyed = tabs.map((t) => ({ id: t.id, sortKey: t.tabSortKey }));
    const normalized = backfillSortKeys(keyed);
    const normPatches: { id: string; sortKey: string }[] = [];
    for (let i = 0; i < tabs.length; i++) {
      if (tabs[i].tabSortKey !== normalized[i].sortKey) {
        normPatches.push({ id: tabs[i].id, sortKey: normalized[i].sortKey! });
      }
    }

    const reordered = arrayMove(normalized, oldIndex, newIndex);
    const prevKey = newIndex > 0 ? reordered[newIndex - 1].sortKey : null;
    const nextKey = newIndex < reordered.length - 1 ? reordered[newIndex + 1].sortKey : null;
    const movedKey = generateKeyBetween(prevKey, nextKey);
    const movedId = active.id as string;

    // Optimistic: write the new keys into the shared execution chat-list
    // cache so the strip re-sorts instantly. Roll back on error.
    const nextKeys = new Map<string, string>();
    normPatches.forEach((p) => nextKeys.set(p.id, p.sortKey));
    nextKeys.set(movedId, movedKey);
    const prevData = qc.getQueryData<ChatHistoryData>(cacheKey);
    qc.setQueryData<ChatHistoryData>(cacheKey, (old) =>
      old
        ? {
            sessions: old.sessions.map((s) =>
              nextKeys.has(s.id) ? { ...s, tabSortKey: nextKeys.get(s.id)! } : s,
            ),
          }
        : old,
    );

    const patches = [...normPatches.filter((p) => p.id !== movedId), { id: movedId, sortKey: movedKey }];
    Promise.all(patches.map((p) => sessionsApi.update(p.id, { tabSortKey: p.sortKey })))
      .then(() =>
        qc.invalidateQueries({
          predicate: (q) => q.queryKey[0] === 'execution' && q.queryKey[2] === 'chats',
        }),
      )
      .catch(() => {
        if (prevData) qc.setQueryData(cacheKey, prevData);
      });
  };

  // The list button's dot is for unread chats you can't already see as a
  // tab (closed or archived), so an open tab's own dot isn't signalled twice.
  const hiddenUnread = entries.some((s) => !s.isCurrent && isSessionUnread(s) && !tabs.some((t) => t.id === s.id));

  return (
    <div
      data-slot="chat-tabs"
      className="flex h-9 flex-shrink-0 items-center gap-0.5 border-b border-border bg-background px-1.5"
    >
      {/* All chats leads the strip and never scrolls: overview first, then
          the open tabs, then + for a new one. New chat is also its first row,
          since the list is where you look for a chat before starting one. */}
      <ExecutionChatsMenu
        entries={entries}
        onOpen={openExecution}
        onNewChat={onNewChat}
        newChatPending={newChatPending}
        unreadElsewhere={hiddenUnread}
      />

      <span aria-hidden className="mx-1 h-4 w-px flex-shrink-0 bg-border" />

      {/* Only the tabs scroll. The strip shrinks to fit, so + sits right
          after the last tab while there's room and pins to the edge once the
          tabs overflow. A soft fade marks whichever edge hides tabs. */}
      <div
        data-slot="chat-tabs-scroll"
        ref={scrollRef}
        onScroll={updateEdges}
        className="no-scrollbar flex min-w-0 flex-shrink items-center gap-0.5 overflow-x-auto"
        style={edgeFadeStyle(edges)}
      >
        <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={handleDragEnd}>
          <SortableContext items={tabs.map((t) => t.id)} strategy={horizontalListSortingStrategy}>
            {tabs.map((s) => (
              <ChatTab
                key={s.id}
                entry={s}
                starting={settingUp || s.running}
                canClose={tabs.length > 1}
                dragEnabled={dragEnabled}
                closing={closeChat.isPending}
                editing={editingId === s.id}
                draft={draft}
                onDraftChange={setDraft}
                onCommitRename={() => commitRename(s.id, s.label)}
                onCancelRename={() => {
                  setEditingId(null);
                  setDraft('');
                }}
                onStartRename={() => {
                  setEditingId(s.id);
                  setDraft(s.label ?? '');
                }}
                onActivate={() => {
                  if (!s.isCurrent) openExecution(s.id);
                }}
                onClose={() => handleClose(s)}
              />
            ))}
          </SortableContext>
        </DndContext>
      </div>
      {onNewChat && (
        <IconButton
          type="button"
          label="New chat"
          tooltip="New chat on this worktree"
          size="xs"
          focus="inside"
          variant="ghost"
          onClick={onNewChat}
          disabled={newChatPending}
          className="ml-0.5"
        >
          {newChatPending ? <Loader2 className="animate-spin" /> : <Plus />}
        </IconButton>
      )}
    </div>
  );
}

/** Which edges of a horizontally scrolling strip hide content. */
interface ScrollEdges {
  left: boolean;
  right: boolean;
}

type ChatsMenuEntry = ExecutionChatHistoryEntry & { isCurrent: boolean };

/**
 * "All chats": the list button (count, and a dot for unread chats you
 * can't already see) and its jump-list of every chat on the execution,
 * open tabs included, current one marked, in hotness order. The tab strip
 * leads with it, and a chat open beside an agent's main chat shows it when
 * the execution has more than one chat. `onNewChat` adds New chat as its
 * first row.
 */
export function ExecutionChatsMenu({
  entries,
  onOpen,
  onNewChat,
  newChatPending,
  unreadElsewhere,
}: {
  entries: ChatsMenuEntry[];
  onOpen: (chatId: string) => void;
  onNewChat?: () => void;
  newChatPending?: boolean;
  /** Dot the button for an unread chat that isn't on screen some other way. */
  unreadElsewhere: boolean;
}) {
  const [historyOpen, setHistoryOpen] = useState(false);
  const activityOf = useTabActivity();
  return (
    <PopoverPrimitive.Root open={historyOpen} onOpenChange={setHistoryOpen}>
      <PopoverPrimitive.Trigger asChild>
        <Tip label={`All chats on this execution (${entries.length})`}>
          <Button
            type="button"
            aria-label="All chats"
            focus="inside"
            variant="secondary"
            size="sm"
            className="relative flex flex-shrink-0 items-center gap-1.5"
          >
            <List size={12} />
            <span>{entries.length}</span>
            {unreadElsewhere && (
              <span aria-hidden className="absolute right-0.5 top-1 h-1.5 w-1.5 rounded-full bg-primary ring-2 ring-background" />
            )}
          </Button>
        </Tip>
      </PopoverPrimitive.Trigger>
      <PopoverPrimitive.Portal>
        <PopoverPrimitive.Content padding="xs"
          side="bottom"
          align="start"
          sideOffset={6}
          collisionPadding={12}
          className="z-50 max-h-[360px] w-[min(19rem,calc(100vw-1.5rem))] overflow-y-auto outline-none"
        >
          {onNewChat && (
            <>
              <MenuAction density="compact"
                type="button"
                disabled={newChatPending}
                onClick={() => {
                  setHistoryOpen(false);
                  onNewChat();
                }}
                className="flex w-full items-center gap-2 text-left"
              >
                {newChatPending ? <Loader2 size={12} className="animate-spin" /> : <Plus size={12} />}
                New chat
                <span className="ml-auto text-[10.5px] font-normal text-muted-foreground/75">same worktree</span>
              </MenuAction>
              <div className="my-1 h-px bg-border" />
            </>
          )}
          <div className="px-2 py-1.5 text-[10px] font-semibold text-muted-foreground/70">
            All chats
          </div>
          {entries.map((s) => {
            const unread = !s.isCurrent && isSessionUnread(s);
            const title = chatTitle(s, { own: true, untitled: 'Untitled chat' });
            return (
              <MenuAction selected={!!((s.isCurrent))} density="compact"
                key={s.id}
                type="button"
                onClick={() => {
                  if (!s.isCurrent) onOpen(s.id);
                  setHistoryOpen(false);
                }}
                className="flex w-full items-center gap-2 text-left"
              >
                <span className="flex min-w-0 flex-1 flex-col items-start gap-0.5">
                  <span className="flex w-full items-center gap-1.5">
                    {unread && (
                      <span aria-hidden className="h-1.5 w-1.5 flex-shrink-0 rounded-full bg-primary" />
                    )}
                    <span
                      className={cn(
                        'min-w-0 flex-1 truncate text-[12px] text-foreground',
                        unread ? 'font-semibold' : 'font-medium',
                        placeholderTitleClass(title.kind),
                      )}
                    >
                      {title.text}
                    </span>
                    <TabActivityDot activity={activityOf(s)} labelled className="h-1.5 w-1.5" />
                  </span>
                  <span className="text-[10.5px] text-muted-foreground/75">
                    {s.isCurrent ? (
                      'Current'
                    ) : (
                      <>
                        {unread && <span className="text-primary">Unread · </span>}
                        {s.status === 'archived' && 'Archived · '}
                        {formatWhen(latestActivityAt(s) ?? s.startedAt)}
                      </>
                    )}
                  </span>
                </span>
                {s.isCurrent && (
                  <Check size={12} className="flex-shrink-0 text-primary" strokeWidth={3} />
                )}
              </MenuAction>
            );
          })}
        </PopoverPrimitive.Content>
      </PopoverPrimitive.Portal>
    </PopoverPrimitive.Root>
  );
}

function readEdges(el: HTMLElement): ScrollEdges {
  return {
    left: el.scrollLeft > 1,
    right: el.scrollLeft + el.clientWidth < el.scrollWidth - 1,
  };
}

/** A mask that fades only the edges with hidden tabs behind them. */
function edgeFadeStyle(edges: ScrollEdges): React.CSSProperties | undefined {
  if (!edges.left && !edges.right) return undefined;
  const stops = [
    edges.left ? 'transparent 0, #000 28px' : '#000 0',
    edges.right ? '#000 calc(100% - 28px), transparent 100%' : '#000 100%',
  ].join(', ');
  const mask = `linear-gradient(to right, ${stops})`;
  return { maskImage: mask, WebkitMaskImage: mask };
}

function ChatTab({
  entry,
  starting,
  canClose,
  dragEnabled,
  closing,
  editing,
  draft,
  onDraftChange,
  onCommitRename,
  onCancelRename,
  onStartRename,
  onActivate,
  onClose,
}: {
  entry: ExecutionChatHistoryEntry;
  /** Its first message is on its way to the agent, or being worked on. */
  starting: boolean;
  canClose: boolean;
  dragEnabled: boolean;
  closing: boolean;
  editing: boolean;
  draft: string;
  onDraftChange: (v: string) => void;
  onCommitRename: () => void;
  onCancelRename: () => void;
  onStartRename: () => void;
  onActivate: () => void;
  onClose: () => void;
}) {
  // The chat you're looking at needs no dot, even while it's still unread
  // (leaving it or engaging reads it), so trust `isCurrent` over `lastViewedAt`.
  const unread = !entry.isCurrent && isSessionUnread(entry);
  const activity = useTabActivity()(entry);
  const { text: label, kind } = chatTitle(entry, { own: true, untitled: 'Untitled chat' });
  // Its title is on its way, so there's nothing to rename yet (`useChatRename`).
  const renameLocked = kind === 'standIn' && starting;
  const tooltip = [
    label,
    activity && TAB_ACTIVITY_LABEL[activity],
    formatWhen(latestActivityAt(entry) ?? entry.startedAt),
  ]
    .filter(Boolean)
    .join(' · ');

  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id: entry.id, disabled: !dragEnabled || editing });

  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
  };

  return (
    <div
      ref={setNodeRef}
      style={style}
      data-slot="chat-tab"
      data-current={entry.isCurrent ? 'true' : undefined}
      {...attributes}
      className={cn(
        'group flex h-7 flex-shrink-0 items-center rounded transition-colors',
        entry.isCurrent
          ? 'bg-muted text-foreground'
          : 'text-muted-foreground hover:bg-muted/50 hover:text-foreground',
        isDragging && 'z-10 opacity-60 shadow-lg',
      )}
    >
      {editing ? (
        <Field
          autoFocus
          value={draft}
          maxLength={120}
          onChange={(e) => onDraftChange(e.target.value)}
          onBlur={onCommitRename}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              onCommitRename();
            } else if (e.key === 'Escape') {
              e.preventDefault();
              e.stopPropagation();
              onCancelRename();
            }
          }}
          placeholder={label}
          className="mx-1 w-36"
          purpose="title"
          titleSize="inline"
          aria-label={'Chat title'}
        />
      ) : (
        <Tip label={tooltip}>
          <button
            type="button"
            aria-current={entry.isCurrent ? 'page' : undefined}
            onClick={onActivate}
            onDoubleClick={renameLocked ? undefined : onStartRename}
            // Drag the tab by its body (like a browser tab). MouseSensor's
            // 5px activation lets a plain click/double-click through. By touch,
            // a swipe scrolls the strip and a press-and-hold picks the tab up
            // (TouchSensor's delay), so the tab must leave panning to the
            // browser: `touch-none` here made the strip unscrollable on a phone.
            {...listeners}
            className={cn(
              'flex h-full min-w-0 touch-manipulation items-center gap-1.5 pl-2 text-[12px] font-medium',
              canClose ? 'pr-1' : 'pr-2',
              dragEnabled && 'cursor-grab active:cursor-grabbing',
            )}
          >
            {unread && <span aria-hidden className="h-1.5 w-1.5 flex-shrink-0 rounded-full bg-primary" />}
            <span className={cn('max-w-[9rem] truncate', unread && 'font-semibold', kind === 'standIn' && placeholderTitleClass(kind))}>{label}</span>
            <TabActivityDot activity={activity} className="h-1.5 w-1.5" />
          </button>
        </Tip>
      )}
      {canClose && !editing && (
        <IconButton
          type="button"
          label={'Close ' + label}
          size="xs"
          focus="inside"
          variant="ghost"
          onClick={onClose}
          disabled={closing}
          reveal={!entry.isCurrent}
          className="mr-1"
        >
          <X />
        </IconButton>
      )}
    </div>
  );
}
