'use client';

import type { PrMentionItem } from '@/components/chat/editor/github-refs/types';
import { useRef, useState } from 'react';
import { ArrowLeft, Ellipsis, ArrowRight, CheckCircle2, CircleDashed, CircleX, ExternalLink, FileCheck2, GitPullRequestDraft, Link2, MessageCircle, RefreshCw, MessageSquarePlus, X } from 'lucide-react';
import { useViewportTier } from '@/hooks/use-viewport-tier';
import { useElementWidth } from '@/hooks/use-element-width';
import { cn } from '@/lib/utils';
import { GitHubMarkdown } from './github-markdown';
import { Discussion } from './discussion';
import { toast } from 'sonner';
import { useWorkNavigation } from '@/contexts/work-context';
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from '@/components/system/menu';
import { MenuAction } from '@/components/system/menu-action';
import { Button } from '@/components/system/button';
import { IconButton } from '@/components/system/icon-button';
import { InlineAction } from '@/components/system/inline-action';
import { StatusBadge } from '@/components/system/status-badge';
import { Callout } from '@/components/system/callout';
import { SegmentedList, SegmentedPanel, SegmentedRoot } from '@/components/system/segmented-control';
import { Skeleton } from '@/components/ui/skeleton';
import { openLauncher } from '@/components/workspaces/launcher/launcher-store';
import { usePullDetail, useDiscussion, type ReviewDetail } from '@/hooks/use-code-review';
import { openResultsModal } from '@/lib/client/results-modal';
import type { PullTarget } from '@/lib/client/pull-navigation';
import { formatAgo } from '@/lib/utils/relative-time';
import { ReviewActions, SubmitDialog } from './review-actions';
import { Avatar } from './avatar';
import { LabelPicker, ReviewerPicker, useEditReviewers } from './pull-pickers';
import { Totals } from './totals';
import { Changes } from './changes';

type Props = { viewer?: string; back: () => void; address: PullTarget; compact: boolean; active: boolean; onAddToChat: (pull: PrMentionItem) => void };
type Tab = 'summary' | 'changes' | 'comments';

export function PullPanel({ viewer, address, compact, active, onAddToChat, back }: Props) {
  const request = usePullDetail(address, active && !!viewer, viewer);
  const detail = request.data;
  const pin = address.pinned;
  const [accepted, setAccepted] = useState('');
  const current = detail && [detail.pull.headSha, detail.pull.baseSha, detail.pull.base].join(':');
  const moved = pin && detail && (pin.headSha !== detail.pull.headSha || pin.baseSha !== detail.pull.baseSha || pin.base !== detail.pull.base);
  const blocked = !!moved && accepted !== current;
  const disabled = request.saved || blocked;
  const [tab, setTab] = useState<Tab>('summary');
  const [measure, width] = useElementWidth<HTMLElement>();
  const narrow = (width ?? 0) < 690;
  const touch = useViewportTier() === 'phone';
  const refresh = request.refresh;
  // A dialog waits for the menu to close, or the closing menu's focus would leave it stuck.
  const afterMenu = useRef<(() => void) | null>(null);
  const [converting, setConverting] = useState<ReviewDetail | null>(null);
  const copy = async () => {
    try { await navigator.clipboard.writeText(address.url); toast.success('Link copied'); }
    catch { toast.error('Could not copy the link.'); }
  };
  return (
    <SegmentedRoot mode="tabs" value={tab} onChange={setTab}>
      <header ref={measure} className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-border px-2 py-2">
        {compact && <IconButton label="Back to pull requests" size={touch ? 'touch' : 'sm'} onClick={back}><ArrowLeft /></IconButton>}
        <SegmentedList ariaLabel="Pull request" size={touch ? 'touch' : 'compact'} grow
          options={[{ value: 'summary', label: 'Summary' }, { value: 'changes', label: 'Changes', disabled: !detail },
            { value: 'comments', label: 'Comments', disabled: !detail }]} />
        <div className={cn('ml-auto flex flex-wrap items-center gap-1', narrow && 'w-full')}>
          <Button size={touch ? 'touch' : 'sm'} onClick={() => {
            const pull = detail?.pull;
            onAddToChat({
              number: address.number, url: address.url, title: pull?.title ?? 'Pull request',
              state: pull?.state ?? 'UNKNOWN', isDraft: !!pull?.draft, updatedAt: pull?.updatedAt ?? '',
              headRefName: pull?.head ?? '', baseRefName: pull?.base ?? '',
            });
          }}>Add to chat</Button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <IconButton label="Pull request options" size={touch ? 'touch' : 'sm'}><Ellipsis /></IconButton>
            </DropdownMenuTrigger>
            <DropdownMenuContent onCloseAutoFocus={event => {
              if (!afterMenu.current) return;
              event.preventDefault();
              afterMenu.current();
              afterMenu.current = null;
            }}>
              <MenuAction kind="menu" onSelect={refresh} disabled={request.isFetching}><RefreshCw />Refresh</MenuAction>
              <MenuAction kind="menu" onSelect={() => void copy()}><Link2 />Copy link</MenuAction>
              <MenuAction kind="menu" asChild><a href={address.url} target="_blank" rel="noopener noreferrer"><ExternalLink />Open on GitHub</a></MenuAction>
              {detail && <MenuAction kind="menu" onSelect={() => openLauncher({ workspaceId: detail.workspaceId, pullRequest: address })}>
                <MessageSquarePlus />New chat with this pull request
              </MenuAction>}
              {detail && detail.pull.state === 'OPEN' && !detail.pull.draft && detail.pull.canUpdate &&
                <MenuAction kind="menu" disabled={disabled} onSelect={() => { afterMenu.current = () => setConverting(detail); }}>
                  <GitPullRequestDraft />Convert to draft
                </MenuAction>}
            </DropdownMenuContent>
          </DropdownMenu>
          {converting && detail && <SubmitDialog initial="DRAFT" detail={converting} live={detail} close={() => setConverting(null)} />}
          {detail && detail.pull.state === 'OPEN' && (
            <div className="ml-auto flex flex-wrap items-center justify-end gap-1">
              <ReviewActions detail={detail} phone={touch} disabled={disabled} />
            </div>
          )}
        </div>
      </header>
      {blocked && pin && <Callout tone="warning" role="status" className="m-3">
        The changes differ from the handoff at {pin.headSha.slice(0, 8)}. This view shows the current pull request.
        <InlineAction className="ml-1" onClick={() => setAccepted(current!)}>Review current changes</InlineAction>
      </Callout>}
      {request.error && <Callout tone="warning" role="alert" className="m-3">
        {request.error.message} {detail && `Showing a copy saved ${formatAgo(detail.fetchedAt)}.`}
      </Callout>}
      {!detail && request.isFetching && <div className="space-y-4 p-6" role="status" aria-label="Loading pull request">
        <Skeleton className="h-5 w-36" /><Skeleton className="h-8 w-4/5" /><Skeleton className="h-28 w-full" />
      </div>}
      {detail && <Body detail={detail} active={active} tab={tab} disabled={disabled} />}
    </SegmentedRoot>
  );
}

function Body({ detail, active, tab, disabled }: { detail: ReviewDetail; active: boolean; tab: Tab; disabled: boolean }) {
  const comments = useDiscussion(detail, active && tab !== 'summary');
  const props = { detail, disabled, threads: comments.data, error: comments.error };
  const [visited, setVisited] = useState(false);
  if (!visited && tab === 'changes') setVisited(true);
  return <>
    <SegmentedPanel value="summary" className="@container/summary min-h-0 flex-1 overflow-y-auto">
      <Summary detail={detail} editable={detail.pull.state === 'OPEN' && detail.pull.canUpdate && !disabled} />
    </SegmentedPanel>
    <SegmentedPanel value="changes" keepMounted className="min-h-0 flex-1 overflow-hidden">
      {visited && <Changes {...props} />}
    </SegmentedPanel>
    <SegmentedPanel value="comments" keepMounted className="min-h-0 flex-1 overflow-hidden">
      <Discussion {...props} />
    </SegmentedPanel>
  </>;
}

function stateLabel(value: string) {
  const text = value.toLowerCase().replaceAll('_', ' ');
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function Summary({ detail, editable }: { detail: ReviewDetail; editable: boolean }) {
  const { openExecution, openLinkedChat } = useWorkNavigation();
  const edit = useEditReviewers(detail);
  const { pull, chats } = detail;
  const status = pull.state === 'OPEN' && pull.draft ? 'Draft' : stateLabel(pull.state);
  return (
    <div className="mx-auto grid max-w-[84rem] gap-6 px-5 py-6 @[720px]/summary:grid-cols-[minmax(0,1fr)_14rem] @[900px]/summary:gap-10 @[900px]/summary:p-8">
      <article className="min-w-0 [overflow-wrap:anywhere]">
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          <StatusBadge tone={status === 'Open' ? 'success' : status === 'Merged' ? 'info' : 'neutral'}>{status}</StatusBadge>
          {pull.repo} #{pull.number}
          <Totals {...pull} />
        </div>
        <h2 className="mt-3 text-xl font-semibold leading-snug tracking-tight @[640px]/summary:text-2xl">{pull.title}</h2>
        <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          <span className="flex items-center gap-1.5 font-medium text-foreground"><Avatar login={pull.author} url={pull.avatar} />{pull.author}</span>
          <time dateTime={pull.createdAt}>{formatAgo(pull.createdAt)}</time>
          <StatusBadge code>{pull.head}</StatusBadge><ArrowRight size={13} aria-label="into" /><StatusBadge code>{pull.base}</StatusBadge>
        </div>
        <div className="mt-6 text-sm leading-relaxed">
          {pull.body ? <GitHubMarkdown body={pull.body} url={pull.url} /> : <p className="text-muted-foreground">No description.</p>}
        </div>
      </article>
      <aside className="min-w-0 divide-y divide-border text-[13px] [overflow-wrap:anywhere]">
        {chats.length > 0 && <section className="space-y-2 pb-4">
          <h3 className="font-medium text-muted-foreground">In Ri</h3>
          {chats.map(chat => <div key={chat.sessionId} className="space-y-1">
            <InlineAction className="flex items-start gap-2 text-left" onClick={() => { (openLinkedChat ?? openExecution)(chat.sessionId); }}>
              <MessageCircle className="mt-0.5 size-3.5 shrink-0" />
              <span>{chat.label || chat.agent || 'Open chat'}</span>
            </InlineAction>
            {chat.resultId && <InlineAction className="flex items-start gap-2 text-left" onClick={() => {
              openResultsModal({ resultId: chat.resultId! });
            }}><FileCheck2 className="mt-0.5 size-3.5 shrink-0" />{chat.resultTitle || 'Open handoff'}</InlineAction>}
          </div>)}
        </section>}
        <section className="space-y-2 pb-4 [&:not(:first-child)]:pt-4">
          <div className="flex min-h-7 items-center justify-between gap-2">
            <h3 className="font-medium text-muted-foreground">{pull.reviewers.length || pull.decision ? 'Reviewers' : 'No reviewers'}</h3>
            {editable && <ReviewerPicker detail={detail} />}
          </div>
          {pull.decision && <StatusBadge tone={pull.decision === 'approved' ? 'success' : 'warning'}>{stateLabel(pull.decision)}</StatusBadge>}
          {pull.reviewers.map(r => <div key={(r.team ? 'team:' : '') + r.name} className="flex flex-wrap items-center justify-between gap-1">
            <span className="min-w-0 flex-1">{r.team ? 'Team ' + r.name : r.name}</span>
            <StatusBadge>{stateLabel(r.state)}</StatusBadge>
            {editable && r.state === 'REQUESTED' && <IconButton label={'Remove the review request for ' + r.name} size="xs"
              disabled={edit.pending} onClick={() => edit.run({ kind: r.team ? 'team' : 'reviewer', op: 'remove', name: r.name })}><X /></IconButton>}
          </div>)}
        </section>
        <section className="space-y-2 py-4">
          <h3 className="font-medium text-muted-foreground">{pull.runs.length ? 'Checks' : 'No checks'}</h3>
          {pull.runs.map((run, i) => <div key={i} className="flex items-start gap-2">
            {run.state === 'passed' ? <CheckCircle2 aria-label="Passed" className="mt-0.5 size-3.5 shrink-0 text-[var(--success)]" /> :
              run.state === 'failed' ? <CircleX aria-label="Failed" className="mt-0.5 size-3.5 shrink-0 text-[var(--danger)]" /> :
              <CircleDashed aria-label="Pending" className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />}
            {run.url ? <InlineAction asChild><a target="_blank" rel="noopener noreferrer" href={run.url}>{run.name}</a></InlineAction> : run.name}
          </div>)}
          {pull.mergeable === 'CONFLICTING' && <StatusBadge tone="danger">Merge conflicts</StatusBadge>}
        </section>
        <section className="space-y-2 py-4">
          <div className="flex min-h-7 items-center justify-between gap-2">
            <h3 className="font-medium text-muted-foreground">{pull.labels.length ? 'Labels' : 'No labels'}</h3>
            {editable && <LabelPicker detail={detail} />}
          </div>
          <div className="flex flex-wrap gap-1">{pull.labels.map(label => <StatusBadge key={label}>{label}</StatusBadge>)}</div>
        </section>
      </aside>
    </div>
  );
}
