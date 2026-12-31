'use client';

import { useMemo, useState, type ReactNode } from 'react';
import { ChevronDown } from 'lucide-react';
import { ChipButton } from '@/components/system/chip-button';
import { MenuAction } from '@/components/system/menu-action';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/system/popover';
import { SegmentedControl } from '@/components/system/segmented-control';
import { HOTKEYS } from '@/constants/commands';
import { useDashboard } from '@/contexts/dashboard-context';
import { useActivityBuckets } from '@/hooks/use-activity-buckets';
import { isMyList, MY_TAB_LABEL } from '@/lib/client/home-tabs';
import { agentsOnBoard, boardColumns } from '@/lib/sessions/work-board';
import { MORE_TABS } from './panel-tabs';

/** How many chats wait on you: the count on Board's tab, and on the rail's way Home everywhere else. */
export function useNeedsYouCount(): number {
  const { recent, all } = useActivityBuckets();
  return useMemo(() => boardColumns(recent, all).needsYou.length, [recent, all]);
}

/** How many of each agent's chats Board has in Needs you, for the rail's agents. Undefined without Home's three tabs. */
export function useAgentAsks(): ReadonlyMap<string, number> | undefined {
  const { homeTabs } = useDashboard();
  const { recent, all } = useActivityBuckets();
  return useMemo(() => (homeTabs ? new Map(agentsOnBoard(boardColumns(recent, all)).map(({ id, needsYou }) => [id, needsYou])) : undefined), [homeTabs, recent, all]);
}

/**
 * The bar across the top of Home (docs/home-tabs.md): its tabs, then what the
 * tab on screen brings (`children`), so a tab's own choices don't need a
 * second strip under this one. It's part of Home, not of the top bar, which
 * is on every screen and has no room to spare.
 */
export function HomePageBar({ children }: { children?: ReactNode }) {
  const { homeTab, openHomeTab } = useDashboard();
  const needsYou = useNeedsYouCount();
  return (
    <div className="flex h-10 shrink-0 items-center gap-3 border-b border-border px-3">
      <SegmentedControl mode="choice" ariaLabel="Home" value={homeTab} onChange={openHomeTab} grow={false}
        options={[
          { value: 'coordinator', label: 'Coordinator', hint: 'Your main chat and your deck' },
          { value: 'board', label: 'Board', count: needsYou, hint: 'What your agents need from you', shortcut: HOTKEYS.agentBoard.label,
            ...(needsYou > 0 ? { ariaLabel: `Board, ${needsYou} ${needsYou === 1 ? 'needs' : 'need'} you` } : {}) },
          { value: 'mine', label: MY_TAB_LABEL, hint: 'Your tasks, notes, stream, and areas' },
        ]} />
      {children && <div className="ml-auto flex min-w-0 items-center gap-2">{children}</div>}
    </div>
  );
}

/** The ones there's something behind, and that aren't in My stuff. */
const TOOLS = MORE_TABS.filter(({ id }) => id !== 'people' && !isMyList(id));

/** Home's other tools (Code review, Terminal, Browser), each opening beside the main chat. */
export function HomeToolsMenu() {
  const { showPanelTab } = useDashboard();
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild><ChipButton variant="ghost" aria-expanded={open}>More<ChevronDown /></ChipButton></PopoverTrigger>
      <PopoverContent padding="xs" align="end" className="w-52">
        {TOOLS.map(({ id, label, icon: Icon }) => (
          <MenuAction key={id} className="flex w-full items-center gap-3"
            onClick={() => { setOpen(false); showPanelTab(id); }}>
            <Icon size={14} />
            <span className="font-medium">{label}</span>
          </MenuAction>
        ))}
      </PopoverContent>
    </Popover>
  );
}
