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

export function CommentForm({ detail, anchor, replyTo, cancel, disabled }: {
  detail: ReviewDetail;
  anchor?: LineAnchor;
  replyTo?: number;
  cancel?: () => void;
  disabled: boolean;
}) {
  const [text, setText] = useState('');
  // A refresh can arrive mid-draft. Keep the revision the comment was written against.
  const [started, setStarted] = useState<ReviewDetail | null>(null);
  const submit = useSubmitReview();
  const pinned = started ?? detail;
  const action = anchor ? 'LINE' : replyTo ? 'REPLY' : 'DISCUSS';
  const label = anchor ? 'Line comment' : replyTo ? 'Reply on GitHub' : 'Comment on GitHub';
  const busy = submit.isPending;
  return <form className="space-y-2" onSubmit={event => {
    event.preventDefault();
    if (disabled || busy || !text.trim()) return;
    submit.mutate({ ...revision(pinned), action, body: text, anchor, replyTo }, {
      onSuccess: () => {
        setText('');
        setStarted(null);
        toast.success('Posted on GitHub');
        cancel?.();
      },
    });
  }}>
    {anchor && <div className="text-xs font-medium [overflow-wrap:anywhere]">
      {anchor.path} · {anchor.side === 'LEFT' ? 'Old' : 'New'} line {anchor.line}
    </div>}
    <TextArea rows={2} autoSize maxRows={6} maxLength={65536} aria-label={label} placeholder={label}
      autoFocus={!!cancel} value={text} disabled={busy} onChange={event => {
        setText(event.target.value);
        setStarted(event.target.value ? pinned : null);
      }} />
    {submit.error && <Callout role="alert" tone="error">{submit.error.message}</Callout>}
    <div className="flex flex-wrap items-center justify-end gap-2">
      {cancel && <Button disabled={busy} type="button" onClick={cancel}>Cancel</Button>}
      <Button variant="primary" type="submit" disabled={disabled || busy || !text.trim()}>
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
