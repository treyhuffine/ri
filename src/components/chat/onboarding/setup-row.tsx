'use client';

import { Check, Circle, Loader2, type LucideIcon } from 'lucide-react';
import { useEffect, useId, useRef, type ReactNode } from 'react';
import { Message, MessageContent } from '@/components/ai-elements/message';
import { CoordinatorAvatar } from '@/components/shared/coordinator-mark';
import { Button } from '@/components/system/button';
import { useCoordinatorIdentity } from '@/hooks/use-user-state';
import { cn } from '@/lib/utils';
import { setSetup, useSetup, type SetupRowId } from './setup-store';

/** What's at the start of a line: settled, being looked up, still needed, or an icon for one that's optional. */
export type SetupMark = 'done' | 'busy' | 'needed' | LucideIcon;

/** The ones under "Optional". The rest come filled in. */
const OPTIONAL: ReadonlySet<SetupRowId> = new Set(['phone', 'voice', 'apps', 'identity']);

/**
 * One line of the setup card: what it is, what it's set to, and one button.
 * It opens in place, and only one is open at a time. On a narrow card a
 * filled-in line puts its label over its value, and an optional one keeps
 * both on one line, so nothing is squeezed.
 */
export function SetupRow({
  id,
  label,
  mark,
  children,
  hint,
  action,
  onAction,
  body,
  bodyLabel,
}: {
  id: SetupRowId;
  label: string;
  mark: SetupMark;
  /** What it's set to. */
  children?: ReactNode;
  /** Quieter words after it. They give way first. */
  hint?: ReactNode;
  /** The button's words while it's closed. Without them there's no button. */
  action?: string;
  /** What the button does, for a line that doesn't open in place. */
  onAction?: () => void;
  /** What's inside, drawn only while it's open. */
  body?: () => ReactNode;
  /** The button's words while it's open. */
  bodyLabel?: string;
}) {
  const { open } = useSetup();
  const isOpen = open === id && !!body;
  const optional = OPTIONAL.has(id);
  const bodyId = useId();
  const rowRef = useRef<HTMLDivElement>(null);

  // Opened near the bottom of the chat, what's inside is brought into view.
  // A line too tall for the screen starts at its top.
  const wasOpen = useRef(isOpen);
  useEffect(() => {
    const row = rowRef.current;
    if (isOpen && !wasOpen.current) row?.scrollIntoView?.({ block: row.offsetHeight > window.innerHeight / 2 ? 'start' : 'nearest', behavior: 'smooth' });
    wasOpen.current = isOpen;
  }, [isOpen]);

  return (
    <div ref={rowRef} role="group" aria-label={label} data-setup-row={id} data-setup-mark={typeof mark === 'string' ? mark : 'optional'} className="scroll-mb-20 border-b border-border/70 last:border-b-0">
      <div className="grid min-h-11 grid-cols-[16px_minmax(0,1fr)_auto] items-center gap-x-2.5 py-1.5 @min-[440px]:grid-cols-[16px_78px_minmax(0,1fr)_auto]">
        <Mark mark={mark} />
        <div className={cn('flex min-w-0 @min-[440px]:contents', optional ? 'flex-row items-baseline gap-2' : 'flex-col gap-0.5')}>
          <span className={cn('shrink-0 text-[12px]', optional ? 'text-foreground @min-[440px]:text-muted-foreground' : 'text-muted-foreground')}>{label}</span>
          <div className="flex min-w-0 items-center gap-2 text-[12.5px] text-foreground">
            {children}
            {hint && <span className="gives-way min-w-0 truncate text-[11.5px] text-muted-foreground">{hint}</span>}
          </div>
        </div>
        {(action || isOpen) && (
          <Button
            type="button"
            size="sm"
            variant="secondary"
            aria-label={`${isOpen ? bodyLabel ?? 'Close' : action} ${label}`}
            aria-expanded={body ? isOpen : undefined}
            aria-controls={isOpen ? bodyId : undefined}
            onClick={() => (body ? setSetup({ open: isOpen ? null : id }) : onAction?.())}
          >
            {isOpen ? bodyLabel ?? 'Close' : action}
          </Button>
        )}
      </div>
      {isOpen && (
        <div id={bodyId} className="pt-1 pb-3 @min-[440px]:pl-[26px]">
          {body()}
        </div>
      )}
    </div>
  );
}

function Mark({ mark }: { mark: SetupMark }) {
  if (mark === 'done') return <Check aria-hidden size={14} strokeWidth={2.5} className="text-emerald-600 dark:text-emerald-400" />;
  if (mark === 'busy') return <Loader2 aria-hidden size={14} className="animate-spin text-muted-foreground" />;
  if (mark === 'needed') return <Circle aria-hidden size={14} className="text-amber-600 dark:text-amber-400" />;
  const Icon = mark;
  return <Icon aria-hidden size={14} className="text-muted-foreground" />;
}

/** A line of small print inside the card. */
export function Small({ children, className }: { children: ReactNode; className?: string }) {
  return <p className={cn('text-[11.5px] leading-relaxed text-muted-foreground', className)}>{children}</p>;
}

/** Something that finishes by itself, and what it's waiting on. */
export function Waiting({ children }: { children: string }) {
  return (
    <p role="status" className="flex items-center gap-1.5 text-[11.5px] text-muted-foreground">
      <Loader2 size={12} className="shrink-0 animate-spin" />
      {children}
    </p>
  );
}

/** One run of Ri's messages, under its face and name, drawn as the chat draws them. */
export function Turn({ children }: { children: ReactNode }) {
  const { name } = useCoordinatorIdentity();
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center gap-1.5">
        <CoordinatorAvatar size="sm" />
        <span className="text-[11px] font-semibold text-foreground/80">{name}</span>
      </div>
      {children}
    </div>
  );
}

export function Says({ children }: { children: ReactNode }) {
  return (
    <Message from="assistant">
      <MessageContent className="text-[12.5px] leading-relaxed">{children}</MessageContent>
    </Message>
  );
}
