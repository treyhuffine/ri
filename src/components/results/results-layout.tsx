import { LifecycleGuardProvider } from '@/components/tasks/lifecycle-guard';
import type { ReactNode } from 'react';
import { RouteWorkBoundary } from '@/components/home/route-work-boundary';
import { HomeBoundary } from '@/components/home/home-context';

/** What both results pages sit in. */
export function ResultsLayout({ children }: { children: ReactNode }) {
  return <HomeBoundary><RouteWorkBoundary><LifecycleGuardProvider>{children}</LifecycleGuardProvider></RouteWorkBoundary></HomeBoundary>;
}
