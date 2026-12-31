'use client';
import { MenuAction } from '@/components/system/menu-action';

import { StatusBadge } from '@/components/system/status-badge';

import { Button } from '@/components/system/button';
import type { ReactNode } from 'react';
import { useDashboard } from '@/contexts/dashboard-context';
import { useCoordinatorName } from '@/hooks/use-user-state';
import { useRailSessions } from '@/hooks/use-workspaces';
import { isSessionUnread } from '@/lib/utils/session-sort';
import { CoordinatorAvatar } from '@/components/shared/coordinator-mark';

import { useOptionalTeam, useTeamNav } from '@/components/team/team-context';
import { Tip } from '@/components/ui/tip';
import { Users } from 'lucide-react';

/**
 * The top of the rail: the coordinator, by the name and look the user gave
 * it, and the way home. Home is where the coordinator lives (its chat on the
 * left, the deck on the right), so it is the home link rather than a separate
 * "Home" item. Highlighted while you're there.
 *
 * `action` sits at the right of the row in the wide rail (the collapse
 * toggle). In the collapsed rail the row folds to the avatar. The name and
 * look are changed in Settings, Profile.
 *
 * The amber dot means it has told you something you haven't read, the same dot
 * an agent's row shows for a new reply. Its chat isn't in Unread, since replies
 * there are the conversation, so this is how a message it sent first shows up.
 */
export function RailHome({ collapsed, action }: { collapsed: boolean; action?: ReactNode }) {
  const { activeView, goHome, homeTab, homeTabs, openHomeTab } = useDashboard();
  const name = useCoordinatorName();
  const team = useOptionalTeam();
  const nav = useTeamNav();
  // With Home's three tabs, this is the one its chat is on (docs/home-tabs.md).
  const home = team ? () => nav.show('chat') : homeTabs ? () => openHomeTab('coordinator') : goHome;
  const isHome = homeTabs ? homeTab === 'coordinator' : activeView.kind === 'home';
  const { data: rail } = useRailSessions();
  const homeChat = team ? null : rail?.homeChat;
  const unread = !isHome && !!homeChat && isSessionUnread(homeChat);
  const homeLabel = `${name}, home${unread ? ', new message' : ''}`;

  if (collapsed) {
    return (
      <div className="flex justify-center pt-2 pb-1">
        <Tip label={`${team ? 'Team: ' : ''}${name} (Home)`}>
          <Button
            type="button"
            onClick={home}
            aria-label={homeLabel}
            aria-current={isHome ? 'page' : undefined}
            variant="secondary"
            size="sm"
            className="relative"
          >
            <CoordinatorAvatar size="md" />
            {unread && <span aria-hidden className="absolute -right-0.5 -top-0.5 size-2.5 rounded-full bg-amber-500 ring-2 ring-background" />}
            {team && <span className="absolute -bottom-1 -right-1 rounded bg-primary p-0.5 text-primary-foreground ring-2 ring-background"><Users size={9} aria-hidden /></span>}
          </Button>
        </Tip>
      </div>
    );
  }

  return (
    <div className="flex items-center gap-1 px-2 pt-2 pb-1">
      <MenuAction density="compact" selected={isHome}
        type="button"
        onClick={home}
        aria-label={homeLabel}
        aria-current={isHome ? 'page' : undefined}
        className="flex min-w-0 flex-1 items-center gap-2 text-left"
      >
        <CoordinatorAvatar size={team ? 'md' : 'sm'} />
        <span className="min-w-0 truncate text-[13px] font-semibold text-foreground">{name}</span>
        {unread && <span aria-hidden className="ml-auto size-2 shrink-0 rounded-full bg-amber-500" />}
        {team && <StatusBadge appearance="solid"  className="ml-auto inline-flex shrink-0 items-center gap-1"><Users size={11} aria-hidden />Team</StatusBadge>}
      </MenuAction>
      {action}
    </div>
  );
}
