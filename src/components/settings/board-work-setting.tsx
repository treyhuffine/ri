'use client';

import { useId } from 'react';
import { Card } from '@/components/system/card';
import { Switch } from '@/components/ui/switch';
import { useOptionalHomeContext } from '@/components/home/home-context';
import { useWorkBoard } from '@/lib/client/work-board';

/**
 * Board's agents view as a place to work from (docs/board-trial.md), a trial:
 * on to start, remembered per browser. A team's board has no such view, so a
 * team has no switch either.
 */
export function BoardWorkSetting() {
  const id = useId();
  const { on, setOn } = useWorkBoard();
  const team = useOptionalHomeContext()?.home.kind === 'team';
  if (team) return null;
  return (
    <section className="space-y-2">
      <h3 className="text-[12px] font-medium text-foreground">Board</h3>
      <Card padding="md">
        <div className="flex items-center justify-between gap-4">
          <div>
            <label htmlFor={id} className="text-sm text-foreground">Work from Board</label>
            <p id={`${id}-description`} className="mt-0.5 text-[11px] text-muted-foreground/85">
              Agent Activity sorts chats by what needs you, lets you answer on a card, and opens chats over the board. Turn it off for the simpler board that takes you to each chat.
            </p>
          </div>
          <Switch id={id} size="sm" checked={on} aria-describedby={`${id}-description`} onCheckedChange={setOn} />
        </div>
      </Card>
    </section>
  );
}
