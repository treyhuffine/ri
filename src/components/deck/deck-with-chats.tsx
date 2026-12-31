'use client';

import { useMemo, useState, type KeyboardEvent, type ReactNode } from 'react';
import { ArrowRight } from 'lucide-react';
import { useWorkActions } from '@/components/board/use-work-actions';
import { WorkCard } from '@/components/board/work-card';
import { Button } from '@/components/system/button';
import { useDashboard } from '@/contexts/dashboard-context';
import { useActivityBuckets } from '@/hooks/use-activity-buckets';
import { isDeckChat } from '@/lib/deck/entries';
import { hasMovedOn, holds, workColumns, type WorkItem } from '@/lib/sessions/work-board';
import type { DeckChat, WorkMode } from '@/types/dashboard';
import { DeckStack, type DeckStackProps } from './deck-stack';

export interface DeckFilters {
  areaId: string | null;
  workMode: WorkMode;
  dueToday: boolean;
}

/** As long as an answered chat stays on the deck, saying it was sent. */
const ANSWERED_MS = 8_000;

/**
 * The deck with the chats that wait on you among your tasks, in one order
 * (docs/deck-chats.md). Each is drawn from the chat as it is now and leaves
 * once it's answered, so the deck never asks for something already done. The
 * ones it leaves out are one click away on Board.
 */
export function DeckWithChats({ items, filters, empty, ...stack }: DeckStackProps & { filters: DeckFilters; empty: ReactNode }) {
  const { all } = useActivityBuckets();
  const columns = useMemo(() => workColumns(all), [all]);
  const { openExecution, openHomeTab } = useDashboard();
  /** The chat being answered on its card, as it was when you opened it. */
  const [replying, setReplying] = useState<WorkItem | null>(null);
  const { sent, hold } = useSent();
  const actions = useWorkActions(() => setReplying(null));

  const waiting = columns.needsYou;
  const cardOf = (chat: DeckChat): WorkItem | null => {
    const held = [...sent.values()].find((item) => holds(item, chat.chatId));
    if (held && !hasMovedOn(columns, held.key, { column: 'needsYou', item: held, order: [] })) return held;
    return waiting.find((item) => holds(item, chat.chatId)) ?? null;
  };
  const chats = new Map<string, WorkItem>();
  for (const card of items) {
    const item = isDeckChat(card) && cardOf(card);
    if (item && fits(item, filters)) chats.set(card.id, item);
  }
  const shown = items.filter((card) => !isDeckChat(card) || chats.has(card.id));
  const onDeck = new Set([...chats.values()].map((item) => item.key));
  const more = waiting.filter((item) => !onDeck.has(item.key)).length;

  const chatCard = (chat: DeckChat) => {
    const now = chats.get(chat.id)!;
    // The chat it was opened for, if another of its tabs has come to be the one that asks. Else as it is now.
    const item = replying?.key === now.key && replying.chatId !== now.chatId ? replying : now;
    return <div onKeyDown={(e) => { if (closes(e)) { e.stopPropagation(); setReplying(null); } }}>
      <WorkCard item={item} column="needsYou" open={false} replying={replying?.key === item.key} sent={sent.get(item.key) === item}
        deck={{
          // Written for what it asked this morning. A new ask speaks for itself.
          why: item.turnStatus?.at === chat.askedAt ? chat.rationale : null,
          onNotToday: () => stack.onNotToday(chat.id),
        }}
        onOpen={() => openExecution(item.chatId)} onReplying={(on) => setReplying(on ? item : null)}
        onSent={() => { hold(item); setReplying(null); }} onSettle={() => actions.settle(item)} onRead={() => {}} onArchive={actions.archiver(item)} />
    </div>;
  };

  return <>
    {shown.length ? <DeckStack {...stack} items={shown} chatCard={chatCard} /> : empty}
    {more > 0 && <div className="pl-6 pt-1">
      <Button type="button" variant="ghost" size="sm" data-deck-more className="-ml-2" onClick={() => openHomeTab('board')}>
        {more === 1 ? '1 more chat needs you' : `${more} more chats need you`}<ArrowRight />
      </Button>
    </div>}
  </>;
}

/** The deck's filters, read for a chat: its agent's area, and an ask that takes a real decision is deep work. */
function fits({ row, turnStatus }: WorkItem, { areaId, workMode, dueToday }: DeckFilters): boolean {
  if (dueToday) return false;
  if (areaId && (row.kind === 'agent' ? row.item.workspace.areaId : row.session.workspaceAreaId) !== areaId) return false;
  return !workMode || (turnStatus?.effort === 'block' ? 'deep' : 'light') === workMode;
}

/** Esc puts the answer away, and never with words in it. */
function closes(e: KeyboardEvent): boolean {
  return e.key === 'Escape' && !e.nativeEvent.isComposing && !(e.target instanceof HTMLTextAreaElement && e.target.value.trim());
}

/** Chats answered here, kept until their agent starts or long enough passes that it isn't going to. */
function useSent() {
  const [sent, setSent] = useState<ReadonlyMap<string, WorkItem>>(() => new Map());
  const hold = (item: WorkItem) => {
    setSent((prev) => new Map(prev).set(item.key, item));
    setTimeout(() => setSent((prev) => (prev.get(item.key) === item ? new Map([...prev].filter(([key]) => key !== item.key)) : prev)), ANSWERED_MS);
  };
  return { sent, hold };
}
