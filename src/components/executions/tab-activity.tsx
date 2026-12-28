'use client';

import { useWorkActivity } from '@/contexts/work-context';
import { BACKGROUND_DOT, BACKGROUND_LABEL } from '@/components/workspaces/activity-style';
import { cn } from '@/lib/utils';
import { Tip } from '@/components/ui/tip';

/**
 * One tab's live state, the same in every list of a chat's tabs: the tab
 * strip, its All chats menu and the phone's chat switcher. Inside a chat,
 * each tab speaks for itself. The bar above them speaks only for the whole
 * chat (execution-header-status.ts), and everything outside the chat sums
 * the tabs up (chat-rollup.ts).
 *
 *   - asking: waiting on your answer or approval. Amber, pulsing. Wins over
 *     working: the turn is still open, but nothing moves until you answer.
 *   - working: a turn is running. Green, pulsing.
 *   - background: the turn is over but something it started still runs. A
 *     sky ring (activity-style.ts).
 *
 * A new reply is separate: the lead dot and the bold name.
 */
export type TabActivity = 'asking' | 'working' | 'background';

export const TAB_ACTIVITY_LABEL: Record<TabActivity, string> = {
  asking: 'Needs input',
  working: 'Working',
  background: BACKGROUND_LABEL,
};

const TAB_ACTIVITY_DOT: Record<TabActivity, string> = {
  asking: 'rounded-full bg-amber-500 animate-pulse',
  working: 'rounded-full bg-emerald-500 animate-pulse',
  background: BACKGROUND_DOT,
};

/** A tab's live state, from its own record and the live set of questions waiting on you. */
export function useTabActivity(): (tab: { id: string; running?: boolean; background?: boolean }) => TabActivity | null {
  const { pendingInputSessionIds } = useWorkActivity();
  return (tab) => pendingInputSessionIds.has(tab.id) ? 'asking' : tab.running ? 'working' : tab.background ? 'background' : null;
}

/**
 * The dot for a tab's live state, sized with `className`. Nothing when it's
 * idle. `labelled` gives it a tooltip and a name, for a list whose rows don't
 * already say the state. A tab's own tooltip does, so its dot stays hidden.
 */
export function TabActivityDot({ activity, labelled = false, className }: { activity: TabActivity | null; labelled?: boolean; className?: string }) {
  if (!activity) return null;
  const dot = <span aria-hidden={!labelled} aria-label={labelled ? TAB_ACTIVITY_LABEL[activity] : undefined} role={labelled ? 'img' : undefined} className={cn('flex-shrink-0', TAB_ACTIVITY_DOT[activity], className)} />;
  return labelled ? <Tip label={TAB_ACTIVITY_LABEL[activity]}>{dot}</Tip> : dot;
}
