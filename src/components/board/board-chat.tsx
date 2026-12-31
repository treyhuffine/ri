'use client';

import { useEffect, useMemo } from 'react';
import { Archive, Check, ChevronLeft, ChevronRight, X } from 'lucide-react';
import { AgentBesideChat } from '@/components/agents/agent-beside-chat';
import { IconButton } from '@/components/system/icon-button';
import { HOTKEYS, matchesHotkey } from '@/constants/commands';
import { AnswerPlaceProvider, type AnswerPlace } from '@/contexts/answered-context';
import { WorkContext, useWorkActivity, useWorkNavigation, type WorkNavigation } from '@/contexts/work-context';
import { useDragResize } from '@/hooks/use-drag-resize';
import { useSession } from '@/hooks/use-execution';
import { useTouchFirst } from '@/hooks/use-touch-first';
import type { RunPlace } from '@/lib/sessions/work-board';
import { cn } from '@/lib/utils';
import { onceClicked } from './work-card';

const WIDTH_KEY = 'ri.board.chat.width';
const MIN_WIDTH = 420;
const MAX_WIDTH = 1100;
const DEFAULT_WIDTH = 660;

/**
 * A chat open over Board (docs/home-tabs.md): the chat itself, live, at the
 * right of the board it came from, which stays usable beside it. Previous and
 * next go through the column it was opened from, so a morning's answers are
 * one pass instead of a trip to each chat and back.
 *
 * It's part of the page, not a window over it, so a card can be clicked while
 * a chat is open.
 */
export function BoardChat({ chatId, columnLabel, line, place, answerPlace, onGo, onShow, onFull, onClose, onSettle, onArchive, onLeft }: {
  chatId: string;
  /** The column being gone through. */
  columnLabel: string;
  /** What its card says, so the chat you're in is plainly the card you opened. */
  line: string | null;
  place: RunPlace;
  answerPlace: AnswerPlace;
  onGo: (key: string) => void;
  /** Show another chat here: a link in this one, or one of its other tabs. */
  onShow: (chatId: string) => void;
  onFull: (chatId: string) => void;
  onClose: () => void;
  /** Set while the chat waits on something only the person can call done. */
  onSettle: (() => void) | null;
  onArchive: (() => void) | null;
  /** Something in the chat archived it. */
  onLeft: (workspaceId: string | null) => void;
}) {
  const touchFirst = useTouchFirst();
  const { size, isResizing, handleResizeStart } = useDragResize({
    edge: 'left', min: MIN_WIDTH, max: MAX_WIDTH, defaultSize: DEFAULT_WIDTH, storageKey: WIDTH_KEY,
  });
  const { data: session } = useSession(chatId);
  const navigation = useWorkNavigation();
  const activity = useWorkActivity();
  const routed = useMemo<WorkNavigation>(() => ({
    ...navigation,
    openExecution: onShow,
    // A link to one message needs the chat's history around it, which the full view has.
    openLinkedChat: (id, eventId) => (eventId ? (navigation.openLinkedChat ?? navigation.openExecution)(id, eventId) : onShow(id)),
    leaveChat: onLeft,
  }), [navigation, onShow, onLeft]);
  const executionId = session?.executionId ?? null;
  const routedActivity = useMemo(() => ({ ...activity, activeSessionId: chatId, activeExecutionId: executionId }), [activity, chatId, executionId]);

  const { previous, next } = place;
  useEffect(() => {
    // Before the message box sees it, where Option and a letter types a symbol.
    const onKey = (e: KeyboardEvent) => {
      const to = matchesHotkey(e, HOTKEYS.boardNextChat) ? next : matchesHotkey(e, HOTKEYS.boardPreviousChat) ? previous : undefined;
      if (to === undefined) return;
      e.preventDefault();
      e.stopPropagation();
      if (to) onGo(to);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [previous, next, onGo]);

  return (
    <div data-board-chat style={{ width: size }}
      className={cn(
        'absolute inset-y-0 right-0 z-20 flex min-w-0 max-w-full flex-col border-l border-border bg-background shadow-2xl',
        'motion-safe:animate-in motion-safe:duration-150 motion-safe:slide-in-from-right-8 motion-safe:fade-in-0',
      )}>
      <div role="separator" aria-orientation="vertical" aria-label="Resize the chat" onPointerDown={handleResizeStart}
        className={cn('absolute inset-y-0 -left-1 z-10 w-2 cursor-col-resize hover:bg-primary/20', isResizing && 'bg-primary/30')} />
      <div className="shrink-0 border-b border-border bg-muted/40 px-2 py-1">
      <div className="flex items-center gap-1">
        <IconButton type="button" size="sm" label="Previous chat" shortcut={touchFirst ? undefined : HOTKEYS.boardPreviousChat.label} disabled={!previous} onClick={() => previous && onGo(previous)}><ChevronLeft /></IconButton>
        <IconButton type="button" size="sm" label="Next chat" shortcut={touchFirst ? undefined : HOTKEYS.boardNextChat.label} disabled={!next} onClick={() => next && onGo(next)}><ChevronRight /></IconButton>
        <p className="min-w-0 flex-1 truncate px-1 text-xs text-muted-foreground" aria-live="polite">
          <span className="font-medium text-foreground">{columnLabel}</span>
          {place.position > 0 && <span className="tabular-nums"> · {place.position} of {place.total}</span>}
        </p>
        {onSettle && <IconButton type="button" size="sm" label="Done" tooltip="Done already. Takes it off Needs you without a reply" onClick={onceClicked(onSettle)}><Check /></IconButton>}
        {onArchive && <IconButton type="button" size="sm" label="Archive" onClick={onceClicked(onArchive)}><Archive /></IconButton>}
        <IconButton type="button" size="sm" label="Close chat" tooltip="Back to the board" shortcut={touchFirst ? undefined : 'Esc'} onClick={onClose}><X /></IconButton>
      </div>
      {line && <p data-board-line className="line-clamp-3 px-2 pb-1.5 pt-0.5 text-[13px] font-medium wrap-anywhere text-foreground">{line}</p>}
      </div>
      <WorkContext navigation={routed} activity={routedActivity}>
        <AnswerPlaceProvider value={answerPlace}>
          <div className="min-h-0 flex-1">
            <AgentBesideChat chatId={chatId} agent={null} active label="Chat over the board" autoFocus={!touchFirst}
              onOpenChat={onShow} onOpenFull={onFull} onClose={onClose} />
          </div>
        </AnswerPlaceProvider>
      </WorkContext>
    </div>
  );
}
