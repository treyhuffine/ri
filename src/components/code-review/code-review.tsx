'use client';

import { useEffect, useState } from 'react';
import { GitPullRequest, GitPullRequestDraft, RefreshCw, Search } from 'lucide-react';
import { SavedDiff } from './saved-diff';
import { type ReviewTarget, takePull, useRequestedPull } from '@/lib/client/pull-navigation';
import type { ReviewToolProps } from './review-tool';
import { IconButton } from '@/components/system/icon-button';
import { Field } from '@/components/system/field';
import { ChoiceRow } from '@/components/system/choice-row';
import { InlineAction } from '@/components/system/inline-action';
import { Callout } from '@/components/system/callout';
import { StatusBadge } from '@/components/system/status-badge';
import { Skeleton } from '@/components/ui/skeleton';
import { usePullInbox } from '@/hooks/use-code-review';
import { useElementWidth } from '@/hooks/use-element-width';
import { extractPullRequestUrl, type PrRef } from '@/lib/executions/pr-link';
import type { PullSummary } from '@/lib/github/review/types';
import { formatCompactRelative } from '@/lib/utils/relative-time';
import { cn } from '@/lib/utils';
import { PullPanel } from './pull-panel';
import { Avatar } from './avatar';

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
              <Avatar login={pr.author} url={pr.avatar} />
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

export function CodeReview({ active, initialUrl, initialPending, onAddToChat, scope = 'home' }: ReviewToolProps) {
  const [measure, width] = useElementWidth<HTMLDivElement>();
  const compact = (width ?? 0) < 900;
  const [query, setQuery] = useState('');
  const [picked, setPicked] = useState<ReviewTarget | null | undefined>(undefined);
  const destination = useRequestedPull(scope, active);
  const [last, setLast] = useState(destination);
  if (destination && destination !== last) {
    setLast(destination);
    setPicked(destination.ref);
    setQuery('');
  }
  useEffect(() => { if (destination) takePull(destination); }, [destination]);
  const inbox = usePullInbox(active && !(picked && 'local' in picked && compact));
  const link = extractPullRequestUrl(query.trim());
  const match = (pr: PullSummary) => `${pr.title} ${pr.repo} #${pr.number} ${pr.author} ${pr.head} ${pr.url}`
    .toLowerCase().includes(query.trim().toLowerCase());
  const authored = inbox.data?.authored.filter(match) ?? [];
  const requested = inbox.data?.requested.filter(match) ?? [];
  // Pin the first choice. A list refresh or a search must never swap out
  // the PR under a review in progress or discard a half-written comment.
  const suggested = destination?.ref ?? (picked === undefined && initialUrl ? extractPullRequestUrl(initialUrl) : null);
  // The saved list usually loads before the chat's PR lookup answers. Wait
  // for it, so the chat's own PR isn't pinned away by the list's first.
  const selected = picked ?? suggested ?? (compact || initialPending ? null : requested[0] ?? authored[0]);
  if (selected && !picked) setPicked(selected);
  const empty = !authored.length && !requested.length;
  const loading = empty && !query && inbox.isFetching;
  return (
    <div ref={measure} data-code-review className="flex h-full min-h-0 min-w-0 overflow-hidden bg-background">
      <aside className={cn('flex min-h-0 flex-col', compact ? picked ? 'hidden' : 'w-full' : 'w-72 shrink-0 border-r border-border')}>
        <header className="flex min-h-14 items-center gap-2 px-4">
          <h2 className="flex flex-1 items-center gap-2 text-sm font-semibold"><GitPullRequest size={16} />Code review</h2>
          <IconButton label="Refresh pull requests" disabled={inbox.isFetching} onClick={() => void inbox.refetch()} size="md">
            <RefreshCw className={inbox.isFetching ? 'animate-spin' : ''} />
          </IconButton>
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
      {(!compact || picked) && <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        {selected && 'local' in selected ? <SavedDiff key={selected.url} target={selected} back={() => setPicked(null)} /> :
          selected ? <PullPanel key={inbox.data?.viewer + selected.url + JSON.stringify('pinned' in selected && selected.pinned)} viewer={inbox.data?.viewer} address={selected} compact={compact} active={active} onAddToChat={onAddToChat} back={() => setPicked(null)} /> :
            <div className="m-auto flex flex-col items-center gap-2 text-sm text-muted-foreground">
              <GitPullRequest size={22} />
              {loading ? 'Loading pull requests…' : 'Choose a pull request or paste its GitHub link.'}
            </div>
          }
      </div>}
    </div>
  );
}
