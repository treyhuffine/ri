'use client';

import { useId } from 'react';
import { Card } from '@/components/system/card';
import { Switch } from '@/components/ui/switch';
import { useViewportTier } from '@/hooks/use-viewport-tier';
import { useOptionalHomeContext } from '@/components/home/home-context';
import { MY_TAB_LABEL, useHomeTabs } from '@/lib/client/home-tabs';

/**
 * Home as three tabs (docs/home-tabs.md), a trial: off to start, remembered
 * per browser. A team's Home is its shared work, and a phone keeps its own
 * tabs, so neither has the switch.
 */
export function HomeTabsSetting() {
  const id = useId();
  const { on, setOn } = useHomeTabs();
  const team = useOptionalHomeContext()?.home.kind === 'team';
  const phone = useViewportTier() === 'phone';
  if (team || phone) return null;
  return (
    <section className="space-y-2">
      <h3 className="text-[12px] font-medium text-foreground">Home</h3>
      <Card padding="md">
        <div className="flex items-center justify-between gap-4">
          <div>
            <label htmlFor={id} className="text-sm text-foreground">Three tabs (trial)</label>
            <p id={`${id}-description`} className="mt-0.5 text-[11px] text-muted-foreground/85">
              Home opens with three tabs across the top. Turn it off to go back to Home as it was.
            </p>
            <ul className="mt-1.5 space-y-0.5 text-[11px] text-muted-foreground/85">
              <li><span className="font-medium text-foreground">Coordinator</span> is your main chat, with your deck beside it.</li>
              <li><span className="font-medium text-foreground">Board</span> is what your agents need from you, and you answer them there.</li>
              <li><span className="font-medium text-foreground">{MY_TAB_LABEL}</span> is your tasks, notes, stream, and areas.</li>
            </ul>
          </div>
          <Switch id={id} size="sm" checked={on} aria-describedby={`${id}-description`} onCheckedChange={setOn} />
        </div>
      </Card>
    </section>
  );
}
