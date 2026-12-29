import type { ComponentProps } from 'react';
import { cn } from '@/lib/utils';

/** How far something is, from 0 to `max`. The browser's own bar has colors of its own, and they differ by browser. */
export function ProgressBar({ className, ...props }: ComponentProps<'progress'>) {
  return <progress className={cn(
    'block h-1.5 w-full appearance-none overflow-hidden rounded-full border-0 bg-muted',
    '[&::-webkit-progress-bar]:bg-muted [&::-webkit-progress-value]:rounded-full [&::-webkit-progress-value]:bg-foreground',
    '[&::-moz-progress-bar]:rounded-full [&::-moz-progress-bar]:bg-foreground', className,
  )} {...props} />;
}
