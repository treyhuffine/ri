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
              Coordinator, Board, and {MY_TAB_LABEL} across the top. Board shows what your agents need from you and opens each chat beside it. Turn it off to go back to Home as it was.
            </p>
          </div>
          <Switch id={id} size="sm" checked={on} aria-describedby={`${id}-description`} onCheckedChange={setOn} />
        </div>
      </Card>
    </section>
  );
}
