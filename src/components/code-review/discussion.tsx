'use client';

import { useState } from 'react';
import { ExternalLink, MessageSquare, Reply } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/system/button';
import { Callout } from '@/components/system/callout';
import { IconButton } from '@/components/system/icon-button';
import { InlineAction } from '@/components/system/inline-action';
import { StatusBadge } from '@/components/system/status-badge';
import { TextArea } from '@/components/system/text-area';
import { Skeleton } from '@/components/ui/skeleton';
import { revision, useSubmitReview, type ReviewDetail } from '@/hooks/use-code-review';
import type { DiscussionPost, DiscussionThread, LineAnchor } from '@/lib/github/review/types';
import { formatAgo } from '@/lib/utils/relative-time';
import { GitHubMarkdown } from './github-markdown';

export type DiscussionProps = {
  detail: ReviewDetail;
  threads?: DiscussionThread[];
  disabled: boolean;
  error: { message: string } | null;
};

function Post({ post }: { post: DiscussionPost }) {
  return <div className="min-w-0 space-y-2 text-sm [overflow-wrap:anywhere]">
    <div className="flex items-center gap-2 text-xs text-muted-foreground">
      <span className="font-medium text-foreground">{post.author}</span>
      <time dateTime={post.createdAt}>{formatAgo(post.createdAt)}</time>
      <IconButton asChild label="Open comment on GitHub" size="xs">
        <a href={post.url} target="_blank" rel="noopener noreferrer"><ExternalLink /></a>
      </IconButton>
    </div>
    <GitHubMarkdown body={post.body} url={post.url} />
  </div>;
}

type Draft = { text: string; target: ReturnType<typeof revision> };
// Unsent comments, kept for as long as this window is open. Not in the query
// cache: it drops entries nothing observes, which threw a draft away about
// five minutes after its form closed.
const drafts = new Map<string, Draft>();

export function CommentForm({ detail, anchor, replyTo, cancel, disabled }: {
  detail: ReviewDetail;
  anchor?: LineAnchor;
  replyTo?: number;
  cancel?: () => void;
  disabled: boolean;
}) {
  // Keep drafts in this window, isolated by account, repository and anchor.
  // A panel switch can unmount the form, including during a submission.
  const key = JSON.stringify([detail.viewer, detail.pull.url, anchor ?? replyTo ?? 'general']);
  const [draft, setDraft] = useState(() => drafts.get(key));
  const save = (value?: Draft) => {
    if (value) drafts.set(key, value);
    else drafts.delete(key);
    setDraft(value);
  };
  const text = draft?.text ?? '';
  const submit = useSubmitReview();
  const pinned = draft?.target ?? revision(detail);
  const stale = pinned.headSha !== detail.pull.headSha || pinned.baseSha !== detail.pull.baseSha || pinned.base !== detail.pull.base;
  const action = anchor ? 'LINE' : replyTo ? 'REPLY' : 'DISCUSS';
  const label = anchor ? 'Line comment' : replyTo ? 'Reply on GitHub' : 'Comment on GitHub';
  const busy = submit.isPending;
  return <form className="space-y-2" onSubmit={event => {
    event.preventDefault();
    if (disabled || busy || stale || !text.trim()) return;
    void submit.mutateAsync({ ...pinned, action, body: text, anchor, replyTo }).then(() => {
      if (drafts.get(key)?.text === text) save();
      toast.success('Posted on GitHub');
      cancel?.();
    }, () => { /* The form displays the mutation error. */ });
  }}>
    {anchor && <div className="text-xs font-medium [overflow-wrap:anywhere]">
      {anchor.path} · {anchor.side === 'LEFT' ? 'Old' : 'New'} line {anchor.line}
    </div>}
    <TextArea rows={2} autoSize maxRows={6} maxLength={65536} aria-label={label} placeholder={label}
      autoFocus={!!cancel} value={text} disabled={busy} onChange={event => {
        save(event.target.value ? { text: event.target.value, target: pinned } : undefined);
      }} />
    {stale && <Callout tone="warning">This pull request changed. Check the new version before posting.
      <Button type="button" size="xs" onClick={() => save({ text, target: revision(detail) })}>Use current version</Button>
    </Callout>}
    {submit.error && <Callout role="alert" tone="error">{submit.error.message}</Callout>}
    <div className="flex flex-wrap items-center justify-end gap-2">
      {cancel && <Button disabled={busy} type="button" onClick={() => { save(); cancel(); }}>Cancel</Button>}
      <Button variant="primary" type="submit" disabled={disabled || busy || stale || !text.trim()}>
        {replyTo ? <Reply /> : <MessageSquare />}{busy ? 'Posting…' : 'Post on GitHub'}
      </Button>
    </div>
  </form>;
}

export function Thread({ thread, detail, disabled, inline }: Pick<DiscussionProps, 'detail' | 'disabled'> & {
  thread: DiscussionThread; inline?: boolean;
}) {
  const [reply, setReply] = useState(false);
  return <article className="min-w-0 space-y-3 py-4">
    {!inline && thread.anchor && <div className="flex flex-wrap items-center gap-2 font-mono text-xs text-muted-foreground [overflow-wrap:anywhere]">
      {thread.anchor.path} · {thread.anchor.side === 'LEFT' ? 'Old' : 'New'} line {thread.anchor.line}
      {thread.outdated && <StatusBadge>Outdated</StatusBadge>}
    </div>}
    {thread.state && <StatusBadge>{thread.state.replaceAll('_', ' ').toLowerCase()}</StatusBadge>}
    <Post post={thread} />
    {thread.replies.map(post => <div key={post.id} className="border-l border-border pl-4"><Post post={post} /></div>)}
    {thread.kind === 'line' && (reply ?
      <CommentForm detail={detail} replyTo={thread.id} cancel={() => setReply(false)} disabled={disabled} /> :
      <InlineAction onClick={() => setReply(true)} className="inline-flex items-center gap-1"><Reply size={14} />Reply</InlineAction>)}
  </article>;
}

export function Discussion({ detail, threads, error, disabled }: DiscussionProps) {
  return <div className="mx-auto flex h-full min-h-0 w-full max-w-3xl flex-col">
    <div className="min-h-0 flex-1 overflow-y-auto px-4 py-2">
      {error && <Callout role="alert" tone="warning">{error.message}</Callout>}
      {!threads && !error && <Skeleton className="mt-3 h-20" />}
      {threads?.length === 0 && <p className="py-6 text-center text-sm text-muted-foreground">No comments yet.</p>}
      <div className="divide-y divide-border">
        {threads?.map(thread => <Thread key={thread.kind + thread.id} thread={thread} detail={detail} disabled={disabled} />)}
      </div>
    </div>
    <div className="shrink-0 border-t border-border p-4">
      <CommentForm detail={detail} disabled={disabled} />
    </div>
  </div>;
}
