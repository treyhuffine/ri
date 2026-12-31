'use client';

import { useId } from 'react';
import { Card } from '@/components/system/card';
import { Button } from '@/components/ui/button';
import { useOptionalHomeContext } from '@/components/home/home-context';

/**
 * Leads to the page that picks this browser's interface (docs/vite-interface.md).
 * The Home writes that page itself, so this is a plain link and leaves the app.
 * A team's pages keep the interface everyone in it has.
 */
export function InterfaceSetting() {
  const id = useId();
  const team = useOptionalHomeContext()?.home.kind === 'team';
  if (team) return null;
  return (
    <section className="space-y-2">
      <h3 className="text-[12px] font-medium text-foreground">Interface</h3>
      <Card padding="md">
        <div className="flex items-center justify-between gap-4">
          <div>
            <p className="text-sm text-foreground">Your own version</p>
            <p id={`${id}-description`} className="mt-0.5 text-[11px] text-muted-foreground/85">
              Use Ri with screens that you or an agent changed. It changes only this browser or app, and you can switch back any time.
            </p>
          </div>
          <Button asChild variant="secondary" size="sm" className="shrink-0"><a href="/interface" aria-describedby={`${id}-description`}>Choose interface</a></Button>
        </div>
      </Card>
    </section>
  );
}
