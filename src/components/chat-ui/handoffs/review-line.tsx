'use client';

import { useState, type ReactNode } from 'react';
import { ChevronDown, ChevronUp, CircleAlert, Check, Loader2 } from 'lucide-react';
import { Card } from '@/components/system/card';
import { Button } from '@/components/system/button';
import type { WorkResultRecord } from '@/db/types';
import type { ReturnedReview } from '@/lib/work-results/review-words';
import { reviewReportExcerpt } from './presentation';
import { ResultArtifacts } from './result-artifacts';
import { ResultBody } from './result-body';

/**
 * How a review is going or what it found, and who did it. The findings open
 * right here, since the chat is where they get acted on. `children` are the
 * actions beside them.
 */
export function ReviewLine({ state, label, by, report, children }: {
  state: 'active' | 'done' | 'none' | 'failed'; label: string; by: string | null; report: WorkResultRecord | null; children?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const excerpt = report && !open ? reviewReportExcerpt(report.body) : '';
  return (
    <>
      <span className="flex min-w-0 max-w-full items-start gap-1.5">
        {state === 'active' && <Loader2 size={14} className="mt-0.5 shrink-0 animate-spin" />}
        {state === 'done' && <Check size={14} className="mt-0.5 shrink-0 text-emerald-600 dark:text-emerald-400" />}
        {state === 'failed' && <CircleAlert size={14} className="mt-0.5 shrink-0" />}
        <span className="min-w-0 wrap-anywhere">
          <span>{label}{excerpt ? `: ${excerpt}` : ''}</span>
          {by && <span className="block text-xs text-muted-foreground/80">{by}</span>}
        </span>
      </span>
      {report && <Button size="xs" aria-expanded={open} onClick={() => setOpen((value) => !value)}>{open ? 'Hide findings' : 'Read findings'}{open ? <ChevronUp /> : <ChevronDown />}</Button>}
      {children}
      {report && open && <div data-handoff="findings" className="basis-full space-y-3 border-l pl-4 text-foreground"><ResultBody result={report} /><ResultArtifacts result={report} /></div>}
    </>
  );
}

/** A review this chat asked for, where it came back. What its agent makes of it follows. */
export function ReturnedReviewLine({ review, content, attachments, children }: { review: ReturnedReview; content: string; attachments: WorkResultRecord['attachments']; children?: ReactNode }) {
  const done = review.outcome === 'completed';
  return (
    <Card padding="none" surface="track" className="max-w-[95%]" data-review="returned">
      <div className="flex flex-wrap items-center gap-2 px-3 py-2.5 text-[13px] text-muted-foreground">
        <ReviewLine state={done ? 'done' : 'failed'} label={done ? 'The review is in' : content} by={review.by}
          report={done ? { body: content, attachments, links: [] } as unknown as WorkResultRecord : null} />
      </div>
      {children}
    </Card>
  );
}
