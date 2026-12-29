'use client';

import { IconButton } from '@/components/system/icon-button';
import { SendToChatButton } from '@/components/chat-ui/coordination/send-to-chat';
import { useState, type ReactNode } from 'react';
import { Check, Copy } from 'lucide-react';
import { Tip } from '@/components/ui/tip';
import { useMinuteTick } from '@/hooks/use-minute-tick';
import { cn } from '@/lib/utils';
import { formatAgo } from '@/lib/utils/relative-time';
import { normalizeTimestamp } from '@/lib/utils/timestamps';
import { useTouchFirst } from '@/hooks/use-touch-first';


interface CopyMessageButtonProps {
  text: string;
  eventId?: string;
  sessionId?: string;
  /** Where to align the button in its row. Defaults to right. */
  align?: 'left' | 'right';
  /**
   * When true, the button stays visible all the time (used for AI
   * messages so the user has an obvious affordance to grab the response).
   * When false, fades in on row hover or button focus (user messages).
   * Touch devices and devices without hover always show the button.
   */
  alwaysVisible?: boolean;
  /**
   * Optional timestamp to show next to the copy icon on hover. Accepts
   * a Date, a number (ms), or an ISO string. Always hover-only — even
   * when the icon itself is alwaysVisible — to keep the row quiet.
   */
  timestamp?: Date | number | string | null;
  /**
   * When the chat's latest reply came, as an ISO string: "4m ago", always
   * shown, with the exact time on hover. It replaces `timestamp`, and it's
   * how an idle chat says when it finished.
   */
  age?: string | null;
  /** More to do with this message, after the ones every message has. */
  actions?: ReactNode;
  className?: string;
}

/**
 * Action row under a chat message. Carries a copy icon
 * and (optionally) the message timestamp. Shared between execution
 * chat and the coordinator chat so both surfaces read the same.
 *
 * The "copied" tick stays for ~1.2s before reverting. Clipboard write
 * failures are silent — the icon just doesn't flip — so users on
 * insecure contexts can retry without seeing a scary error.
 */
export function CopyMessageButton({
  text,
  eventId, sessionId,
  align = 'right',
  alwaysVisible = false,
  timestamp,
  age,
  actions,
  className,
}: CopyMessageButtonProps) {
  const [copied, setCopied] = useState(false);
  const touch = useTouchFirst();

  const onClick = async () => {
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1200);
    } catch {
      // Clipboard unavailable (insecure context, denied permission).
      // Silently fail — user retries or copies manually.
    }
  };

  const formattedTime = timestamp ? formatTimestamp(timestamp) : null;

  // The icon hugs the message-bubble edge so it sits where the user's
  // attention already is. Timestamp goes on the *outside* — to the
  // right of the icon for left-aligned (AI) rows, to the left of the
  // icon for right-aligned (user) rows. That way it never crosses the
  // bubble axis, keeping the "what" (icon) close and the "when"
  // (metadata) tucked away.
  const timeNode = age ? <MessageAge at={age} /> : formattedTime ? (
    <span
      className={cn(
        'text-[10px] text-muted-foreground/70 tabular-nums',
        'opacity-0 group-hover:opacity-100 transition-opacity',
      )}
      aria-hidden
    >
      {formattedTime}
    </span>
  ) : null;

  const iconNode = (
      <IconButton
        type="button"
        onClick={onClick}
        label={copied ? 'Copied' : 'Copy message'}
        tooltip={copied ? 'Copied' : 'Copy message'}
        variant="ghost"
        size={touch ? 'touch' : 'xs'}
        reveal={!alwaysVisible}
        className="inline-flex items-center justify-center"
      >
        {copied ? <Check size={11} /> : <Copy size={11} />}
      </IconButton>
  );

  return (
    <div
      className={cn(
        'flex items-center gap-1.5 mt-0.5',
        align === 'right' ? 'justify-end' : 'justify-start',
        className,
      )}
    >
      {align === 'right' ? (
        <>
          {timeNode}
          {iconNode}
          {eventId && sessionId && <SendToChatButton eventId={eventId} sessionId={sessionId} size={touch ? 'touch' : 'xs'} />}
          {actions}
        </>
      ) : (
        <>
          {iconNode}
          {eventId && sessionId && <SendToChatButton eventId={eventId} sessionId={sessionId} size={touch ? 'touch' : 'xs'} />}
          {actions}
          {timeNode}
        </>
      )}
    </div>
  );
}

/** When the latest reply came. Its own component, so only it re-renders as time passes. */
function MessageAge({ at }: { at: string }) {
  useMinuteTick();
  return (
    <Tip label={formatTimestamp(normalizeTimestamp(at))}>
      <time dateTime={normalizeTimestamp(at)} data-slot="message-age" className="cursor-default text-[11px] tabular-nums text-muted-foreground/80">
        {formatAgo(at)}
      </time>
    </Tip>
  );
}

/** "Apr 23, 9:40 AM" — short and consistent across both chat surfaces. */
function formatTimestamp(input: Date | number | string): string {
  const date = input instanceof Date ? input : new Date(input);
  if (Number.isNaN(date.getTime())) return '';
  const datePart = date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  const timePart = date.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  return `${datePart}, ${timePart}`;
}
