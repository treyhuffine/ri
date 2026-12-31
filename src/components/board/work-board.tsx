'use client';

import { useCallback, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { CheckCheck } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/system/button';
import { Card } from '@/components/system/card';
import { IconButton } from '@/components/system/icon-button';
import { NearScreen } from '@/components/workspaces/near-screen';
import { StartedGroupHeading } from '@/components/workspaces/started-group-heading';
import { HOTKEYS, matchesHotkey } from '@/constants/commands';
import type { AnswerPlace } from '@/contexts/answered-context';
import { useWorkNavigation } from '@/contexts/work-context';
import { useActivityBuckets } from '@/hooks/use-activity-buckets';
import { useArchiveExecution } from '@/hooks/use-archive-execution';
import { stillWaiting, useUndoArchive } from '@/hooks/use-execution';
import { useMarkSessionRead, useMarkSessionUnread, useRailSessions, useSettleAsk, useWorkspaces } from '@/hooks/use-workspaces';
import { startedByOfActivity } from '@/lib/sessions/activity-buckets';
import { stackStartedChats, type StartedBy } from '@/lib/sessions/started-by';
import {
  BOARD_COLUMNS, WORK_COLUMNS, answeredCard, boardColumns, finishInRun, hasMovedOn, holdAnswered, holdOpenCard, ofAgent, runPlace, startRun, visitRun, workColumns,
  type AnsweredCard, type BoardColumnId, type BoardRun, type WorkColumnId, type WorkColumns, type WorkItem,
} from '@/lib/sessions/work-board';
import { isSessionUnread } from '@/lib/utils/session-sort';
import { cn } from '@/lib/utils';
import { BoardChat } from './board-chat';
import { BoardMotion } from './board-motion';
import { WorkCard, workItemIdentity } from './work-card';

const COLUMN: Record<WorkColumnId, { label: string; dot: string; empty: string }> = {
  needsYou: { label: 'Needs you', dot: 'bg-amber-500', empty: 'Nothing is waiting on you' },
  finished: { label: 'Finished', dot: 'bg-blue-500', empty: 'Nothing new to read' },
  working: { label: 'Working', dot: 'bg-emerald-500', empty: 'No agent is working' },
  quiet: { label: 'Quiet', dot: 'bg-muted-foreground', empty: '' },
};
/** Long enough to see what was sent or taken off, and take it back. */
const TAKE_BACK_MS = 8_000;
/** As long as an answered card waits for its agent to start before it's taken at its word. */
const ANSWERED_MS = 8_000;
/** A card's height before it has ever been drawn. */
const CARD_HEIGHT = 92;

/**
 * Home's Board (docs/home-tabs.md): every chat that wants something from you,
 * has finished, or is running, a few lines each. A click slides the chat over
 * the board, and Reply opens a box on the one card you're answering, so there's
 * one thing open at a time and the rest is only to read.
 */
export function WorkBoard({ chatId, agent, onShowChat }: {
  /** The chat open over the board. It's in the address (`?home=board&chat=`). */
  chatId: string | null;
  /** The one agent whose chats it shows (`BoardAgentFilter`), or null for everyone's. */
  agent: { id: string; name: string } | null;
  onShowChat: (chatId: string | null) => void;
}) {
  const { recent, all } = useActivityBuckets();
  const rail = useRailSessions();
  const agents = useWorkspaces({ status: 'active' });
  const recentColumns = useMemo(() => boardColumns(recent, all), [recent, all]);
  const allColumns = useMemo(() => workColumns(all), [all]);
  /** Columns showing their older chats too, for this visit. */
  const [older, setOlder] = useState<readonly BoardColumnId[]>([]);
  const shown = useMemo<WorkColumns>(() => ({ ...recentColumns, ...Object.fromEntries(older.map((id) => [id, allColumns[id]])) }), [recentColumns, allColumns, older]);
  /** The card whose answer is open, as it was: the answer goes to the chat you opened it for. */
  const [replying, setReplying] = useState<WorkItem | null>(null);
  const agentId = agent?.id ?? null;
  const loading = rail.isPending || agents.isPending;
  const error = rail.isError || agents.isError;

  const boardRef = useRef<HTMLDivElement>(null);
  const keepFocus = useKeptFocus(boardRef);
  const onScrolled = useKeptScroll(boardRef, loading);
  const { answered, hold, showingRef } = useAnswered(allColumns);
  const run = useRun(chatId, agent, ofAgent(shown, agentId), allColumns, loading, onShowChat, hold);
  const { open, go, close, finish, current, column } = run;
  const drawn = useMemo(() => ofAgent(holdAnswered(holdOpenCard(shown, run.run, run.item), answered), agentId), [shown, run.run, run.item, answered, agentId]);
  useEffect(() => { showingRef.current = drawn; });
  const actions = useWorkActions(finish);

  /** Focus goes back to the card, or its column once the card has left it, so the keyboard keeps its place. */
  const focusCard = useCallback((key: string | null, from: WorkColumnId | null) => {
    requestAnimationFrame(() => {
      const board = boardRef.current;
      const card = key && board?.querySelector<HTMLElement>(`[data-board-card="${CSS.escape(key)}"] [data-board-open]`);
      (card || (from && board?.querySelector<HTMLElement>(`[data-column="${from}"]`)))?.focus({ preventScroll: !card });
    });
  }, []);
  const closeChat = useCallback(() => { close(); focusCard(current, column); }, [close, focusCard, current, column]);
  const closeReply = useCallback(() => { setReplying(null); focusCard(replying?.key ?? null, null); }, [focusCard, replying]);
  useEscape(chatId ? closeChat : replying ? closeReply : null);

  const card = (now: WorkItem, id: BoardColumnId) => {
    // Another of its tabs can come to be the one behind the card while you type. What's open stays the one you're answering.
    const item = replying?.key === now.key && replying.chatId !== now.chatId ? replying : now;
    const onSent = () => {
      keepFocus(item.key);
      setReplying(null);
      // The other one still waits on you, so the card isn't done.
      if (item === now) { hold(item.key); finish(item.key, item.chatId); }
    };
    const leaving = (act: () => void) => () => { keepFocus(item.key); act(); };
    const archive = actions.archiver(item);
    return <NearScreen key={item.key} estimate={CARD_HEIGHT} atOnce>
      {() => <WorkCard item={item} column={id} open={run.visible?.key === item.key} replying={replying?.key === item.key && id !== 'working'} sent={answered.has(item.key)}
        onOpen={() => { setReplying(null); open(item, id); }} onReplying={(on) => (on ? setReplying(item) : closeReply())}
        onSent={onSent} onSettle={leaving(() => actions.settle(item))} onRead={leaving(() => actions.read(item))} onArchive={archive && leaving(archive)} />}
    </NearScreen>;
  };

  return <div data-work-board className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-background">
    {error && <div role="alert" className="px-4 py-2 text-xs text-destructive">
      Your chats could not be refreshed. <Button type="button" onClick={() => void Promise.all([rail.refetch(), agents.refetch()])} variant="link" size="sm">Try again</Button>
    </div>}
    <BoardMotion board={boardRef} still={!run.settled} layout={BOARD_COLUMNS.map((id) => drawn[id].map((item) => item.key).join(' ')).join('|')}
      view={`${agentId ?? ''}|${older.join(' ')}`}>
    <div ref={boardRef} className="mx-auto flex min-h-0 w-full max-w-[104rem] flex-1 gap-4 overflow-x-auto px-4"
      // The board around the cards puts the chat away, as it does a note slid over a page.
      onClick={(e) => { if (chatId && e.target instanceof Element && !e.target.closest('[data-board-card], button, a, textarea')) closeChat(); }}>
      {BOARD_COLUMNS.map((id) => {
        const { label, dot, empty } = COLUMN[id];
        const items = drawn[id];
        const hidden = ofAgent(allColumns, agentId)[id].length - ofAgent(recentColumns, agentId)[id].length;
        const showsOlder = older.includes(id);
        return <section key={id} aria-label={label} tabIndex={-1} data-column={id} className="group flex min-h-0 min-w-[13rem] flex-1 flex-col rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-ring">
          <div className="flex h-10 shrink-0 items-center gap-2 px-1 pt-1">
            <span aria-hidden className={cn('size-2 shrink-0 rounded-full', dot)} />
            <h2 className="text-[13px] font-semibold text-foreground">{label}</h2>
            <span className="flex-1 text-[13px] tabular-nums text-muted-foreground">{items.length || ''}</span>
            {id === 'finished' && items.length > 1 && (
              <IconButton type="button" size="sm" reveal label="Mark all as read" onClick={() => items.forEach(actions.read)}><CheckCheck /></IconButton>
            )}
          </div>
          <div data-board-list={id} onScroll={onScrolled} className="scrolls-down min-h-0 flex-1 space-y-2 pb-4 [scrollbar-width:none]">
            {loading && !items.length ? <div aria-busy="true" aria-label={`Loading ${label}`} className="h-20 animate-pulse rounded-xl bg-muted" /> : null}
            {!loading && !error && !items.length && <p className="px-1 py-2 text-[13px] text-muted-foreground">{agent ? `Nothing from ${agent.name}` : empty}</p>}
            {id === 'needsYou'
              // An ask never folds away under the chat that started it: each one waits on you by itself.
              ? items.map((item) => card(item, id))
              : stackStartedChats(items, 'unread', (item) => startedByOfActivity(item.row)).map((entry) => entry.kind === 'stack'
                ? <Stack key={entry.key} startedBy={entry.startedBy} keys={entry.items.map((item) => item.key)} holdOpen={entry.items.some((item) => item.key === current)}>{entry.items.map((item) => card(item, id))}</Stack>
                : card(entry.item, id))}
            {hidden > 0 && <Button type="button" variant="ghost" size="sm" data-board-older onClick={() => setOlder((ids) => (showsOlder ? ids.filter((other) => other !== id) : [...ids, id]))}>
              {showsOlder ? 'Hide older' : `Show ${hidden} older`}
            </Button>}
          </div>
        </section>;
      })}
    </div>
    </BoardMotion>
    {chatId && <BoardChat chatId={chatId} columnLabel={column ? COLUMN[column].label : 'Chat'} line={run.visible?.turnStatus?.line ?? null} place={run.place}
      answerPlace={run.answerPlace} onGo={go} onShow={onShowChat} onClose={closeChat} onFull={run.full}
      onSettle={run.visible?.turnStatus?.needsYou && run.visible.chatId === chatId ? () => actions.settle(run.visible!) : null}
      onArchive={run.visible && actions.archiver(run.visible)} onLeft={run.left} />}
  </div>;
}

/** How far down each column was, for the next time the board is on screen. A chat's own page takes its place, and coming back finds yours. */
const scrolledTo = new Map<string, number>();
function useKeptScroll(board: RefObject<HTMLElement | null>, loading: boolean) {
  const restored = useRef(false);
  useLayoutEffect(() => {
    if (loading || restored.current) return;
    restored.current = true;
    for (const list of board.current?.querySelectorAll<HTMLElement>('[data-board-list]') ?? []) list.scrollTop = scrolledTo.get(list.dataset.boardList!) ?? 0;
  }, [board, loading]);
  return useCallback(({ currentTarget: list }: { currentTarget: HTMLElement }) => {
    if (restored.current) scrolledTo.set(list.dataset.boardList!, list.scrollTop);
  }, []);
}

/**
 * The keyboard's place, when what it was on goes away: the box a reply was
 * sent from, or a whole card that was taken off. It goes to the card, else to
 * the one now where that was, else to the column.
 */
function useKeptFocus(board: RefObject<HTMLElement | null>) {
  const kept = useRef<{ key: string; column: HTMLElement; at: number } | null>(null);
  const cardsOf = (column: HTMLElement) => [...column.querySelectorAll<HTMLElement>('[data-board-card]')];
  useEffect(() => {
    const from = kept.current;
    if (!from || document.activeElement !== document.body) return;
    const cards = cardsOf(from.column);
    const own = cards.find((card) => card.dataset.boardCard === from.key);
    const card = own ?? cards[Math.min(from.at, cards.length - 1)];
    (card?.querySelector<HTMLElement>('[data-board-open]') ?? from.column).focus();
    if (!own) kept.current = null;
  });
  return useCallback((key: string) => {
    const focused = document.activeElement;
    const card = focused?.closest<HTMLElement>('[data-board-card]');
    const column = card?.closest<HTMLElement>('[data-column]');
    // A click has the pointer to go on from.
    kept.current = card && column && board.current?.contains(column) && card.dataset.boardCard === key && focused!.matches(':focus-visible')
      ? { key, column, at: cardsOf(column).indexOf(card) } : null;
  }, [board]);
}

/** What's typed in a field, so Esc never takes words with it. */
function fieldText(field: HTMLElement): string {
  return (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement ? field.value : field.textContent ?? '').trim();
}

/**
 * Esc puts away what's open here, the chat first. It listens before the
 * message box, which keeps every Esc for itself, so it leaves alone a field
 * with words in it, the terminal, and any menu or window that's open.
 */
function useEscape(putAway: (() => void) | null) {
  const latest = useRef(putAway);
  useEffect(() => { latest.current = putAway; });
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!latest.current || !matchesHotkey(e, HOTKEYS.slideoutBack) || e.defaultPrevented || e.isComposing) return;
      const target = e.target instanceof HTMLElement ? e.target : null;
      const field = target?.closest<HTMLElement>('input, textarea, [contenteditable="true"]');
      if (target?.closest('.xterm') || (field && fieldText(field))) return;
      if (document.querySelector('[role="dialog"][data-state="open"], [role="menu"][data-state="open"], [role="listbox"][data-state="open"]')) return;
      e.preventDefault();
      e.stopPropagation();
      latest.current();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);
}

/** Siblings one chat started, folded into one card with a link to it. */
function Stack({ startedBy, keys, holdOpen, children }: { startedBy: StartedBy; keys: readonly string[]; holdOpen: boolean; children: ReactNode }) {
  const [opened, setOpened] = useState(false);
  // Going through the column brings a folded chat up, and its card has to be there to come back to.
  const open = opened || holdOpen;
  return <div data-started-stack={startedBy.address} data-stack-cards={keys.join(' ')}>
    <Card padding="xs"><StartedGroupHeading startedBy={startedBy} count={keys.length} open={open} onToggle={() => setOpened(!open)} /></Card>
    {open && <div className="ml-3 mt-2 flex flex-col gap-2">{children}</div>}
  </div>;
}

/** The tabs of an item with a reply you haven't read. */
function unreadTabs({ row }: WorkItem): string[] {
  if (row.kind === 'agent') return [row.id];
  return [row.session, ...(row.session.otherTabs ?? [])].filter(isSessionUnread).map((tab) => tab.id);
}

/**
 * Cards answered from here whose agents haven't started yet, kept where they
 * were until they show up somewhere else (`holdAnswered`), or long enough
 * passes that they aren't going to.
 */
function useAnswered(columns: WorkColumns) {
  const [answered, setAnswered] = useState<ReadonlyMap<string, AnsweredCard>>(() => new Map());
  /** The columns as last drawn, so a card is kept as it looked. */
  const showingRef = useRef(columns);
  const waiting = [...answered].filter(([key, card]) => !hasMovedOn(columns, key, card));
  if (waiting.length < answered.size) setAnswered(new Map(waiting));
  const hold = useCallback((key: string) => {
    const card = answeredCard(showingRef.current, key);
    if (!card) return;
    setAnswered((prev) => new Map(prev).set(key, card));
    setTimeout(() => setAnswered((prev) => (prev.get(key) === card ? new Map([...prev].filter(([other]) => other !== key)) : prev)), ANSWERED_MS);
  }, []);
  return { answered, hold, showingRef };
}

/** What a card or the open chat can do to its chat without a reply. `finish` moves the open chat on. */
function useWorkActions(finish: (key: string, answered?: string) => void) {
  const markRead = useMarkSessionRead();
  const markUnread = useMarkSessionUnread();
  const settleAsk = useSettleAsk();
  const { archive } = useArchiveExecution();
  const undoArchive = useUndoArchive();
  const read = (item: WorkItem) => { for (const id of unreadTabs(item)) markRead.mutate(id); };
  return {
    read,
    settle: (item: WorkItem) => {
      const { chatId: id, turnStatus } = item;
      if (!turnStatus) return;
      const { at, line } = turnStatus;
      // Only the tab that asked: news in another is still news.
      const wasUnread = unreadTabs(item).includes(id);
      settleAsk.mutateAsync({ id, at, settled: true }).then(({ turnStatus: now }) => {
        // Answered somewhere else meanwhile, or it has asked something else since, which stays.
        if (now?.at !== at) { if (now) toast('It has something new for you', { description: now.line }); return; }
        if (wasUnread) markRead.mutate(id);
        finish(item.key, id);
        toast('Taken off Needs you', {
          description: line,
          duration: TAKE_BACK_MS,
          action: { label: 'Undo', onClick: () => {
            settleAsk.mutate({ id, at, settled: false });
            if (wasUnread) markUnread.mutate(id);
          } },
        });
      }, () => { /* It says so, and the ask is back. */ });
    },
    /** Null for a main chat, which isn't archived from here. */
    archiver: (item: WorkItem) => {
      if (item.row.kind === 'agent') return null;
      const { session } = item.row;
      const { title } = workItemIdentity(item);
      return () => {
        finish(item.key);
        // Clearing its folder away can take a while, and its card is already gone.
        const said = toast.loading('Archiving…', { description: title });
        void archive({ id: session.id, executionId: session.executionId, workspaceId: session.workspaceId, label: title }).then((archived) => {
          if (archived) toast('Archived', { id: said, description: title, duration: TAKE_BACK_MS, action: { label: 'Undo', onClick: () => undoArchive.mutate(session.id) } });
          else toast.dismiss(said);
        });
      };
    },
  };
}

/**
 * The run through a column behind the open chat (`BoardRun`): where it is,
 * and where it goes once the chat on screen is answered, settled or archived.
 * The open chat is in the address, so a reload picks up at the same chat.
 */
function useRun(chatId: string | null, agent: { id: string; name: string } | null, shown: WorkColumns, everything: WorkColumns, loading: boolean, showChat: (chatId: string | null) => void, hold: (key: string) => void) {
  const qc = useQueryClient();
  const navigation = useWorkNavigation();
  const [run, setRun] = useState<BoardRun | null>(null);
  const items = useMemo(() => new Map(WORK_COLUMNS.flatMap((column) => everything[column].map((item) => [item.key, item] as const))), [everything]);

  // Which chats are stopped or running lands a render after the chats do (`useRailContextHydrate`),
  // and a place taken before that would put a stopped one last.
  const settled = useDeferredValue(!loading, false);

  if (!chatId && run) setRun(null);
  // Another agent's chats: go on through those, from the chat that's open.
  const [ranFor, setRanFor] = useState(agent?.id);
  if (ranFor !== agent?.id) {
    setRanFor(agent?.id);
    if (run?.current) setRun(startRun(shown, run.column, run.current));
  }
  // Opened from the address: go on through the column the chat is in now.
  if (chatId && !run && settled) {
    const column = WORK_COLUMNS.find((id) => everything[id].some((item) => holds(item, chatId)));
    const key = column && everything[column].find((item) => holds(item, chatId))!.key;
    setRun(column && key ? startRun(ofAgent(everything, agent?.id ?? null), column, key) : { column: 'needsYou', keys: shown.needsYou.map((item) => item.key), current: null, seen: [], done: [] });
  }

  // The open card, as it last was: reading an agent's main chat takes it off every list.
  const [opened, setOpened] = useState<WorkItem | null>(null);
  const live = run?.current ? items.get(run.current) : undefined;
  if (live && live !== opened) setOpened(live);
  const item = live ?? (opened && opened.key === run?.current ? opened : null);
  /** The card of the chat on screen, which a link can take to one that isn't the run's. */
  const visible = !chatId ? null : item && holds(item, chatId) ? item : [...items.values()].find((one) => holds(one, chatId)) ?? null;
  const elsewhere = !!chatId && !!item && !holds(item, chatId);

  const place = run ? { ...runPlace(run, shown, everything), ...(elsewhere && { position: 0 }) } : { position: 0, total: 0, previous: null, next: null, afterDone: null };
  const show = useCallback((key: string) => {
    const item = items.get(key);
    if (!item) return;
    setRun((prev) => prev && visitRun(prev, key));
    showChat(item.chatId);
  }, [items, showChat]);

  // Answering resolves after the click that sent it, so it reads where things stand by then. Null once the board is gone.
  const latest = useRef<{ chatId: string | null; run: BoardRun | null; item: WorkItem | null; visible: WorkItem | null; items: typeof items; shown: WorkColumns; everything: WorkColumns } | null>(null);
  useEffect(() => { latest.current = { chatId, run, item, visible, items, shown, everything }; });
  useEffect(() => () => { latest.current = null; }, []);

  /** Done with a chat: bring up the next, or go back to the board after the last. `answered` is the tab it was, when that's known: another tab you've gone to since stays. */
  const finish = useCallback((key: string, answered?: string) => {
    const now = latest.current;
    if (!now?.run) return;
    const after = finishInRun(now.run, key);
    setRun(after);
    // You're looking at another one, which stays.
    if (now.visible?.key !== key || (answered && now.chatId !== answered)) return;
    if (now.run.current !== key) {
      // One a link led to: back to the chat with the link.
      if (now.item) showChat(now.item.chatId);
      return;
    }
    const next = runPlace(after, now.shown, now.everything).afterDone;
    if (next) {
      setRun(visitRun(after, next));
      showChat(now.items.get(next)!.chatId);
    } else {
      showChat(null);
      toast.success(agent ? `That was the last one from ${agent.name}` : `That was the last one in ${COLUMN[after.column].label}`);
    }
  }, [agent, showChat]);

  const answerPlace = useMemo<AnswerPlace>(() => ({
    sentFrom: 'board_chat',
    onAnswered: (id, kind) => {
      const now = latest.current;
      if (!now || (kind === 'request' && stillWaiting(qc, id))) return;
      const { run: going, item: answered } = now;
      // You've gone on, or put it away, or it's one a link led to: its card says it was sent, and you stay where you are.
      if (!going || !answered || !holds(answered, id) || now.chatId !== id) {
        const other = [...now.items.values()].find((one) => holds(one, id));
        if (other) hold(other.key);
        return;
      }
      // Writing to a chat that's working steers it, and you may well go on. Only an answer moves on.
      if (going.column !== 'needsYou' && going.column !== 'finished') return;
      const { title } = workItemIdentity(answered);
      hold(answered.key);
      finish(answered.key);
      toast('Sent', {
        description: title,
        duration: TAKE_BACK_MS,
        action: { label: 'Go back', onClick: () => {
          setRun((prev) => (prev ? visitRun(prev, answered.key) : latest.current && startRun(latest.current.everything, going.column, answered.key)));
          showChat(id);
        } },
      });
    },
  }), [finish, hold, qc, showChat]);

  return {
    run,
    /** The board has loaded, with which chats are stopped and running. */
    settled,
    current: run?.current ?? null,
    column: run?.column ?? null,
    item,
    visible,
    place,
    answerPlace,
    go: show,
    finish,
    open: (item: WorkItem, column: WorkColumnId) => {
      setRun(startRun(shown, column, item.key));
      showChat(item.chatId);
    },
    close: useCallback(() => { showChat(null); }, [showChat]),
    /** The chat's own page. The board's address stays behind it in history, so Back returns here. */
    full: navigation.openExecution,
    /** The chat archived itself (its git chip, its menu): on to the next. */
    left: () => {
      if (visible) finish(visible.key);
      else showChat(elsewhere ? item.chatId : null);
    },
  };
}

/** Whether a chat is one of an item's tabs. */
function holds({ row, chatId }: WorkItem, id: string): boolean {
  return chatId === id || row.id === id || (row.kind === 'execution' && !!row.session.otherTabs?.some((tab) => tab.id === id));
}
