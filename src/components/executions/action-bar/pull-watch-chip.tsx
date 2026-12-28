'use client';

import { Eye, EyeOff } from 'lucide-react';
import { Button } from '@/components/system/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger } from '@/components/system/menu';
import { Tip } from '@/components/ui/tip';
import { usePullWatches, useStopWatching } from '@/hooks/use-code-review';
import type { PullWatchView } from '@/lib/github/watch/service';
import { formatCompactRelative } from '@/lib/utils/relative-time';

const STAGE: Record<PullWatchView['stage'], string> = {
  waiting: 'Waiting on GitHub', failed: 'Checks failed', conflict: 'Has conflicts', behind: 'Behind its base branch',
  approval: 'Workflows need approval', review: 'Needs a review', changes: 'Changes requested', draft: 'Draft',
  blocked: 'Blocked on GitHub', no_checks: 'No checks have run', ready: 'Ready to merge', merged: 'Merged', closed: 'Closed',
};

function checked(at: string) {
  const ago = formatCompactRelative(at);
  return ago === 'now' ? 'Checked just now' : `Checked ${ago} ago`;
}

/** What this chat is watching for you, beside the PR it's about, and how to stop it. */
export function PullWatchChip({ sessionId }: { sessionId: string }) {
  const { data: watches } = usePullWatches(sessionId);
  const stop = useStopWatching(sessionId);
  if (!watches?.length) return null;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Tip label="Watching" onlyWhenTextHidden>
          <Button variant="secondary" size="sm" data-pull-watch className="flex-shrink-0" aria-label={`Watching ${watches.map(watch => `#${watch.number}`).join(', ')}`}>
            <Eye size={12} aria-hidden />
            <span className="@max-[1256px]/exec:hidden">Watching</span>
          </Button>
        </Tip>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-64">
        {watches.map(watch => (
          <div key={watch.id}>
            <DropdownMenuLabel>
              <span className="block truncate font-medium text-foreground">{watch.repo}#{watch.number}</span>
              <span className="block">{watch.goal === 'merged' ? 'Until it’s merged' : 'Until it’s ready to merge'}{watch.fix && ', fixing what fails'}</span>
              <span className="block">{watch.unreadable ? 'GitHub can’t be reached' : STAGE[watch.stage]} · {checked(watch.checkedAt)}</span>
            </DropdownMenuLabel>
            <DropdownMenuItem onSelect={() => stop.mutate({ sessionId, repo: watch.repo, number: watch.number })}>
              <EyeOff aria-hidden />Stop watching
            </DropdownMenuItem>
          </div>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
