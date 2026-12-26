'use client';
/**
 * The composer's send button and its menu (docs/message-queue.md,
 * docs/send-later.md), split like Slack's and Gmail's: the button sends, and
 * the arrow beside it opens the menu. The menu answers one question, "when
 * does this message go?":
 *
 * - While the chat works, or waits out a usage limit: Queue, Send now and
 *   Send later.
 * - While it works in Persistent: Send, Queue and Send later. The button
 *   sends, since that turn may stay open for hours (docs/persistent-mode.md).
 * - While it's idle: Send and Send later.
 *
 * Right-click on the button opens the same menu. A touch screen has no
 * arrow, as Slack's phone app has none: pressing and holding the button is
 * the phone's way in, and every target there stays 40px. Send later turns it into the time picker in place, with Repeat
 * and History. Picking a time sends the message then (`onSendLater`), or,
 * with nothing written yet, sets the box to send then.
 */
import { useRef, useState, type ReactNode } from 'react';
import { ArrowUp, ChevronDown, ChevronRight, ListEnd, Loader2 } from 'lucide-react';
import { Button } from '@/components/system/button';
import { MenuAction } from '@/components/system/menu-action';
import { Popover, PopoverAnchor, PopoverContent, PopoverTrigger } from '@/components/system/popover';
import { Kbd } from '@/components/ui/kbd';
import { Tip } from '@/components/ui/tip';
import { SendLaterPicker } from '@/components/chat-ui/queue/send-later-picker';
import { sendNowHint } from '@/components/chat-ui/queue/message-queue-strip';
import { whenAt } from '@/components/chat-ui/queue/send-later-time';
import type { SendLaterChoice } from '@/components/chat-ui/queue/send-later-repeat';
import { HOTKEYS } from '@/constants/commands';
import type { HarnessId } from '@/lib/harness/registry';

/** How long a touch holds the button before its menu opens instead of sending. */
const HOLD_MS = 450;

type Page = 'menu' | 'picker';

export function ComposerSendControl({
  state,
  canSend,
  sending,
  touch,
  hasPendingUploads,
  takesMessagesMidTurn,
  limit,
  waitUntil,
  onSend,
  onSendLater,
  history,
}: {
  /** Idle and persistent send. Working queues behind the turn. Waiting queues for a usage limit's reset. */
  state: 'idle' | 'working' | 'persistent' | 'waiting';
  canSend: boolean;
  sending: boolean;
  touch: boolean;
  hasPendingUploads: boolean;
  takesMessagesMidTurn: boolean;
  /** The usage limit the chat waits out, for the picker's "When Claude resets". */
  limit?: { harness: HarnessId; resumeAt: string | null; limit: string | null } | null;
  /** When a waiting chat's queued message goes. */
  waitUntil?: string | null;
  onSend: (mode: 'auto' | 'queue' | 'now') => void;
  /** Send later, once or on repeat. Without it the menu has no Send later, and an idle button has no arrow. */
  onSendLater?: (choice: SendLaterChoice) => void;
  /** This chat's History in the picker, and how to show one of its messages. */
  history?: { sessionId: string; onShow: (eventId: string) => void };
}) {
  const [page, setPage] = useState<Page | null>(null);
  const holdTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const held = useRef(false);
  const queues = state === 'working' || state === 'waiting';
  // The arrow shows whenever the menu has something in it.
  const hasMenu = state !== 'idle' || !!onSendLater;

  /** Right-click or a held touch: the menu for the message written. */
  const openMenu = () => {
    if (!canSend || !hasMenu) return;
    setPage('menu');
  };
  const close = () => setPage(null);
  const cancelHold = () => {
    if (holdTimer.current) clearTimeout(holdTimer.current);
    holdTimer.current = null;
  };

  const queueRow = (
    <MenuAction
      density="compact"
      size={touch ? 'touch' : undefined}
      disabled={!canSend}
      onClick={() => { close(); onSend('queue'); }}
      label="Queue"
      description={state === 'waiting' && waitUntil ? `Sends ${whenAt(waitUntil)}, after the limit resets` : 'Sends when this turn finishes'}
      // In Persistent that key sends.
      trailing={touch || state === 'persistent' ? undefined : <Kbd>{HOTKEYS.queueMessage.label}</Kbd>}
    />
  );
  const sendNowRow = (
    <MenuAction
      density="compact"
      size={touch ? 'touch' : undefined}
      disabled={!canSend}
      onClick={() => { close(); onSend('now'); }}
      label="Send now"
      description={state === 'waiting' ? 'Tries it now. It may hit the limit again' : sendNowHint(true, !takesMessagesMidTurn)}
      trailing={touch ? undefined : <Kbd>{HOTKEYS.sendMessageNow.label}</Kbd>}
    />
  );
  const sendRow = (
    <MenuAction
      density="compact"
      size={touch ? 'touch' : undefined}
      disabled={!canSend}
      onClick={() => { close(); onSend('now'); }}
      label="Send"
      description={state === 'persistent' ? 'The agent reads it while it works' : undefined}
      trailing={touch ? undefined : <Kbd>{HOTKEYS.sendMessage.label}</Kbd>}
    />
  );
  const laterRow = onSendLater && (
    <MenuAction
      density="compact"
      size={touch ? 'touch' : undefined}
      onClick={() => setPage('picker')}
      label="Send later"
      description="Pick a time. It waits on your Home"
      trailing={<ChevronRight size={14} aria-hidden className="text-muted-foreground" />}
    />
  );

  const button: ReactNode = queues ? (
    <Tip label={state === 'waiting' ? 'Queue for the reset' : 'Queue'} shortcut={touch ? undefined : HOTKEYS.queueMessage.label}>
      <Button
        type="button"
        // As Enter does. Only the menu's Queue has a command wait that Ri does itself (`doneByRi`).
        onClick={() => onSend('auto')}
        disabled={!canSend}
        aria-label="Queue message"
        variant="primary"
        icon
        size={touch ? 'touch' : 'sm'}
      >
        {sending ? <Loader2 size={13} className="animate-spin" /> : <ListEnd size={13} />}
      </Button>
    </Tip>
  ) : (
    <Tip
      label={hasPendingUploads ? 'Waiting for upload to finish…' : 'Send'}
      shortcut={hasPendingUploads ? undefined : touch ? HOTKEYS.sendMessageAnywhere.label : HOTKEYS.sendMessage.label}
    >
      <Button
        type="button"
        onClick={() => onSend('auto')}
        disabled={!canSend}
        aria-label="Send message"
        variant="primary"
        icon
        size={touch ? 'touch' : 'sm'}
      >
        {sending ? <Loader2 size={13} className="animate-spin" /> : <ArrowUp size={13} />}
      </Button>
    </Tip>
  );

  return (
    <Popover open={page !== null} onOpenChange={(open) => setPage(open ? 'menu' : null)}>
      {/* The menu hangs from the whole control, so it has a place on a phone
          too, where there's no arrow and a hold opens it. */}
      <PopoverAnchor asChild>
        <span
          data-slot="send-split"
          className="inline-flex"
          // Right-click, or a held touch, opens the menu instead of sending.
          onContextMenu={(event) => {
            if (touch || !hasMenu) return;
            event.preventDefault();
            openMenu();
          }}
          onPointerDown={(event) => {
            if (event.pointerType === 'mouse' || !canSend || !hasMenu) return;
            cancelHold();
            held.current = false;
            holdTimer.current = setTimeout(() => {
              held.current = true;
              navigator.vibrate?.(8);
              openMenu();
            }, HOLD_MS);
          }}
          onPointerUp={cancelHold}
          onPointerLeave={cancelHold}
          onPointerCancel={cancelHold}
          onClickCapture={(event) => {
            // The release that ends a hold doesn't also send.
            if (!held.current) return;
            held.current = false;
            event.preventDefault();
            event.stopPropagation();
          }}
          style={{ WebkitTouchCallout: 'none', WebkitUserSelect: 'none', userSelect: 'none' }}
        >
          {button}
          {hasMenu && !touch && (
            <PopoverTrigger asChild>
              <Tip label="More ways to send">
                <Button type="button" variant="primary" icon size="sm" aria-label="More ways to send">
                  <ChevronDown aria-hidden className="ri-disclosure-chevron" />
                </Button>
              </Tip>
            </PopoverTrigger>
          )}
        </span>
      </PopoverAnchor>
      <PopoverContent
        side="top"
        align="end"
        sideOffset={6}
        padding="xs"
        className={page === 'picker' ? 'w-72' : 'w-64'}
        // A held touch has no keyboard to move: nothing to focus, and no ring.
        onOpenAutoFocus={touch ? (event) => event.preventDefault() : undefined}
      >
        {page === 'picker' ? (
          <SendLaterPicker
            limit={limit}
            touch={touch}
            autoFocus={!touch}
            onBack={() => setPage('menu')}
            onPick={(at) => {
              close();
              onSendLater?.({ kind: 'once', at });
            }}
            onRepeat={(repeat) => {
              close();
              onSendLater?.({ kind: 'repeat', repeat });
            }}
            history={history && { sessionId: history.sessionId, onShow: (eventId) => { close(); history.onShow(eventId); } }}
          />
        ) : (
          <>
            {queues ? <>{queueRow}{sendNowRow}</> : <>{sendRow}{state === 'persistent' && queueRow}</>}
            {laterRow}
          </>
        )}
      </PopoverContent>
    </Popover>
  );
}
