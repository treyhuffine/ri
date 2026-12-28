'use client';

import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';

/** Shared composer composition. Contextual controls supply only the allowed actions. */
export function ChatComposer({ children, disabled, hint, status, statusIsError, reserveStatus }: {
  children: ReactNode;
  disabled?: boolean;
  hint?: ReactNode;
  status?: ReactNode;
  statusIsError?: boolean;
  /** Keep the status row's height reserved on phones while a transient state (like voice) transitions. */
  reserveStatus?: boolean;
}) {
  return <div className="mx-auto w-full max-w-3xl shrink-0 px-3 pb-2 sm:px-5 sm:pb-3">
    <div data-slot="chat-composer-card" className={cn('@container/composer flex min-w-0 flex-col gap-1 rounded-xl border border-border bg-card transition-colors focus-within:border-primary/50', disabled && 'opacity-60')}>
      {children}
    </div>
    {/* On desktop/tablet keep one line reserved so a status coming and going
        never shifts the composer. On phones drop the empty reserve when idle so
        the transcript keeps those pixels, while holding height across voice. */}
    <div className={cn('mt-1 min-h-[15px] items-center justify-between gap-2 px-1 leading-[15px]', status || reserveStatus ? 'flex' : 'hidden sm:flex')}>
      <span className="hidden text-[10px] text-muted-foreground/60 sm:inline">{hint}</span>
      {status && <span role={statusIsError ? 'alert' : 'status'} className={cn('text-[10px]', statusIsError ? 'text-destructive' : 'text-muted-foreground/70')}>{status}</span>}
    </div>
  </div>;
}
