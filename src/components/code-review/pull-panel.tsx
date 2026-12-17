'use client';

import { useState } from 'react';
import { ArrowLeft, Ellipsis, ArrowRight, CheckCircle2, CircleDashed, CircleX, ExternalLink, FileCheck2, Link2, MessageCircle, RefreshCw, X } from 'lucide-react';
import { Streamdown } from 'streamdown';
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
import { TextArea } from '@/components/system/text-area';
import { Skeleton } from '@/components/ui/skeleton';
import { openLauncher } from '@/components/workspaces/launcher/launcher-store';
import { usePullDetail, type ReviewDetail } from '@/hooks/use-code-review';
import { useSendMessage } from '@/hooks/use-execution';
import { openResultsModal } from '@/lib/client/results-modal';
import type { PrRef } from '@/lib/executions/pr-link';
import { formatAgo } from '@/lib/utils/relative-time';
import { ReviewActions } from './review-actions';
import { Totals } from './totals';
import { Changes } from './changes';

type Props = { back: () => void; address: PrRef; phone: boolean; close: () => void };
type DetailProps = Pick<Props, 'close' | 'phone'> & { detail: ReviewDetail };

export function PullPanel({ address, phone, close, back }: Props) {
  const request = usePullDetail(address);
  const detail = request.data;
  const [tab, setTab] = useState<'summary' | 'changes'>('summary');
  const copy = async () => {
    try { await navigator.clipboard.writeText(address.url); toast.success('Link copied'); }
    catch { toast.error('Could not copy the link.'); }
  };
  return (
    <SegmentedRoot mode="tabs" value={tab} onChange={setTab}>
      <header className="flex min-h-14 shrink-0 flex-wrap items-center gap-2 border-b border-border px-3 py-2">
        {phone && <IconButton label="Back to pull requests" size="touch" onClick={back}><ArrowLeft /></IconButton>}
        <SegmentedList ariaLabel="Pull request" size={phone ? 'touch' : 'compact'}
          options={[{ value: 'summary', label: 'Summary' }, { value: 'changes', label: 'Changes', disabled: !detail }]} />
        {detail && !phone && <Totals {...detail.pull} />}
        {phone && <IconButton className="ml-auto" label="Close code review" size="touch" onClick={close}><X /></IconButton>}
        <div className="ml-auto flex flex-wrap items-center gap-1 max-md:w-full">
          {phone ? <>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <IconButton label="Pull request options" size="touch"><Ellipsis /></IconButton>
              </DropdownMenuTrigger>
              <DropdownMenuContent>
                <MenuAction kind="menu" onSelect={() => void request.refetch()} disabled={request.isFetching}><RefreshCw />Refresh</MenuAction>
                <MenuAction kind="menu" onSelect={() => void copy()}><Link2 />Copy link</MenuAction>
                <MenuAction kind="menu" asChild><a href={address.url} target="_blank" rel="noopener noreferrer"><ExternalLink />Open on GitHub</a></MenuAction>
              </DropdownMenuContent>
            </DropdownMenu>
            <span className="mr-auto" />
          </> : <>
            <IconButton label="Refresh pull request" disabled={request.isFetching} onClick={() => void request.refetch()}>
              <RefreshCw className={request.isFetching ? 'animate-spin' : ''} />
            </IconButton>
            <IconButton label="Copy pull request link" onClick={copy}><Link2 /></IconButton>
            <IconButton asChild label="Open on GitHub">
              <a href={address.url} target="_blank" rel="noopener noreferrer"><ExternalLink /></a>
            </IconButton>
          </>}
          {detail && detail.pull.state === 'OPEN' && <ReviewActions detail={detail} phone={phone} disabled={request.saved} />}
          {!phone && <IconButton label="Close code review" shortcut="Esc" onClick={close}><X /></IconButton>}
        </div>
      </header>
      {request.error && <Callout tone="warning" role="alert" className="m-3">
        {request.error.message} {detail && `Showing a copy saved ${formatAgo(detail.fetchedAt)}.`}
      </Callout>}
      {!detail && request.isFetching && <div className="space-y-4 p-6" role="status" aria-label="Loading pull request">
        <Skeleton className="h-5 w-36" /><Skeleton className="h-8 w-4/5" /><Skeleton className="h-28 w-full" />
      </div>}
      {detail && <>
        <SegmentedPanel value="summary" className="min-h-0 flex-1 overflow-y-auto">
          <Summary detail={detail} close={close} phone={phone} />
        </SegmentedPanel>
        <SegmentedPanel value="changes" className="min-h-0 flex-1 overflow-hidden">
          <Changes key={detail.pull.headSha + detail.pull.baseSha} detail={detail} />
        </SegmentedPanel>
        <Ask detail={detail} close={close} phone={phone} />
      </>}
    </SegmentedRoot>
  );
}

function stateLabel(value: string) {
  const text = value.toLowerCase().replaceAll('_', ' ');
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function Summary({ detail, close, phone }: DetailProps) {
  const { openExecution, openLinkedChat } = useWorkNavigation();
  const { pull, chats } = detail;
  const status = pull.state === 'OPEN' && pull.draft ? 'Draft' : stateLabel(pull.state);
  return (
    <div className="mx-auto grid max-w-[84rem] gap-6 px-5 py-6 lg:grid-cols-[minmax(0,1fr)_14rem] xl:gap-10 xl:p-8">
      <article className="min-w-0 [overflow-wrap:anywhere]">
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          <StatusBadge tone={status === 'Open' ? 'success' : status === 'Merged' ? 'info' : 'neutral'}>{status}</StatusBadge>
          {pull.repo} #{pull.number}
          {phone && <Totals {...pull} />}
        </div>
        <h2 className="mt-3 text-xl font-semibold leading-snug tracking-tight md:text-2xl">{pull.title}</h2>
        <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          <span className="font-medium text-foreground">{pull.author}</span>
          <time dateTime={pull.createdAt}>{formatAgo(pull.createdAt)}</time>
          <StatusBadge code>{pull.head}</StatusBadge><ArrowRight size={13} aria-label="into" /><StatusBadge code>{pull.base}</StatusBadge>
        </div>
        <div className="mt-6 text-sm leading-relaxed">
          {pull.body ? <Streamdown mode="static" className="chat-markdown markdown-doc" components={{
            // A GitHub description is external text. Do not render local Ri
            // references or load third-party tracking images automatically.
            img: ({ alt }) => <span>{alt || 'Image on GitHub'}</span>,
            a: ({ href, children }) => {
              if (!href) return <>{children}</>;
              let url: URL;
              try { url = new URL(href, pull.url); } catch { return <>{children}</>; }
              return /^https?:$/.test(url.protocol) ?
                <InlineAction appearance="link" asChild><a href={url.href} target="_blank" rel="noopener noreferrer">{children}</a></InlineAction> :
                <>{children}</>;
            },
          }}>{pull.body}</Streamdown> : <p className="text-muted-foreground">No description.</p>}
        </div>
      </article>
      <aside className="min-w-0 divide-y divide-border text-[13px] [overflow-wrap:anywhere]">
        {chats.length > 0 && <section className="space-y-2 pb-4">
          <h3 className="font-medium text-muted-foreground">In Ri</h3>
          {chats.map(chat => <div key={chat.sessionId} className="space-y-1">
            <InlineAction className="flex items-start gap-2 text-left" onClick={() => { close(); (openLinkedChat ?? openExecution)(chat.sessionId); }}>
              <MessageCircle className="mt-0.5 size-3.5 shrink-0" />
              <span>{chat.label || chat.agent || 'Open chat'}</span>
            </InlineAction>
            {chat.resultId && <InlineAction className="flex items-start gap-2 text-left" onClick={() => {
              close(); openResultsModal({ resultId: chat.resultId! });
            }}><FileCheck2 className="mt-0.5 size-3.5 shrink-0" />{chat.resultTitle || 'Open handoff'}</InlineAction>}
          </div>)}
        </section>}
        <section className="space-y-2 pb-4 [&:not(:first-child)]:pt-4">
          <h3 className="font-medium text-muted-foreground">{pull.reviewers.length || pull.decision ? 'Reviewers' : 'No reviewers'}</h3>
          {pull.decision && <StatusBadge tone={pull.decision === 'approved' ? 'success' : 'warning'}>{stateLabel(pull.decision)}</StatusBadge>}
          {pull.reviewers.map(r => <div key={r.name} className="flex flex-wrap items-center justify-between gap-1">
            {r.name}<StatusBadge>{stateLabel(r.state)}</StatusBadge>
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
          <h3 className="font-medium text-muted-foreground">{pull.labels.length ? 'Labels' : 'No labels'}</h3>
          <div className="flex flex-wrap gap-1">{pull.labels.map(label => <StatusBadge key={label}>{label}</StatusBadge>)}</div>
        </section>
      </aside>
    </div>
  );
}

function Ask({ detail, close, phone }: DetailProps) {
  const { repo, number, url } = detail.pull;
  const chat = detail.chats.find(c => c.type === 'execution' && c.status === 'active' && c.source !== 'linked');
  const start = () => {
    close();
    openLauncher({ workspaceId: detail.workspaceId, pullRequest: { repo, number, url } });
  };
  return <footer className="shrink-0 border-t border-border px-4 py-3">
    {chat ? <AskChat key={chat.sessionId} chat={chat} url={url} close={close} start={start} /> :
      <div className="flex justify-center"><Button size={phone ? 'touch' : 'md'} onClick={start}>
        <MessageCircle />Ask about this pull request
      </Button></div>}
  </footer>;
}

function AskChat({ chat, url, close, start }: {
  chat: ReviewDetail['chats'][number]; url: string; close: () => void; start: () => void;
}) {
  const { openExecution } = useWorkNavigation();
  const [question, setQuestion] = useState('');
  const send = useSendMessage(chat.sessionId);
  return <form className="mx-auto max-w-3xl space-y-1" onSubmit={async e => {
    e.preventDefault();
    if (!question.trim() || send.isPending) return;
    try {
      await send.mutateAsync(`${question.trim()}\n\nPull request: ${url}`);
      close();
      openExecution(chat.sessionId);
    } catch { /* The input and inline error stay here. */ }
  }}>
    <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
      <span className="truncate">Ask in {chat.label || chat.agent || 'linked chat'}</span>
      <InlineAction className="shrink-0" onClick={start} type="button">New chat</InlineAction>
    </div>
    <div className="flex items-end gap-2">
      <TextArea aria-label="Question for the chat" rows={1} autoSize maxRows={5} className="flex-1"
        placeholder="Ask about this pull request" value={question} onChange={e => setQuestion(e.target.value)} disabled={send.isPending} />
      <Button size="md" type="submit" variant="primary" disabled={!question.trim() || send.isPending}>Ask</Button>
    </div>
    {send.error && <p role="alert">{send.error.message}</p>}
  </form>;
}
