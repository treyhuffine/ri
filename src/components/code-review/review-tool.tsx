'use client';

import type { PrMentionItem } from '@/components/chat/editor/github-refs/types';
import { lazy, Suspense } from 'react';
import { Skeleton } from '@/components/ui/skeleton';
import { useReviewVisibility } from '@/lib/client/code-review';

const Review = lazy(() => import('./code-review').then(m => ({ default: m.CodeReview })));

export interface ReviewToolProps {
  active: boolean;
  scope?: string;
  initialUrl?: string;
  /** The chat's own PR is still being looked up. Don't pick another one first. */
  initialPending?: boolean;
  onAddToChat: (pull: PrMentionItem) => void;
}

export function ReviewTool(props: ReviewToolProps) {
  useReviewVisibility(props.active);
  return <Suspense fallback={<Skeleton className="m-4 h-12" />}><Review {...props} /></Suspense>;
}
