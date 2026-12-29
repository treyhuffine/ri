'use client';

import { MessageResponse } from '@/components/ai-elements/message';
import { Skeleton } from '@/components/ui/skeleton';
import { useLoadOlderEvents, useSessionEvents } from '@/hooks/use-execution';
import { useReadUntilShown } from '@/hooks/use-read-until-shown';
import type { ChatEventRecord } from '@/lib/api/dto/records';
import { conversationText, pickConversationMessages } from '@/lib/executions/conversation';
import { cn } from '@/lib/utils';
import { Bot, User } from 'lucide-react';
import { useLayoutEffect, useMemo, useRef, useState } from 'react';

/** `hover` is the rail's card. `pane` is a full column, with text at reading size. */
export type PreviewSize = 'hover' | 'pane';

const MAX_PREVIEW_MESSAGES = 8;
/**
 * Height cap for every message except the newest, which renders in full.
 * Roughly eight lines at 11px — enough to recognize a turn without
 * letting one long paste bury the reply the preview is about.
 */
const OLDER_MESSAGE_MAX_HEIGHT = 108;
/** The pane's own top padding, kept above the message it opens on. */
const PANE_PADDING = 16;

/**
 * A chat's latest messages, read-only: what was asked and what was answered
 * (`pickConversationMessages`), without the work in between. The rail's hover
 * card and the Archive chats window share it.
 */
export function ChatPreviewMessages({ sessionId, size = 'hover' }: { sessionId: string; size?: PreviewSize }) {
  const { data: events, isLoading } = useSessionEvents(sessionId);
  const messages = useMemo(
    () => pickConversationMessages(events ?? [], MAX_PREVIEW_MESSAGES),
    [events],
  );
  const { loadOlder, hasOlder, isLoadingOlder } = useLoadOlderEvents(sessionId, events);
  useReadUntilShown({
    blank: messages.length === 0, hasOlder, isLoadingOlder, oldestEventId: events?.[0]?.id ?? null,
    loadOlder: () => loadOlder().catch(() => {}),
  });

  if ((isLoading && !events) || (messages.length === 0 && isLoadingOlder)) return <PreviewSkeleton />;
  if (messages.length === 0) {
    return (
      <div className="px-4 py-6 text-center text-[11px] text-muted-foreground/70 italic">
        No messages yet.
      </div>
    );
  }
  // Keyed by session so moving to another chat resets the scroll position
  // instead of inheriting the previous one's.
  return <PreviewMessages key={sessionId} messages={messages} size={size} />;
}

/** Slack from the opening position that still counts as "hasn't scrolled". */
const STICK_THRESHOLD = 24;

/**
 * Message list, opened at the newest turn, with older turns scrollable above.
 *
 * On the hover card that's the end of the transcript, the same reading
 * position as opening the chat itself. In the pane it's the top of the newest
 * message when that message is taller than the pane, since an answer says what
 * it did first. One that fits still sits at the end.
 *
 * The jump lands before paint (`useLayoutEffect`) so the list never
 * flashes at the top, and repeats whenever the slice changes: events
 * finish loading and replace an empty first render, or a live session
 * appends a turn while the preview is open.
 *
 * It yields to the user, though. Once they scroll to read, the preview
 * stops re-pinning, so a live session streaming in never yanks them
 * mid-sentence. Scrolling back re-arms it. `ChatPreviewMessages` keys this
 * component by session, so moving to another chat remounts it.
 */
function PreviewMessages({ messages, size }: { messages: ChatEventRecord[]; size: PreviewSize }) {
  const listRef = useRef<HTMLDivElement | null>(null);
  const following = useRef(true);

  const opening = (el: HTMLDivElement) => {
    const end = el.scrollHeight - el.clientHeight;
    const newest = el.lastElementChild;
    if (size === 'hover' || !(newest instanceof HTMLElement)) return end;
    return Math.min(end, newest.offsetTop - PANE_PADDING);
  };

  useLayoutEffect(() => {
    const el = listRef.current;
    if (el && following.current) el.scrollTop = opening(el);
    // `opening` only reads the element and `size`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [messages, size]);

  // Runs for programmatic scrolls too, which is what re-arms following
  // after the effect above places the list.
  const handleScroll = () => {
    const el = listRef.current;
    if (!el) return;
    following.current = Math.abs(el.scrollTop - opening(el)) < STICK_THRESHOLD;
  };

  return (
    <div
      ref={listRef}
      onScroll={handleScroll}
      className={cn(
        'relative flex-1 min-h-0 overflow-y-auto',
        size === 'pane' ? 'px-5 py-4 space-y-4 [--preview-scale:1.14]' : 'px-3 py-2.5 space-y-2.5',
      )}
    >
      {messages.map((m, i) => (
        <PreviewMessage key={m.id} event={m} full={i === messages.length - 1} />
      ))}
    </div>
  );
}

/**
 * Body-only skeleton: the header is always rendered by whoever holds this,
 * so it doesn't flash in when events arrive. This fills the message list area with three alternating-role placeholders of
 * varying widths so the shape reads as "chat" rather than loading bars.
 */
function PreviewSkeleton() {
  const rows: Array<{ role: 'user' | 'agent'; widths: string[] }> = [
    { role: 'user', widths: ['85%', '60%'] },
    { role: 'agent', widths: ['95%', '80%', '70%'] },
    { role: 'user', widths: ['70%'] },
  ];
  return (
    <div className="flex-1 min-h-0 overflow-y-auto px-3 py-2.5 space-y-2.5">
      {rows.map((row, i) => (
        <div key={i} className="flex items-start gap-2">
          <Skeleton
            className={cn(
              'flex-shrink-0 w-4 h-4 rounded mt-0.5',
              row.role === 'user' ? 'bg-foreground/10' : 'bg-primary/15',
            )}
          />
          <div className="flex-1 min-w-0 space-y-1">
            <Skeleton className="h-2 w-10 rounded-sm bg-muted/70" />
            <div className="space-y-1 pt-0.5">
              {row.widths.map((w, j) => (
                <Skeleton
                  key={j}
                  className="h-2.5 rounded-sm bg-muted/60"
                  style={{ width: w }}
                />
              ))}
            </div>
          </div>
        </div>
      ))}
    </div>
  );
}

/**
 * `full` renders the message uncapped. It's set for the newest message
 * only: that's the one the preview is about, and it already
 * opens scrolled to it. Earlier messages keep a height cap so a long
 * back-and-forth doesn't push the recent turn out of view — they're
 * context, and the whole thing is one click away in the chat.
 */
function PreviewMessage({ event, full }: { event: ChatEventRecord; full?: boolean }) {
  const isUser = event.source === 'user';
  const content = conversationText(event);
  return (
    <div className="flex items-start gap-2">
      <span
        className={cn(
          'flex-shrink-0 w-4 h-4 rounded flex items-center justify-center mt-0.5',
          isUser ? 'bg-foreground/10 text-foreground' : 'bg-primary/10 text-primary',
        )}
        aria-hidden
      >
        {isUser ? <User size={9} /> : <Bot size={9} />}
      </span>
      <div className="flex-1 min-w-0">
        <div className="text-[length:calc(var(--preview-scale,1)*11px)] leading-[1.4] font-medium text-muted-foreground/70 mb-0.5">
          {isUser ? 'You' : 'Agent'}
        </div>
        {content ? (
          <MessageBody text={content} full={full} />
        ) : (
          <p className="text-[length:calc(var(--preview-scale,1)*11px)] leading-snug italic text-muted-foreground/60">(no text)</p>
        )}
      </div>
    </div>
  );
}

/**
 * Message text as rendered markdown — same renderer as the transcript
 * (`MessageResponse` → Streamdown), so a preview reads the way the chat
 * does: headings, lists, tables, inline code, links.
 *
 * Two deviations from the transcript, both about size. Plugins are off
 * (`plugins={{}}`): syntax highlighting, math, and mermaid all render
 * async and are illegible in a 360px column, so fences fall back to
 * plain `<pre>`. Controls are off too — a copy/download bar on a hover
 * card is chrome nobody can reach before the card closes.
 *
 * Capped messages get a fade at the cut so the clip reads as
 * intentional. Whether it's clipped has to be measured (the wrapper's
 * own height is pinned to the cap, so the inner block is what's
 * observed) — a fade painted unconditionally would wash out the last
 * line of every short message.
 */
function MessageBody({ text, full }: { text: string; full?: boolean }) {
  const innerRef = useRef<HTMLDivElement | null>(null);
  const [clipped, setClipped] = useState(false);

  useLayoutEffect(() => {
    // A message shown in full is never clipped (see below), so only a capped
    // one is measured.
    if (full) return;
    const el = innerRef.current;
    if (!el) return;
    const measure = () => setClipped(el.offsetHeight > OLDER_MESSAGE_MAX_HEIGHT);
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    // Content settles after mount (fonts, tables reflowing at 360px), and
    // the capped wrapper can't report that growth itself.
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [text, full]);

  return (
    <div
      className="relative overflow-hidden"
      style={full ? undefined : { maxHeight: OLDER_MESSAGE_MAX_HEIGHT }}
    >
      <div ref={innerRef}>
        <MessageResponse
          className="preview-markdown !size-auto text-foreground/90"
          plugins={{}}
          controls={false}
        >
          {text}
        </MessageResponse>
      </div>
      {clipped && !full && (
        <div
          className="pointer-events-none absolute inset-x-0 bottom-0 h-6 bg-gradient-to-t from-popover to-transparent"
          aria-hidden
        />
      )}
    </div>
  );
}
