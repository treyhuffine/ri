'use client';

import { useState } from 'react';
import { Check, GitMerge } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/system/button';
import { Dialog, DialogContent, DialogTitle, DialogDescription, DialogFooter } from '@/components/system/dialog';
import { TextArea } from '@/components/system/text-area';
import { NativeSelect } from '@/components/system/native-select';
import { Callout } from '@/components/system/callout';
import { revision, useSubmitReview, type ReviewDetail } from '@/hooks/use-code-review';
import { outstanding, outstandingText } from '@/lib/github/review/outstanding';
import type { ReviewAction } from '@/lib/github/review/types';

export type Decision = Exclude<ReviewAction, 'DISCUSS' | 'LINE' | 'REPLY'>;
const labels = {
  READY: 'Mark ready', DRAFT: 'Convert to draft', MERGE: 'Merge', APPROVE: 'Approve', COMMENT: 'Comment', REQUEST_CHANGES: 'Request changes',
};
const methods = { squash: 'Squash and merge', merge: 'Create a merge commit', rebase: 'Rebase and merge' };

export function ReviewActions({ detail, disabled, phone }: { detail: ReviewDetail; disabled: boolean; phone: boolean }) {
  const { pull, viewer } = detail;
  const other = pull.author.toLowerCase() !== viewer;
  const [pending, setPending] = useState<{ action: Decision; detail: ReviewDetail } | null>(null);
  const begin = (action: Decision) => setPending({ action, detail });
  const size = phone ? 'touch' : 'sm';
  return <>
    <Button size={size} disabled={disabled} onClick={() => begin('COMMENT')}>Review</Button>
    {/* On phones the Review form already offers Approve. */}
    {!phone && other && !pull.draft && <Button size={size} disabled={disabled} onClick={() => begin('APPROVE')}>Approve</Button>}
    {pull.draft && pull.canUpdate &&
      <Button size={size} variant="primary" disabled={disabled} onClick={() => begin('READY')}><Check />Mark ready</Button>}
    {!pull.draft && pull.mergeMethods.length > 0 &&
      <Button size={size} variant="primary" disabled={disabled || pull.mergeable === 'CONFLICTING'} onClick={() => begin('MERGE')}>
        {!phone && <GitMerge />}Merge
      </Button>}
    {pending && <SubmitDialog initial={pending.action} detail={pending.detail} live={detail} close={() => setPending(null)} />}
  </>;
}

// Pin the revision when the person begins. Background checks may replace
// the displayed PR while this form is open, never what they're approving. Its
// checks and reviews are the `live` ones, which can change on the same commit.
export function SubmitDialog({ initial, detail, live, close }: {
  initial: Decision; detail: ReviewDetail; live: ReviewDetail; close: () => void;
}) {
  const { pull, viewer } = detail;
  const warnings = outstanding(live.pull);
  const [action, setAction] = useState(initial);
  const [body, setBody] = useState('');
  const [method, setMethod] = useState(pull.mergeMethods[0]);
  const submit = useSubmitReview();
  const review = initial !== 'READY' && initial !== 'DRAFT' && initial !== 'MERGE';
  const valid = !review || action === 'APPROVE' || !!body.trim();
  const other = pull.author.toLowerCase() !== viewer;
  return <Dialog open onOpenChange={open => { if (!open && !submit.isPending) close(); }}>
    <DialogContent showCloseButton={!submit.isPending}>
      <DialogTitle>{review ? 'Review on GitHub' : labels[action]}</DialogTitle>
      <DialogDescription className="[overflow-wrap:anywhere]">
        {pull.repo} #{pull.number} · {pull.title}<br />
        {pull.headSha.slice(0, 7)} into {pull.base}
      </DialogDescription>
      <form className="flex flex-col gap-4" onSubmit={e => {
        e.preventDefault();
        if (submit.isPending || !valid) return;
        submit.mutate({ ...revision(detail), action, ...(review ? { body } : action === 'MERGE' ? { method, seen: warnings } : {}) }, {
          onSuccess: () => {
            toast.success(review ? 'Review submitted' : action === 'READY' ? 'Ready for review' : action === 'DRAFT' ? 'Converted to a draft' : 'Pull request merged');
            close();
          },
        });
      }}>
        {review && <>
          {other && <NativeSelect label="Review decision" value={action} disabled={submit.isPending}
            onChange={e => setAction(e.target.value as Decision)}>
            <option value="COMMENT">Comment</option>
            {!pull.draft && <option value="APPROVE" disabled={pull.draft}>Approve</option>}
            <option value="REQUEST_CHANGES">Request changes</option>
          </NativeSelect>}
          <TextArea label={action === 'APPROVE' ? 'Comment (optional)' : 'Comment'} rows={5} value={body}
            maxLength={65536} onChange={e => setBody(e.target.value)} disabled={submit.isPending} />
        </>}
        {action === 'READY' && <p className="text-sm">GitHub will notify the requested reviewers.</p>}
        {action === 'DRAFT' && <p className="text-sm">It stays open, and it can’t be merged until it’s marked ready again.</p>}
        {action === 'MERGE' && <>
          <NativeSelect label="Merge method" value={method} onChange={e => setMethod(e.target.value as typeof method)} disabled={submit.isPending}>
            {pull.mergeMethods.map(m => <option key={m} value={m}>{methods[m]}</option>)}
          </NativeSelect>
          {warnings.length > 0 && <Callout role="status" tone="warning">{outstandingText(warnings)}</Callout>}
        </>}
        {submit.error && <Callout role="alert" tone="error">{submit.error.message}</Callout>}
        <DialogFooter>
          <Button size="md" type="button" disabled={submit.isPending} onClick={close}>Cancel</Button>
          <Button size="md" type="submit" variant="primary" disabled={!valid || submit.isPending}>
            {submit.isPending ? 'Submitting…' : action === 'COMMENT' ? 'Post comment' : labels[action]}
          </Button>
        </DialogFooter>
      </form>
    </DialogContent>
  </Dialog>;
}
