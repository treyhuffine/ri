'use client';

import { useEffect, useRef } from 'react';
import { Bot, PanelLeft } from 'lucide-react';
import { useDashboard } from '@/contexts/dashboard-context';
import { useAgentAttention } from '@/hooks/use-agent-attention';
import { useOpenChatAgentId } from '@/hooks/use-open-chat-agent';
import { useSessionBuckets } from '@/hooks/use-session-buckets';
import { useWorkspaces } from '@/hooks/use-workspaces';
import { HOTKEYS } from '@/constants/commands';
import { activeAgentIdOf } from '@/lib/client/active-view';
import { useRailTab } from '@/lib/client/rail-tab';
import { RailHome } from './rail-home';
import { RailFooter } from './rail-footer';
import { StripFlyout } from './rail-flyout';
import { RailIconButton } from './rail-icon-button';
import { RailStripActions, StripDivider, type RailPlace } from './rail-nav';
import { RailListBody, RailListHeader, RailListRoot } from './rail-list';
import { SessionHoverProvider } from './session-hover-context';

/**
 * The collapsed rail, 44px wide: the wide rail's buttons as icons in the same
 * order (home, New execution and Search chats, then the places), then one
 * Agents button where the list would be, and Settings at the foot.
 *
 * Executions aren't listed here. Agents opens the wide rail's list (Agents |
 * Recent, pins and all) in a flyout that floats over the page, so a glance at
 * your work never pushes the page. Apps, among the places, opens your apps
 * the same way (`StripFlyout`). `onToggle` widens the rail for good, and is
 * absent where the rail stays collapsed (tablets).
 */
export function RailStrip({ places, onToggle }: { places: readonly RailPlace[]; onToggle?: () => void }) {
  return (
    // Holding ⌘ badges the icons' keys beside them, not under: the strip is too narrow (`ShortcutBadges`).
    <div className="flex h-full w-[44px] flex-col" data-shortcut-side="right">
      <RailHome collapsed />
      <div className="flex min-h-0 flex-1 flex-col items-center gap-0.5 overflow-y-auto overflow-x-hidden pb-2">
        {onToggle && (
          <RailIconButton
            icon={PanelLeft}
            label="Expand rail"
            shortcut={HOTKEYS.toggleRail.label}
            onClick={onToggle}
          />
        )}
        <StripDivider />
        <RailStripActions places={places} />
        <StripDivider />
        <AgentsFlyout />
      </div>
      <RailFooter collapsed />
    </div>
  );
}

/**
 * The Agents button and its flyout. Rows list executions by name with their
 * status, no chat preview on hover. The badge counts what needs you
 * (approvals and unread, agents included), the same rows the header's pills
 * count. With Home's tabs on, the Board tab above has that count.
 */
export function AgentsFlyout() {
  const { activeView, homeTabs } = useDashboard();
  const buckets = useSessionBuckets();
  const agents = useAgentAttention();
  const needsYou = agents.length + buckets.needsApproval.length + buckets.unread.length;
  const label = needsYou > 0 ? `Agents: ${needsYou} need${needsYou === 1 ? 's' : ''} you` : 'Agents';
  const inWork = activeView.kind === 'agent' || activeView.kind === 'execution';

  return (
    <StripFlyout
      icon={Bot}
      label={label}
      contentLabel="Agents"
      active={inWork}
      badge={
        needsYou > 0 && !homeTabs ? (
          <span
            aria-hidden
            // eslint-disable-next-line ui-system/hand-drawn-pills -- a count on an icon's corner, round in every button shape like the phone tab bar's
            className="absolute -top-1 -right-1 min-w-[14px] h-[14px] px-[3px] rounded-full bg-amber-500 text-white text-[9px] font-semibold leading-[14px] text-center tabular-nums ring-2 ring-background"
          >
            {needsYou > 9 ? '9+' : needsYou}
          </span>
        ) : undefined
      }
    >
      <SessionHoverProvider disabled>
        <FlyoutList />
      </SessionHoverProvider>
    </StripFlyout>
  );
}

/**
 * The list header fixed at the top, the list scrolling under it. The agent
 * you're in is marked as in the wide rail, and a long list opens scrolled to
 * it.
 */
function FlyoutList() {
  const { tab, setTab } = useRailTab();
  const { activeView } = useDashboard();
  const openChatAgentId = useOpenChatAgentId();
  const { data: agents } = useWorkspaces({ status: 'active' });
  const list = useRevealAgent(tab === 'workspace' && agents ? (activeAgentIdOf(activeView) ?? openChatAgentId) : null);
  return (
    <RailListRoot tab={tab} onSelect={setTab}>
      <RailListHeader tab={tab} />
      <div ref={list} className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden pb-4">
        <RailListBody tab={tab} />
      </div>
    </RailListRoot>
  );
}

/**
 * The ref for a scrolling list, which scrolls once to an agent outside its
 * view, centered so the agents around it show too. The flyout gets its height
 * a moment after it mounts (Radix measures the rail, then sizes it), so this
 * runs again as the list's size changes, until it has scrolled or you scroll
 * the list yourself.
 */
function useRevealAgent(agentId: string | null) {
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const box = list.current;
    if (!box || !agentId) return;
    let done = false;
    const reveal = () => {
      const row = box.querySelector(`[data-agent-id="${CSS.escape(agentId)}"]`);
      if (done || !row) return;
      const view = box.getBoundingClientRect();
      const at = row.getBoundingClientRect();
      if (at.top >= view.top && at.bottom <= view.bottom) return;
      box.scrollTop += at.top - view.top - (view.height - at.height) / 2;
      done = true;
    };
    const stop = () => {
      done = true;
    };
    reveal();
    const sized = new ResizeObserver(reveal);
    sized.observe(box);
    const yours = ['wheel', 'touchstart', 'pointerdown', 'keydown'] as const;
    for (const type of yours) box.addEventListener(type, stop, { passive: true });
    return () => {
      sized.disconnect();
      for (const type of yours) box.removeEventListener(type, stop);
    };
  }, [agentId]);
  return list;
}
