'use client';

import { Check } from 'lucide-react';
import { Tip } from '@/components/ui/tip';
import type { TaskStatus } from '@/lib/tasks/lifecycle';
import { cn } from '@/lib/utils';

/**
 * A task's circle, at the start of its row. Shown as a control only where
 * completing or reopening is the real action. Consider isn't committed work
 * (commit it with the status control) and Archived is history, so neither
 * shows a checkbox that would silently do nothing or quietly restore.
 */
export function CompletionControl({ status, onToggle, className }: { status: TaskStatus; onToggle: () => void; className?: string }) {
  if (status === 'consider' || status === 'archived') {
    return (
      <Tip label={status === 'consider' ? 'Consider, commit it with the status control' : 'Archived'}>
        <span className={cn('flex-shrink-0 w-4 h-4 rounded-full border border-dashed border-muted-foreground/30', className)} aria-hidden />
      </Tip>
    );
  }
  const done = status === 'done';
  return (
    <Tip label={done ? 'Reopen' : 'Complete'}>
      <button
        type="button"
        data-slot="completion-control"
        onClick={(e) => { e.stopPropagation(); onToggle(); }}
        aria-label={done ? 'Reopen task' : 'Complete task'}
        className={cn(
          'flex-shrink-0 w-4 h-4 rounded-full border flex items-center justify-center transition-all',
          done ? 'bg-primary border-primary text-primary-foreground' : 'border-muted-foreground/40 hover:border-primary hover:bg-primary/10',
          className,
        )}
      >
        {done && <Check size={10} strokeWidth={3} />}
      </button>
    </Tip>
  );
}
