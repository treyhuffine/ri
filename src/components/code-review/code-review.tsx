'use client';

import { useState } from 'react';
import { GitPullRequest, GitPullRequestDraft, RefreshCw, Search, X } from 'lucide-react';
import { Dialog, DialogContent, DialogTitle } from '@/components/system/dialog';
import { IconButton } from '@/components/system/icon-button';
import { Field } from '@/components/system/field';
import { ChoiceRow } from '@/components/system/choice-row';
import { InlineAction } from '@/components/system/inline-action';
import { Callout } from '@/components/system/callout';
import { StatusBadge } from '@/components/system/status-badge';
import { Skeleton } from '@/components/ui/skeleton';
import { usePullInbox } from '@/hooks/use-code-review';
import { useViewportTier } from '@/hooks/use-viewport-tier';
import { setCodeReviewOpen } from '@/lib/client/code-review';
import { extractPullRequestUrl, type PrRef } from '@/lib/executions/pr-link';
import type { PullSummary } from '@/lib/github/review/types';
import { formatCompactRelative } from '@/lib/utils/relative-time';
import { cn } from '@/lib/utils';
import { PullPanel } from './pull-panel';

function Section({ title, rows, selected, onSelect }: {
  title: string; rows: PullSummary[]; selected?: string; onSelect: (pr: PrRef) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  if (!rows.length) return null;
  return (
    <section className="mb-4">
      <h3 className="flex items-center gap-2 px-2 py-2 text-xs font-medium text-muted-foreground">
        {title}<StatusBadge size="count">{rows.length}</StatusBadge>
      </h3>
      {rows.slice(0, expanded ? undefined : 7).map(pr => {
        const Icon = pr.draft ? GitPullRequestDraft : GitPullRequest;
        return (
          <ChoiceRow key={pr.url} selected={pr.url === selected} aria-current={pr.url === selected ? 'true' : undefined}
            className="w-full" surface="plain" density="comfortable" onClick={() => onSelect(pr)}
            title={<span className="line-clamp-2 [overflow-wrap:anywhere]">{pr.title}</span>}
            description={<span className="flex min-w-0 items-center gap-1.5">
              <span className="truncate">{pr.repo.split('/')[1]} #{pr.number} · {pr.author}</span>
              <span className="ml-auto shrink-0">{formatCompactRelative(pr.updatedAt)}</span>
            </span>}
            trailing={<Icon role="img" aria-label={pr.draft ? 'Draft' : 'Open'} className="size-3.5 shrink-0 text-muted-foreground" />}
          />
        );
      })}
      {rows.length > 7 && <InlineAction purpose="caption" className="mx-2 mt-1" onClick={() => setExpanded(!expanded)}>
        {expanded ? 'Show fewer' : `Show ${rows.length - 7} more`}
      </InlineAction>}
    </section>
  );
}

export function CodeReview() {
  const phone = useViewportTier() === 'phone';
  const inbox = usePullInbox();
  const [query, setQuery] = useState('');
  const [picked, setPicked] = useState<PrRef | null>(null);
  const link = extractPullRequestUrl(query.trim());
  const match = (pr: PullSummary) => `${pr.title} ${pr.repo} #${pr.number} ${pr.author} ${pr.head} ${pr.url}`
    .toLowerCase().includes(query.trim().toLowerCase());
  const authored = inbox.data?.authored.filter(match) ?? [];
  const requested = inbox.data?.requested.filter(match) ?? [];
  // Pin the first choice. A list refresh or a search must never swap out
  // the PR under a review in progress or discard a half-written question.
  const selected = picked ?? (phone ? null : requested[0] ?? authored[0]);
  if (selected && !picked) setPicked(selected);
  const close = () => setCodeReviewOpen(false);
  const empty = !authored.length && !requested.length;
  const loading = empty && !query && inbox.isFetching;
  return (
    <Dialog open onOpenChange={open => { if (!open) close(); }}>
      <DialogContent placement={phone ? 'page' : 'center'} size="full" padding="none" showCloseButton={false}
        height={phone ? undefined : 'application'} className="gap-0 overflow-hidden" aria-describedby={undefined}>
        <div className="flex min-h-0 flex-1">
          <aside className={cn('flex min-h-0 w-full flex-col md:w-72 md:shrink-0 md:border-r md:border-border xl:w-80', phone && picked && 'hidden')}>
            <header className="flex min-h-14 items-center gap-2 px-4">
              <DialogTitle className="flex flex-1 items-center gap-2"><GitPullRequest size={16} />Code review</DialogTitle>
              <IconButton label="Refresh pull requests" disabled={inbox.isFetching} onClick={() => void inbox.refetch()} size={phone ? 'touch' : 'sm'}>
                <RefreshCw className={inbox.isFetching ? 'animate-spin' : ''} />
              </IconButton>
              {phone && <IconButton label="Close code review" size="touch" onClick={close}><X /></IconButton>}
            </header>
            <form className="px-3 pb-2" onSubmit={e => {
              e.preventDefault();
              const first = link ?? requested[0] ?? authored[0];
              if (first) setPicked(first);
            }}>
              <Field type="search" aria-label="Search pull requests" placeholder="Search or paste a PR link"
                leading={<Search size={14} />} value={query} onChange={e => setQuery(e.target.value)} />
            </form>
            <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-4">
              {inbox.error && <Callout role="alert" tone="warning" className="m-1">
                {inbox.error.message} {inbox.data?.fetchedAt && 'Showing saved pull requests.'}
              </Callout>}
              {link ? <ChoiceRow title={`Open ${link.repo} #${link.number}`} className="w-full" onClick={() => setPicked(link)} /> :
                loading ? <div aria-label="Loading pull requests" role="status" className="space-y-3 p-2">
                  {[0, 1, 2, 3, 4].map(n => <Skeleton className="h-14 w-full" key={n} />)}
                </div> : <>
                  <Section title="Needs my review" rows={requested} selected={selected?.url} onSelect={setPicked} />
                  <Section title="Authored by me" rows={authored} selected={selected?.url} onSelect={setPicked} />
                  {empty && !inbox.error && <p role="status" className="p-3 text-sm text-muted-foreground">
                    {query ? 'No matches. Try a GitHub pull request link.' : 'No open pull requests.'}
                  </p>}
                </>}
            </div>
            {inbox.data?.viewer && <div className="truncate border-t border-border px-4 py-3 text-xs text-muted-foreground">
              GitHub · @{inbox.data.viewer}
            </div>}
          </aside>
          {(!phone || picked) && <div className="flex min-h-0 min-w-0 flex-1 flex-col">
            {selected ? <PullPanel key={selected.url} address={selected} phone={phone} close={close} back={() => setPicked(null)} /> :
              <>
                <IconButton label="Close code review" className="mr-3 mt-3 self-end" onClick={close}><X /></IconButton>
                <div className="m-auto flex flex-col items-center gap-2 text-sm text-muted-foreground">
                  <GitPullRequest size={22} />
                  {loading ? 'Loading pull requests…' : 'Choose a pull request or paste its GitHub link.'}
                </div>
              </>}
          </div>}
        </div>
      </DialogContent>
    </Dialog>
  );
}
