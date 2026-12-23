'use client';

import { useEffect, useState } from 'react';
import { GitMerge, GitPullRequest, GitPullRequestClosed, GitPullRequestDraft, RefreshCw, Search } from 'lucide-react';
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
import { useOwnPulls, usePullInbox } from '@/hooks/use-code-review';
import { useElementWidth } from '@/hooks/use-element-width';
import { extractPullRequestUrl, type PrRef } from '@/lib/executions/pr-link';
import type { OwnPull } from '@/lib/github/review/types';
import { formatCompactRelative } from '@/lib/utils/relative-time';
import { cn } from '@/lib/utils';
import { PullPanel } from './pull-panel';
import { Avatar } from './avatar';
import { ownRows, without } from './own-pulls';

/**
 * What the person last opened beside each chat and agent, or null once they
 * went back to the list. The panel reopens as it was left, so this does too.
 */
const lastOpened = new Map<string, ReviewTarget | null>();

function stateOf(pr: OwnPull) {
  if (pr.state === 'MERGED') return { Icon: GitMerge, label: 'Merged' };
  if (pr.state === 'CLOSED') return { Icon: GitPullRequestClosed, label: 'Closed' };
  if (pr.state === 'UNKNOWN') return { Icon: GitPullRequest, label: null };
  return pr.draft ? { Icon: GitPullRequestDraft, label: 'Draft' } : { Icon: GitPullRequest, label: 'Open' };
}

function Section({ title, rows, selected, onSelect }: {
  title: string; rows: OwnPull[]; selected?: string; onSelect: (pr: PrRef) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  if (!rows.length) return null;
  return (
    <section className="mb-4">
      <h3 className="flex items-center gap-2 px-2 py-2 text-xs font-medium text-muted-foreground">
        {title}<StatusBadge size="count">{rows.length}</StatusBadge>
      </h3>
      {rows.slice(0, expanded ? undefined : 7).map(pr => {
        const { Icon, label } = stateOf(pr);
        const name = `${pr.repo.split('/')[1]} #${pr.number}`;
        return (
          <ChoiceRow key={pr.url} selected={pr.url === selected} aria-current={pr.url === selected ? 'true' : undefined}
            className="w-full" surface="plain" density="comfortable" onClick={() => onSelect(pr)}
            title={<span className="line-clamp-2 [overflow-wrap:anywhere]">{pr.title ?? name}</span>}
            description={pr.author && pr.updatedAt && <span className="flex min-w-0 items-center gap-1.5">
              <Avatar login={pr.author} url={pr.avatar} />
              <span className="truncate">{name} · {pr.author}</span>
              <span className="ml-auto shrink-0">{formatCompactRelative(pr.updatedAt)}</span>
            </span>}
            trailing={<Icon {...(label ? { role: 'img', 'aria-label': label } : { 'aria-hidden': true })} className="size-3.5 shrink-0 text-muted-foreground" />}
          />
        );
      })}
      {rows.length > 7 && <InlineAction purpose="caption" className="mx-2 mt-1" onClick={() => setExpanded(!expanded)}>
        {expanded ? 'Show fewer' : `Show ${rows.length - 7} more`}
      </InlineAction>}
    </section>
  );
}

export function CodeReview({ active, initialUrl, initialPending, onAddToChat, owner, place, scope = 'home' }: ReviewToolProps) {
  const [measure, width] = useElementWidth<HTMLDivElement>();
  const compact = (width ?? 0) < 900;
  const [query, setQuery] = useState('');
  const [everyone, setEveryone] = useState(false);
  const [picked, setPicked] = useState<ReviewTarget | null | undefined>(() => place ? lastOpened.get(place) : undefined);
  const open = (ref: ReviewTarget | null) => {
    if (place) lastOpened.set(place, ref);
    setPicked(ref);
  };
  const destination = useRequestedPull(scope, active);
  const [last, setLast] = useState<typeof destination>(null);
  // Asked for the whole list, a narrow panel leaves the pull request it shows,
  // so it needs its width first. A wide one has room for both.
  if (destination && destination !== last && (destination.ref || width !== null)) {
    setLast(destination);
    setQuery('');
    if (destination.ref) setPicked(destination.ref);
    else {
      setEveryone(true);
      if (compact) setPicked(null);
    }
  }
  useEffect(() => {
    if (!destination || destination !== last) return;
    if (place && (destination.ref || compact)) lastOpened.set(place, destination.ref);
    takePull(destination);
  }, [destination, last, place, compact]);
  const inbox = usePullInbox(active && !(picked && 'local' in picked && compact));
  const made = useOwnPulls(owner, active);
  const link = extractPullRequestUrl(query.trim());
  const match = (pr: OwnPull) => `${pr.title ?? ''} ${pr.repo} #${pr.number} ${pr.author ?? ''} ${'head' in pr ? pr.head : ''} ${pr.url}`
    .toLowerCase().includes(query.trim().toLowerCase());
  const lists = [...inbox.data?.requested ?? [], ...inbox.data?.authored ?? []];
  const mine = owner ? ownRows(made.data ?? [], lists, initialUrl ? extractPullRequestUrl(initialUrl) : null) : [];
  // Beside a chat or an agent, its own pull requests are the list. Searching
  // looks through all of them, and so does one with none of its own.
  const only = mine.length > 0 && !everyone && !query.trim();
  const own = mine.filter(match);
  const authored = only ? [] : without(inbox.data?.authored ?? [], own).filter(match);
  const requested = only ? [] : without(inbox.data?.requested ?? [], own).filter(match);
  // Until the chat's own are known, the list would open on someone else's.
  const waiting = !!owner && made.isPending;
  // Pin the first choice. A list refresh or a search must never swap out
  // the PR under a review in progress or discard a half-written comment.
  const suggested = destination?.ref ?? (picked === undefined && initialUrl ? extractPullRequestUrl(initialUrl) : null);
  // The saved list usually loads before the chat's PR lookup answers. Wait
  // for it, so the chat's own PR isn't pinned away by the list's first.
  const selected = picked ?? suggested ?? (compact || initialPending || waiting ? null : own[0] ?? requested[0] ?? authored[0]);
  if (selected && !picked) setPicked(selected);
  const empty = !own.length && !authored.length && !requested.length;
  const loading = waiting || (empty && !query && inbox.isFetching);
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
          const first = link ?? own[0] ?? requested[0] ?? authored[0];
          if (first) open(first);
        }}>
          <Field type="search" aria-label="Search pull requests" placeholder="Search or paste a PR link"
            leading={<Search size={14} />} value={query} onChange={e => setQuery(e.target.value)} />
        </form>
        <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-4">
          {inbox.error && <Callout role="alert" tone="warning" className="m-1">
            {inbox.error.message} {inbox.data?.fetchedAt && 'Showing saved pull requests.'}
          </Callout>}
          {link ? <ChoiceRow title={`Open ${link.repo} #${link.number}`} className="w-full" onClick={() => open(link)} /> :
            loading ? <div aria-label="Loading pull requests" role="status" className="space-y-3 p-2">
              {[0, 1, 2, 3, 4].map(n => <Skeleton className="h-14 w-full" key={n} />)}
            </div> : <>
              <Section title={owner && 'workspaceId' in owner ? 'This agent' : 'This chat'} rows={own} selected={selected?.url} onSelect={open} />
              <Section title="Needs my review" rows={requested} selected={selected?.url} onSelect={open} />
              <Section title="Authored by me" rows={authored} selected={selected?.url} onSelect={open} />
              {mine.length > 0 && !query.trim() && <InlineAction purpose="caption" className="mx-2" onClick={() => setEveryone(!everyone)}>
                {!everyone ? 'Show all pull requests' : owner && 'workspaceId' in owner ? 'Show only this agent' : 'Show only this chat'}
              </InlineAction>}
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
        {selected && 'local' in selected ? <SavedDiff key={selected.url} target={selected} back={() => open(null)} /> :
          selected ? <PullPanel key={inbox.data?.viewer + selected.url + JSON.stringify('pinned' in selected && selected.pinned)} viewer={inbox.data?.viewer} address={selected} compact={compact} active={active} onAddToChat={onAddToChat} back={() => open(null)} /> :
            <div className="m-auto flex flex-col items-center gap-2 text-sm text-muted-foreground">
              <GitPullRequest size={22} />
              {loading ? 'Loading pull requests…' : 'Choose a pull request or paste its GitHub link.'}
            </div>
          }
      </div>}
    </div>
  );
}
