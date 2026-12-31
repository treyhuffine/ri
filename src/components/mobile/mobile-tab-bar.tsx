"use client";

import { MessageSquare, Bot, Plus, Layers3, MoreHorizontal, ListTodo, FileText, SquareKanban, Sun } from 'lucide-react';
import { useDashboard } from '@/contexts/dashboard-context';
import { useAgentsTabWork } from '@/hooks/use-agents-tab-work';
import { useMobileKeyboardOpen } from '@/hooks/use-mobile-keyboard';
import { cn } from '@/lib/utils';
import type { HomeTab, MobileTab } from '@/types/dashboard';
import { useTeamNav } from '@/components/team/team-context';
import { useOptionalHomeContext } from '@/components/home/home-context';
import { HOME_VIEW } from '@/lib/client/active-view';
import { useDeadlineBadge } from '@/hooks/use-deadline-badge';
import { deadlineBadgeSummary } from '@/lib/deck/deadline-badge';
import { HOME_TAB_LABELS, useNeedsYouCount } from '@/components/dashboard/home-bar';

const TABS: { id: MobileTab; label: string; icon: typeof MessageSquare }[] = [
  { id: 'chat', label: 'Chat', icon: MessageSquare },
  { id: 'agents', label: 'Agents', icon: Bot },
  { id: 'create', label: '', icon: Plus },
  { id: 'deck', label: 'Deck', icon: Layers3 },
  { id: 'more', label: 'More', icon: MoreHorizontal },
];

export function MobileTabBar() {
  return useDashboard().homeTabs ? <HomeTabsBar /> : <HomeBar />;
}

/** Home's three tabs, with Create in the middle (docs/home-tabs.md). Agents are under More. */
function HomeTabsBar() {
  const { activeView, homeTab, mobileTab, openHomeTab, setMobileTab, setMobileCreateOpen } = useDashboard();
  const needsYou = useNeedsYouCount();
  const { badge: deadlines } = useDeadlineBadge();
  // A chat or an agent on screen is in none of the tabs, nor is anything under More.
  const onHome = mobileTab === 'chat' || mobileTab === 'deck';
  const tab = (id: HomeTab, icon: typeof Plus) => ({ id, label: HOME_TAB_LABELS[id], icon, active: onHome && homeTab === id, onClick: () => openHomeTab(id) });
  return <HomePhoneBar tabs={[
    { ...tab('today', Sun), ...(deadlines.count > 0 ? { badge: { count: deadlines.count, kind: deadlines.tone === 'late' ? 'late' : 'due' }, ariaLabel: `Today, ${deadlineBadgeSummary(deadlines)}` } : {}) },
    { ...tab('board', SquareKanban), ...(needsYou > 0 ? { badge: { count: needsYou, kind: 'pending' }, ariaLabel: `Board, ${needsYou} waiting on you` } : {}) },
    { id: 'create', label: '', icon: Plus, onClick: () => setMobileCreateOpen(true) },
    tab('work', ListTodo),
    { id: 'more', label: 'More', icon: MoreHorizontal, active: mobileTab === 'more' || mobileTab === 'review' || (mobileTab === 'agents' && activeView.kind === 'home'), onClick: () => setMobileTab('more') },
  ]} />;
}

function HomeBar() {
  const team = useOptionalHomeContext()?.home.kind === 'team';
  const nav = useTeamNav();
  const tabs = team ? [
    { id: 'chat' as const, label: 'Chat', icon: MessageSquare },
    { id: 'agents' as const, label: 'Agents', icon: Bot },
    { id: 'create' as const, label: '', icon: Plus },
    { id: 'tasks' as const, label: 'Tasks', icon: ListTodo },
    { id: 'notes' as const, label: 'Notes', icon: FileText },
  ] : TABS;
  const { mobileTab, setMobileTab, activeView, setActiveView, setMobileCreateOpen } = useDashboard();
  // The Agents tab's own counts (docs/chat-lenses.md), so the badge always
  // matches its Unread and Working tabs. Blocked on you outranks working,
  // which outranks unread, as on the header's pills.
  const { counts } = useAgentsTabWork();
  const badgeKind: 'pending' | 'working' | 'review' | null =
    counts.blocked > 0 ? 'pending' : counts.working > 0 ? 'working' : counts.unread > 0 ? 'review' : null;
  const badgeCount =
    badgeKind === 'pending' ? counts.blocked : badgeKind === 'working' ? counts.working : counts.unread;
  // The Deck tab carries the deadlines badge, the same count as the top bar's
  // Deck button (lib/deck/deadline-badge.ts). A team has no deck.
  const { badge: deadlines } = useDeadlineBadge({ enabled: !team });

  // The list of notes has no tab of its own. It's a page of More.
  const here = mobileTab === 'review' || (!team && activeView.kind === 'documents') ? 'more' : mobileTab;
  return <HomePhoneBar tabs={tabs.map(tab => ({ ...tab, active: tab.id === here,
    onClick: () => { if (tab.id === 'create') setMobileCreateOpen(true); else if (team) { nav.show(tab.id === 'tasks' ? 'board' : tab.id === 'notes' ? 'notes' : tab.id === 'agents' ? 'agents' : 'chat'); } else {
      setMobileTab(tab.id);
      // An app and the list of notes cover every tab, so any tab leaves them.
      if (tab.id === 'agents' || activeView.kind === 'apps' || activeView.kind === 'documents') setActiveView(HOME_VIEW);
    } },
    ...(tab.id === 'agents' && badgeKind ? { badge: { count: badgeCount, kind: badgeKind } } : {}),
    ...(tab.id === 'deck' && deadlines.count > 0 ? {
      badge: { count: deadlines.count, kind: deadlines.tone === 'late' ? 'late' as const : 'due' as const },
      ariaLabel: `Deck, ${deadlineBadgeSummary(deadlines)}`,
    } : {}),
  }))}/>;
}

/** Common phone navigation with destination and creation controls supplied by its Home. */
export function HomePhoneBar({ tabs }: { tabs: { id: string; label: string; ariaLabel?: string; icon: typeof Plus; active?: boolean; onClick: () => void; badge?: { count: number; kind: 'working' | 'pending' | 'review' | 'late' | 'due' } }[] }) {
  const keyboardOpen = useMobileKeyboardOpen();
  if (keyboardOpen) return null;
  return <nav aria-label="Home" className="flex shrink-0 touch-none select-none items-center justify-around border-t border-border bg-background px-2 py-1 pb-[max(env(safe-area-inset-bottom),0.375rem)]">
    {tabs.map(tab => tab.id === 'create' ? <button key={tab.id} aria-label={tab.ariaLabel ?? 'Create'} onClick={tab.onClick} className="flex size-9 items-center justify-center ri-phone-create bg-primary text-primary-foreground shadow-sm active:scale-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"><Plus size={19} strokeWidth={2.4}/></button>
      : <button key={tab.id} onClick={tab.onClick} aria-label={tab.ariaLabel} aria-current={tab.active ? 'page' : undefined} className={cn('relative flex min-w-[48px] flex-col items-center gap-0.5 px-2 py-1', tab.active ? 'text-primary' : 'text-muted-foreground')}><div className="relative"><tab.icon size={19} strokeWidth={tab.active ? 2.2 : 1.8}/>{tab.badge && <span className={cn('absolute -right-1.5 -top-1 flex size-3.5 items-center justify-center rounded-full text-[7px] font-bold text-white ring-2 ring-background', tab.badge.kind === 'working' ? 'animate-pulse bg-emerald-500' : tab.badge.kind === 'late' ? 'bg-red-500' : 'bg-amber-500')}>{tab.badge.count}</span>}</div><span className={cn('text-[9px] font-medium leading-none', tab.active && 'font-bold')}>{tab.label}</span></button>)}
  </nav>;
}
