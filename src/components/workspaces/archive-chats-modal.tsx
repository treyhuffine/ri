'use client';

import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { Archive, ArrowLeft, ArrowUpRight, ChevronRight, Moon, Pin, Search } from 'lucide-react';
import { Button } from '@/components/system/button';
import { ChipButton } from '@/components/system/chip-button';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/system/dialog';
import { Field } from '@/components/system/field';
import { IconButton } from '@/components/system/icon-button';
import { SegmentedList, SegmentedRoot } from '@/components/system/segmented-control';
import { Checkbox } from '@/components/ui/checkbox';
import { Kbd } from '@/components/ui/kbd';
import { Tip } from '@/components/ui/tip';
import { HOTKEYS, matchesHotkey } from '@/constants/commands';
import { useDashboard } from '@/contexts/dashboard-context';
import { useArchiveMany } from '@/hooks/use-archive-execution';
import { useInactivity } from '@/hooks/use-inactivity';
import { useViewportTier } from '@/hooks/use-viewport-tier';
import { useRailSessions, useWorkspaces } from '@/hooks/use-workspaces';
import type { RailSession } from '@/lib/api/sessions';
import { coverAttachmentUrl } from '@/lib/attachments/view';
import { executionView } from '@/lib/client/active-view';
import {
  chatLastActive,
  filterCandidates,
  groupCandidates,
  easyIds,
  isEasyPick,
  isLive,
  isSettled,
  quickPick,
  rangeBetween,
  type ArchiveCandidate,
  type ArchiveGroup,
  type QuickPick,
} from '@/lib/sessions/archive-picks';
import { rollUpChat } from '@/lib/sessions/chat-rollup';
import { chatTitle, placeholderTitleClass } from '@/lib/sessions/chat-title';
import { formatInactiveAfter } from '@/lib/sessions/inactive';
import { cn } from '@/lib/utils';
import { formatAgo } from '@/lib/utils/relative-time';
import { AgentFilter } from './agent-filter';
import {
  clearArchiveSelection,
  closeArchiveChats,
  pruneArchiveSelection,
  selectForArchive,
  setArchiveAgent,
  setArchiveOrder,
  useArchiveChats,
} from './archive-chats-store';
import { ChatPreviewMessages } from './chat-preview-messages';
import { StatusPip } from './chat-status';
import { StartedMark } from './started-mark';
import { WorkspaceAvatar } from './workspace-avatar';

/** How long the pointer or the arrow keys rest on a chat before its messages load. */
const SETTLE_MS = 80;

/**
 * Archive chats: every chat that can be archived, with room to read them
 * (docs/rail.md, "Archiving many chats"). Titles and status lines show in
 * full on the left, and the chat you're on shows its latest messages on the
 * right, so what to archive can be decided without opening anything.
 *
 * Mounted once beside the dashboard's other windows. The archive runs from
 * here rather than the window, since the window closes on the click.
 */
export function ArchiveChatsModal() {
  const { open } = useArchiveChats();
  const archive = useArchiveMany();
  return (
    <Dialog open={open} onOpenChange={(next) => !next && closeArchiveChats()}>
      {/* Mounted only while open, so its order and filters start fresh. */}
      {open && <ArchiveChatsWindow onArchive={archive} />}
    </Dialog>
  );
}

function useCandidates() {
  const { data: rail } = useRailSessions();
  const { isInactive, afterDays } = useInactivity();
  const { streamingSessionIds, pendingInputSessionIds, backgroundSessionIds, activeSessionId, activeExecutionId } = useDashboard();
  // Placed by when each was last active as the window opened, so a chat that
  // gets a message meanwhile doesn't move from under the pointer.
  const [placed] = useState(() => new Map(rail?.sessions.map((s) => [s.id, chatLastActive(s)])));
  const candidates = useMemo(
    () =>
      (rail?.sessions ?? []).map((s): ArchiveCandidate => {
        const { dot, turnStatus, openTabId } = rollUpChat(s, pendingInputSessionIds, streamingSessionIds, backgroundSessionIds);
        return {
          id: s.id,
          title: chatTitle(s).text,
          agentId: s.workspaceId,
          agentName: s.workspaceName ?? 'Agent removed',
          turnStatus,
          dot,
          openTabId,
          lastActive: placed.get(s.id) ?? chatLastActive(s),
          inactive: isInactive(s),
          settled: isSettled(s),
          pinned: !!s.execution?.pinnedAt,
          open: s.id === activeSessionId || (!!s.executionId && s.executionId === activeExecutionId),
        };
      }),
    [rail?.sessions, isInactive, streamingSessionIds, pendingInputSessionIds, backgroundSessionIds, activeSessionId, activeExecutionId, placed],
  );
  const rows = useMemo(() => new Map(rail?.sessions.map((s) => [s.id, s])), [rail?.sessions]);
  return { loaded: !!rail, candidates, rows, afterDays };
}

function ArchiveChatsWindow({ onArchive }: { onArchive: (ids: readonly string[]) => Promise<void> }) {
  const { agentId, selected, order } = useArchiveChats();
  const { loaded, candidates, rows, afterDays } = useCandidates();
  const { data: agents } = useWorkspaces({ status: 'active' });
  const { setActiveView } = useDashboard();
  const phone = useViewportTier() === 'phone';
  const [now] = useState(() => Date.now());
  const [query, setQuery] = useState('');
  // What was selected when "N selected" was pressed, and the filters it set
  // aside. Fixed, so deselecting a chat there leaves its row in place to
  // select again.
  const [reviewing, setReviewing] = useState<{ ids: ReadonlySet<string>; query: string; agentId: string | null } | null>(null);
  const [activeId, setActiveId] = useState<string | null>(null);
  // The phone shows one side at a time.
  const [reading, setReading] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  /** The chat a Shift-click ranges from: the one last selected or deselected. */
  const anchor = useRef<string | null>(null);

  // Coming back to an earlier selection, let go of chats that have started
  // working since: archiving would stop them.
  const pruned = useRef(false);
  useEffect(() => {
    if (pruned.current || !loaded) return;
    pruned.current = true;
    const kept = new Set(candidates.filter((c) => !isLive(c)).map((c) => c.id));
    pruneArchiveSelection((id) => kept.has(id));
  }, [loaded, candidates]);

  const agentsWithChats = useMemo(() => {
    const ids = new Set(candidates.map((c) => c.agentId));
    return (agents ?? []).filter((a) => ids.has(a.id) || a.id === agentId);
  }, [agents, candidates, agentId]);
  // The filter is the agent they chose, even once its last chat has gone.
  // Widening to everyone's chats by itself would put them all under All.
  const agent = agentId
    ? agentsWithChats.find((a) => a.id === agentId) ?? { id: agentId, name: agents ? 'Agent removed' : 'Agent', emoji: null, attachments: null }
    : null;

  const listed = useMemo(() => {
    const found = filterCandidates(candidates, query, agentId);
    return reviewing ? found.filter((c) => reviewing.ids.has(c.id)) : found;
  }, [candidates, query, agentId, reviewing]);
  const groups = useMemo(
    () => groupCandidates(listed, order, { agentIds: (agents ?? []).map((a) => a.id), now }),
    [listed, order, agents, now],
  );
  const listedIds = useMemo(() => groups.flatMap((g) => g.chats.map((c) => c.id)), [groups]);
  const chosen = useMemo(() => candidates.filter((c) => selected.has(c.id)), [candidates, selected]);

  const active = listed.find((c) => c.id === activeId) ?? groups[0]?.chats[0] ?? null;
  const settledId = useSettled(active?.id ?? null);
  // On a phone a tap names the chat to read, so there's no pointer to wait out.
  const readId = phone ? active?.id : settledId;
  const read = candidates.find((c) => c.id === readId) ?? null;

  const rowElement = (id: string) => listRef.current?.querySelector<HTMLElement>(`[data-archive-row="${CSS.escape(id)}"]`);
  const focusRow = (id: string) => {
    const row = rowElement(id);
    row?.focus({ preventScroll: true });
    row?.scrollIntoView({ block: 'nearest' });
  };

  const toggle = useCallback(
    (id: string, range: boolean) => {
      const on = !selected.has(id);
      const ids = range ? rangeBetween(listedIds, anchor.current, id) : [id];
      selectForArchive(on && ids.length > 1 ? easyIds(listed, ids) : ids, on);
      anchor.current = id;
      setActiveId(id);
    },
    [selected, listed, listedIds],
  );

  // Pointing at a chat reads it. Only a pointer that moved: rows scrolling
  // under a still one (the arrow keys at work) aren't being pointed at.
  const pointer = useRef<{ x: number; y: number; timer?: number }>({ x: -1, y: -1 });
  useEffect(() => {
    const p = pointer.current;
    return () => window.clearTimeout(p.timer);
  }, []);
  const point = useCallback((id: string | null, at?: { clientX: number; clientY: number }) => {
    const p = pointer.current;
    if (at && at.clientX === p.x && at.clientY === p.y) return;
    if (at) Object.assign(p, { x: at.clientX, y: at.clientY });
    window.clearTimeout(p.timer);
    if (!id) return;
    p.timer = window.setTimeout(() => {
      setActiveId(id);
      // Keep one place: the keys carry on from the chat being read.
      const list = listRef.current;
      if (list?.contains(document.activeElement)) {
        list.querySelector<HTMLElement>(`[data-archive-row="${CSS.escape(id)}"]`)?.focus({ preventScroll: true });
      }
    }, SETTLE_MS);
  }, []);

  const submit = () => {
    if (chosen.length === 0) return;
    const ids = chosen.map((c) => c.id);
    closeArchiveChats();
    void onArchive(ids);
  };

  // Every selected chat, whatever the filters were showing: these are the ones
  // Archive takes. The filters start empty here and come back after.
  const review = () => {
    setReviewing({ ids: new Set(chosen.map((c) => c.id)), query, agentId });
    setQuery('');
    setArchiveAgent(null);
  };
  const endReview = () => {
    if (!reviewing) return;
    setQuery(reviewing.query);
    setArchiveAgent(reviewing.agentId);
    setReviewing(null);
  };

  const openChat = (chat: ArchiveCandidate) => {
    closeArchiveChats({ keepSelection: true });
    setActiveView(executionView(chat.openTabId));
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.defaultPrevented || e.nativeEvent.isComposing) return;
    // The agent filter's menu has its own search box, and React sends its keys here too.
    if (e.target !== searchRef.current && (e.target as HTMLElement).closest('input, [role="listbox"], [role="menu"]')) return;
    if (matchesHotkey(e, HOTKEYS.archiveSelected)) {
      e.preventDefault();
      submit();
      return;
    }
    const inSearch = e.target === searchRef.current;
    if (inSearch) {
      if ((e.key === 'ArrowDown' || e.key === 'Enter') && active) {
        e.preventDefault();
        focusRow(active.id);
      }
      return;
    }
    if (matchesHotkey(e, HOTKEYS.archiveSearch)) {
      e.preventDefault();
      searchRef.current?.focus();
    } else if (matchesHotkey(e, HOTKEYS.archiveSelectAll)) {
      e.preventDefault();
      selectForArchive(quickPick('all', listed).map((c) => c.id), true);
    }
  };

  const onListKeyDown = (e: KeyboardEvent) => {
    if (!active || e.metaKey || e.ctrlKey || e.altKey) return;
    // A row's own Read button keeps its Space and Enter.
    if ((e.key === ' ' || e.key === 'Enter') && (e.target as HTMLElement).closest('button')) return;
    if (e.key === ' ' || e.key === 'Enter') {
      e.preventDefault();
      toggle(active.id, e.shiftKey);
      return;
    }
    const step = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    // The keys have taken over from a pointer that just stopped on a chat.
    point(null);
    const next = listedIds[listedIds.indexOf(active.id) + step];
    if (!next) return;
    if (e.shiftKey) {
      selectForArchive(easyIds(listed, [active.id, next]), true);
      anchor.current = next;
    }
    setActiveId(next);
    focusRow(next);
  };

  const empty = !loaded
    ? 'Loading chats…'
    : query.trim() || reviewing
      ? 'No chats match.'
      : agent
        ? `No chats to archive in ${agent.name}.`
        : 'No chats to archive.';

  return (
    <DialogContent
      height={phone ? undefined : 'window'}
      placement={phone ? 'page' : 'center'}
      size="wide"
      padding="none"
      aria-describedby={undefined}
      className="flex max-w-6xl flex-col gap-0 overflow-hidden"
      onKeyDown={onKeyDown}
      onOpenAutoFocus={(e) => {
        // Straight to the list, so the arrows and Space work at once.
        if (!active) return;
        e.preventDefault();
        focusRow(active.id);
      }}
      // A stray click beside the window doesn't throw a selection away. Esc and Close do.
      onPointerDownOutside={(e) => {
        if (selected.size > 0) e.preventDefault();
      }}
      onEscapeKeyDown={(e) => {
        if (!query) return;
        e.preventDefault();
        setQuery('');
      }}
    >
      <DialogHeader padding="panel" closeSpace>
        <DialogTitle>Archive chats</DialogTitle>
      </DialogHeader>

      <div className={cn('flex flex-shrink-0 flex-col gap-2.5 border-b border-border px-5 pb-3', phone && reading && 'hidden')}>
        <div className="flex flex-wrap items-center gap-2">
          <Field
            ref={searchRef}
            type="search"
            leading={<Search />}
            className="min-w-[12rem] flex-1"
            aria-label="Filter chats"
            placeholder="Filter chats"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <AgentFilter
            agents={agentsWithChats}
            value={agent}
            onChange={setArchiveAgent}
            label={agent ? `Showing chats in ${agent.name}. Change agent` : 'Show one agent’s chats'}
            dialogInput={searchRef}
          />
          <SegmentedRoot mode="choice" value={order} onChange={setArchiveOrder}>
            <SegmentedList
              ariaLabel="Group chats"
              options={[
                { value: 'agent', label: 'By agent' },
                { value: 'oldest', label: 'By age' },
              ]}
            />
          </SegmentedRoot>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="mr-0.5 text-[12px] text-muted-foreground">Select</span>
          {afterDays !== null && (
            <PickChip pick="inactive" chats={listed} selected={selected} hint={`No activity for ${formatInactiveAfter(afterDays)}`}>
              Inactive
            </PickChip>
          )}
          <PickChip pick="settled" chats={listed} selected={selected} hint="The agent said it needs nothing from you">
            Nothing needed
          </PickChip>
          <PickChip pick="all" chats={listed} selected={selected} hint="Leaves out chats that are working, pinned or open" shortcut={HOTKEYS.archiveSelectAll.label}>
            All
          </PickChip>
        </div>
      </div>

      <div className="flex min-h-0 flex-1">
        <div
          ref={listRef}
          role="group"
          aria-label="Chats"
          onKeyDown={onListKeyDown}
          onPointerLeave={() => point(null)}
          className={cn(
            'relative min-h-0 min-w-0 flex-1 overflow-y-auto pb-2 md:max-w-[56%] md:flex-[0_0_56%] md:border-r md:border-border',
            phone && reading && 'hidden',
          )}
        >
          {groups.map((group) => (
            <GroupSection key={group.key} group={group} row={rows.get(group.chats[0]!.id)} selected={selected}>
              {group.chats.map((chat) => (
                <ChatRow
                  key={chat.id}
                  chat={chat}
                  row={rows.get(chat.id)}
                  showAgent={order !== 'agent'}
                  selected={selected.has(chat.id)}
                  active={chat.id === active?.id}
                  onToggle={toggle}
                  onPoint={point}
                  onRead={phone ? () => { setActiveId(chat.id); setReading(true); } : undefined}
                />
              ))}
            </GroupSection>
          ))}
          {groups.length === 0 && (
            <p className="px-6 py-16 text-center text-[13px] text-muted-foreground">
              {empty}
            </p>
          )}
        </div>

        <div className={cn('min-h-0 min-w-0 flex-1 flex-col', phone && !reading ? 'hidden' : 'flex')}>
          {/* On a phone it's drawn once it's being read: placed while hidden, it has no height to open at the newest message by. */}
          {read && (!phone || reading) && (
            <ChatPane
              chat={read}
              row={rows.get(read.id)}
              onOpen={() => openChat(read)}
              onBack={phone ? () => setReading(false) : undefined}
              selected={selected.has(read.id)}
              onToggle={() => toggle(read.id, false)}
            />
          )}
        </div>
      </div>

      <DialogFooter divider padding="panel" className="flex-row flex-wrap items-center gap-2">
        {/* Stays while reviewing, so letting every chat go still leaves a way back. */}
        {chosen.length > 0 || reviewing ? (
          <>
            <Tip label={reviewing ? 'Show every chat' : 'Show only these'}>
              <ChipButton
                pressed={!!reviewing}
                onClick={reviewing ? endReview : review}
              >
                <span className="tabular-nums">{chosen.length} selected</span>
              </ChipButton>
            </Tip>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                clearArchiveSelection();
                endReview();
              }}
            >
              Clear
            </Button>
            <SelectionNotes chosen={chosen} listedIds={listedIds} />
          </>
        ) : (
          <span className="hidden items-center gap-1.5 text-[11.5px] text-muted-foreground pointer-fine:flex">
            <Kbd>↑↓</Kbd> move <Kbd className="ml-2">Space</Kbd> select <Kbd className="ml-2">⇧ click</Kbd> select a range
          </span>
        )}
        <Tip label="Archive the selected chats" shortcut={HOTKEYS.archiveSelected.label}>
          <Button variant="primary" className="ml-auto" disabled={chosen.length === 0} onClick={submit}>
            <Archive size={14} />
            {chosen.length === 0 ? 'Archive' : `Archive ${chosen.length} chat${chosen.length === 1 ? '' : 's'}`}
          </Button>
        </Tip>
      </DialogFooter>
    </DialogContent>
  );
}

/** `value` once it has stayed the same for a moment. The first one counts at once. */
function useSettled(value: string | null): string | null {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = window.setTimeout(() => setSettled(value), SETTLE_MS);
    return () => window.clearTimeout(timer);
  }, [value]);
  return settled ?? value;
}

/** Selects a kind of chat in one click, among the ones listed. Pressed again with all of them selected, it lets them go. */
function PickChip({
  pick,
  chats,
  selected,
  hint,
  shortcut,
  children,
}: {
  pick: QuickPick;
  chats: readonly ArchiveCandidate[];
  selected: ReadonlySet<string>;
  hint: string;
  shortcut?: string;
  children: ReactNode;
}) {
  const ids = quickPick(pick, chats).map((c) => c.id);
  const all = ids.length > 0 && ids.every((id) => selected.has(id));
  return (
    <Tip label={hint} shortcut={shortcut}>
      <ChipButton pressed={all} disabled={ids.length === 0} onClick={() => selectForArchive(ids, !all)}>
        {children}
        <span className="tabular-nums opacity-60">{ids.length}</span>
      </ChipButton>
    </Tip>
  );
}

/**
 * One agent's chats, or one age's, under a check for all of them. The heading
 * stays in view while its chats scroll. Its check leaves out what every click
 * that takes many does (`isEasyPick`).
 */
function GroupSection({
  group,
  row,
  selected,
  children,
}: {
  group: ArchiveGroup;
  /** Any chat in the group, which carries its agent's picture. */
  row: RailSession | undefined;
  selected: ReadonlySet<string>;
  children: ReactNode;
}) {
  const easy = group.chats.filter(isEasyPick);
  const count = group.chats.filter((c) => selected.has(c.id)).length;
  const all = count === group.chats.length || (easy.length > 0 && easy.every((c) => selected.has(c.id)));
  const checked = all ? true : count > 0 ? ('indeterminate' as const) : false;
  const disabled = easy.length === 0 && count === 0;
  const toggleAll = () => {
    if (disabled) return;
    const off = all || easy.length === 0;
    selectForArchive((off ? group.chats : easy).map((c) => c.id), !off);
  };
  return (
    <section aria-label={group.label}>
      <div className="sticky top-0 z-10 bg-popover px-3 pt-1">
        <div
          role="checkbox"
          aria-checked={checked === 'indeterminate' ? 'mixed' : checked}
          aria-disabled={disabled || undefined}
          aria-label={`Select all in ${group.label}`}
          tabIndex={0}
          onClick={toggleAll}
          onKeyDown={(e) => {
            if (e.key !== 'Enter' && e.key !== ' ') return;
            e.preventDefault();
            e.stopPropagation();
            toggleAll();
          }}
          className={cn(
            'flex select-none items-center gap-2.5 rounded-md px-2 py-1.5',
            disabled ? 'cursor-default' : 'cursor-pointer hover:bg-muted/40',
          )}
        >
          <RowCheck checked={checked} className={cn(disabled && 'opacity-40')} />
          {group.agentId && row && <AgentAvatar row={row} />}
          <span className="min-w-0 truncate text-[12.5px] font-semibold text-foreground">{group.label}</span>
          <span className="flex-shrink-0 text-[11.5px] tabular-nums text-muted-foreground">
            {count > 0 ? `${count} of ${group.chats.length} selected` : group.chats.length}
          </span>
        </div>
      </div>
      <div className="space-y-px px-3">{children}</div>
    </section>
  );
}

/** What a chat is doing, in words. The list has the room, and archiving some of these matters. */
function stateWords({ dot, open }: ArchiveCandidate): string[] {
  return [
    ...(dot.isPending ? ['Waiting on you'] : dot.isStreaming ? ['Working'] : []),
    ...(dot.isBackground ? ['Running in the background'] : []),
    ...(dot.isUnread ? ['Unread'] : []),
    ...(open ? ['Open now'] : []),
  ];
}

function ChatRow({
  chat,
  row,
  showAgent,
  selected,
  active,
  onToggle,
  onPoint,
  onRead,
}: {
  chat: ArchiveCandidate;
  row: RailSession | undefined;
  showAgent: boolean;
  selected: boolean;
  /** The one the keys act on and the pane reads. */
  active: boolean;
  onToggle: (id: string, range: boolean) => void;
  onPoint: (id: string | null, at?: { clientX: number; clientY: number }) => void;
  /** Read it, where the pane isn't beside the list. */
  onRead?: () => void;
}) {
  if (!row) return null;
  const { kind } = chatTitle(row);
  const place = row.location && !row.location.isHome ? `On ${row.location.name}` : null;
  return (
    <div className="flex items-stretch">
      <div
        role="checkbox"
        aria-checked={selected}
        data-archive-row={chat.id}
        data-active={active || undefined}
        tabIndex={active ? 0 : -1}
        onClick={(e) => onToggle(chat.id, e.shiftKey)}
        onPointerMove={(e) => e.pointerType === 'mouse' && onPoint(chat.id, e)}
        className={cn(
          // Shift-click ranges, so it mustn't select the text between.
          'flex min-w-0 flex-1 cursor-pointer select-none items-start gap-2.5 rounded-md px-2 py-2 outline-none',
          'focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring',
          selected ? 'bg-primary/10' : active && !onRead && 'bg-muted/60',
          // The one in the pane beside the list, told apart from the rest of a selection.
          active && !onRead && 'ring-1 ring-inset ring-foreground/20',
        )}
      >
        <RowCheck checked={selected} className="mt-0.5" />
        <span className="min-w-0 flex-1">
          <span className="flex items-start gap-1.5">
            {row.startedBy && <StartedMark startedBy={row.startedBy} className="mt-1" />}
            <span
              className={cn(
                'min-w-0 flex-1 text-[13px] leading-snug [overflow-wrap:anywhere]',
                kind === 'title' ? 'font-medium text-foreground' : placeholderTitleClass(kind),
              )}
            >
              {chat.title}
            </span>
            <span className="flex flex-shrink-0 items-center gap-1 pt-px text-[11.5px] tabular-nums text-muted-foreground">
              {chat.inactive && <Moon size={10} className="opacity-70" aria-label="Inactive" />}
              {formatAgo(new Date(chatLastActive(row)).toISOString())}
            </span>
          </span>
          {chat.turnStatus && (
            <span
              className={cn(
                'mt-0.5 block text-[12px] leading-snug [overflow-wrap:anywhere]',
                chat.turnStatus.needsYou ? 'text-foreground/85' : 'text-muted-foreground',
              )}
            >
              {chat.turnStatus.line}
            </span>
          )}
          <RowFacts>
            {showAgent && (
              <span className="flex min-w-0 items-center gap-1">
                <AgentAvatar row={row} />
                <span className="truncate">{chat.agentName}</span>
              </span>
            )}
            {stateWords(chat).map((words, i) => (
              <span key={words} className="flex items-center gap-1">
                {i === 0 && <StatusPip {...chat.dot} />}
                {words}
              </span>
            ))}
            {chat.pinned && <span className="flex items-center gap-1"><Pin size={10} className="-rotate-45 fill-current" aria-hidden />Pinned</span>}
            {place && <span className="truncate">{place}</span>}
          </RowFacts>
        </span>
      </div>
      {onRead && (
        <IconButton label={`Read ${chat.title}`} variant="ghost" size="touch" className="self-center" onClick={onRead}>
          <ChevronRight />
        </IconButton>
      )}
    </div>
  );
}

/** The line of facts under a chat's title. Takes no room when there are none. */
function RowFacts({ children }: { children: ReactNode }) {
  return (
    <span className="mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[11px] text-muted-foreground empty:hidden">
      {children}
    </span>
  );
}

/** Drawn only. The row around it owns the click, so one click flips it once. */
function RowCheck({ checked, className }: { checked: boolean | 'indeterminate'; className?: string }) {
  return <Checkbox checked={checked} tabIndex={-1} aria-hidden className={cn('pointer-events-none', className)} />;
}

function AgentAvatar({ row }: { row: RailSession }) {
  return (
    <WorkspaceAvatar
      size="sm"
      wsImage={coverAttachmentUrl(row.workspaceAttachments)}
      wsEmoji={row.workspaceEmoji}
      wsName={row.workspaceName ?? 'Agent removed'}
    />
  );
}

/** What's worth knowing about the selection before it goes. */
function SelectionNotes({ chosen, listedIds }: { chosen: readonly ArchiveCandidate[]; listedIds: readonly string[] }) {
  const shown = new Set(listedIds);
  const live = chosen.filter(isLive).length;
  const unread = chosen.filter((c) => c.dot.isUnread).length;
  const hidden = chosen.filter((c) => !shown.has(c.id)).length;
  return (
    <span className="flex min-w-0 flex-wrap items-center gap-x-2.5 text-[11.5px] text-muted-foreground">
      {live > 0 && <span className="text-amber-600 dark:text-amber-400">{live} still working or waiting on you</span>}
      {unread > 0 && <span>{unread} unread</span>}
      {hidden > 0 && <span>{hidden} not shown here</span>}
    </span>
  );
}

/** The chat being read: its whole title and status line over its latest messages. */
function ChatPane({
  chat,
  row,
  selected,
  onOpen,
  onBack,
  onToggle,
}: {
  chat: ArchiveCandidate;
  row: RailSession | undefined;
  selected: boolean;
  onOpen: () => void;
  onBack?: () => void;
  onToggle: () => void;
}) {
  if (!row) return null;
  const tabs = 1 + (row.otherTabs?.length ?? 0);
  return (
    <>
      <div className="flex flex-shrink-0 flex-col gap-2 border-b border-border/60 px-5 py-3.5">
        {onBack && (
          <div className="flex items-center justify-between">
            <Button variant="ghost" size="sm" onClick={onBack} className="-ml-2">
              <ArrowLeft size={14} /> Chats
            </Button>
            <ChipButton pressed={selected} onClick={onToggle}>{selected ? 'Selected' : 'Select'}</ChipButton>
          </div>
        )}
        <div className="flex items-start gap-3">
          <h3 className="min-w-0 flex-1 text-[14px] font-semibold leading-snug text-foreground [overflow-wrap:anywhere]">{chat.title}</h3>
          <Button variant="secondary" size="sm" onClick={onOpen} className="flex-shrink-0">
            Open chat <ArrowUpRight size={13} />
          </Button>
        </div>
        <RowFacts>
          <span className="flex min-w-0 items-center gap-1">
            <AgentAvatar row={row} />
            <span className="truncate">{chat.agentName}</span>
          </span>
          <span>Last active {formatAgo(new Date(chatLastActive(row)).toISOString())}</span>
          {tabs > 1 && <span>{tabs} tabs</span>}
        </RowFacts>
        {chat.turnStatus && <p className="text-[12.5px] leading-snug text-foreground/85">{chat.turnStatus.line}</p>}
      </div>
      <ChatPreviewMessages sessionId={chat.openTabId} size="pane" />
    </>
  );
}
