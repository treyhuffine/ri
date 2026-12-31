'use client';

import { useDefaultLayout } from 'react-resizable-panels';
import { WorkBoard } from '@/components/board/work-board';
import { ContentPanel } from '@/components/dashboard/content-panel';
import { HomePageBar, HomeToolsMenu } from '@/components/dashboard/home-bar';
import { PanelLayout, SPLIT_HANDLE, useSplitStorage } from '@/components/dashboard/panel-layout';
import { CORE_TABS, MORE_TABS } from '@/components/dashboard/panel-tabs';
import { useHomeStorageScope } from '@/components/home/home-context';
import { SegmentedControl } from '@/components/system/segmented-control';
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from '@/components/ui/resizable';
import { useDashboard } from '@/contexts/dashboard-context';
import { useDeadlineBadge } from '@/hooks/use-deadline-badge';
import { WORK_LISTS, type WorkList } from '@/lib/client/home-tabs';
import { homeStorageIdentity } from '@/lib/home/document-scope';

/**
 * Home as three tabs (docs/home-tabs.md), a trial:
 *
 *   Today     the main chat, and the deck beside it
 *   Board     what your agents need from you, have finished, and are doing
 *   My work   your own tasks and notes
 *
 * The tabs are in a bar across the top of the page, with the tab's own choices
 * at its right. On a phone they're in its tab bar. A phone or a tablet shows
 * one thing at a time.
 */
export function HomeTabScreen({ narrow }: { narrow?: 'phone' | 'tablet' }) {
  const { homeTab, activeView, showBoardChat } = useDashboard();
  const board = <WorkBoard chatId={activeView.kind === 'home' ? activeView.chat ?? null : null} onShowChat={showBoardChat} />;
  if (narrow === 'phone') return homeTab === 'board' ? board : homeTab === 'work' ? <WorkPhone /> : <TodayPhone />;
  const tablet = narrow === 'tablet';
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <HomePageBar>
        {homeTab === 'work' ? <WorkListSwitch all={tablet} /> : homeTab === 'today' ? <>{tablet && <TodayTabletSwitch />}<HomeToolsMenu /></> : null}
      </HomePageBar>
      {homeTab === 'board' ? board
        : homeTab === 'work' ? tablet ? <WorkNarrow /> : <WorkWide />
        // The bar has the switch, so the panel needs no strip of its own.
        : tablet ? <div className="min-h-0 flex-1"><ContentPanel panelId="a" only={[]} /></div> : <PanelLayout only={{ a: ['chat'], b: ['deck'] }} />}
    </div>
  );
}

/** A tablet's Today shows the chat or the deck, or a tool opened from More. */
function TodayTabletSwitch() {
  const { panelATab, setPanelTab } = useDashboard();
  const shown = [...CORE_TABS, ...MORE_TABS].filter(({ id }) => id === 'chat' || id === 'deck' || id === panelATab);
  return <SegmentedControl mode="choice" ariaLabel="Today" value={panelATab} onChange={(tab) => setPanelTab('a', tab)} grow={false}
    options={shown.map(({ id, label }) => ({ value: id, label }))} />;
}

const WORK_LIST_LABELS: Record<WorkList, string> = { tasks: 'Tasks', notes: 'Notes', stream: 'Stream' };

/** What My work shows: one list where there's room for one, else what's beside your tasks. */
function WorkListSwitch({ all, touch }: { all: boolean; touch?: boolean }) {
  const { workList, setWorkList } = useDashboard();
  const lists = all ? WORK_LISTS : WORK_LISTS.filter((list) => list !== 'tasks');
  return <SegmentedControl mode="choice" size={touch ? 'touch' : 'compact'} stretch={touch} grow={touch} ariaLabel={all ? 'My work' : 'Beside your tasks'}
    value={!all && workList === 'tasks' ? 'notes' : workList} onChange={setWorkList}
    options={lists.map((list) => ({ value: list, label: WORK_LIST_LABELS[list] }))} />;
}

/** A phone's Today: the chat or the deck. */
function TodayPhone() {
  const { mobileTab, setMobileTab } = useDashboard();
  const deadlines = useDeadlineBadge().badge.count;
  const shown = mobileTab === 'deck' ? 'deck' : 'chat';
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="shrink-0 px-3 pb-2">
        <SegmentedControl mode="choice" size="touch" stretch ariaLabel="Today" value={shown} onChange={setMobileTab}
          options={[{ value: 'chat', label: 'Chat' }, { value: 'deck', label: 'Deck', count: deadlines, countStyle: 'badge', tone: 'attention' }]} />
      </div>
      <div className="min-h-0 flex-1"><ContentPanel panelId="a" mobileTab={shown} /></div>
    </div>
  );
}

function WorkPhone() {
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="shrink-0 px-3 pb-2"><WorkListSwitch all touch /></div>
      <WorkNarrow />
    </div>
  );
}

/** One list at a time. */
function WorkNarrow() {
  const { workList } = useDashboard();
  return <div className="min-h-0 flex-1"><ContentPanel panelId="a" mobileTab={workList} /></div>;
}

/** Tasks, with notes beside them, or the stream when you go to it. */
function WorkWide() {
  const { workList } = useDashboard();
  const { defaultLayout, onLayoutChanged } = useDefaultLayout({ id: homeStorageIdentity('ri.home.work-layout', useHomeStorageScope()), storage: useSplitStorage() });
  const beside = workList === 'stream' ? 'stream' : 'notes';
  return (
    <ResizablePanelGroup orientation="horizontal" defaultLayout={defaultLayout} onLayoutChanged={onLayoutChanged} className="flex-1">
      <ResizablePanel id="tasks" defaultSize="50%" minSize="25%" className="flex min-h-0 min-w-0 flex-col">
        <section aria-label="Tasks" className="min-h-0 flex-1"><ContentPanel panelId="a" mobileTab="tasks" /></section>
      </ResizablePanel>
      <ResizableHandle className={SPLIT_HANDLE} />
      <ResizablePanel id="beside" defaultSize="50%" minSize="25%" className="flex min-h-0 min-w-0 flex-col">
        <section aria-label={WORK_LIST_LABELS[beside]} className="min-h-0 flex-1"><ContentPanel panelId="b" mobileTab={beside} /></section>
      </ResizablePanel>
    </ResizablePanelGroup>
  );
}
