'use client';

import { useId } from 'react';
import { Button } from '@/components/system/button';
import { formatInactiveAfter } from '@/lib/sessions/inactive';

/** Explain the age filter wherever someone can reveal the chats it leaves out. */
export function OlderChatsToggle({ count, afterDays, shown, onShownChange }: {
  count: number;
  afterDays: number | null;
  shown: boolean;
  onShownChange: (shown: boolean) => void;
}) {
  const descriptionId = useId();
  if (count === 0 || afterDays === null) return null;
  return <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
    <p id={descriptionId} className="text-[11px] text-muted-foreground">
      {shown ? 'Including chats with no activity for' : 'Hidden after'} {formatInactiveAfter(afterDays)}{shown ? '.' : ' without activity.'}
    </p>
    <Button type="button" variant="ghost" size="sm" pressed={shown} aria-describedby={descriptionId} onClick={() => onShownChange(!shown)}>
      {shown ? 'Hide older' : 'Show older'} ({count})
    </Button>
  </div>;
}
