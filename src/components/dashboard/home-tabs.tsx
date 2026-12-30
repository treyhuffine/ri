'use client';

import { useState } from 'react';
import { useDefaultLayout, type LayoutStorage } from 'react-resizable-panels';
import { WorkBoard } from '@/components/board/work-board';
import { ContentPanel } from '@/components/dashboard/content-panel';
import { PanelLayout, SPLIT_HANDLE } from '@/components/dashboard/panel-layout';
import { useHomeStorageScope } from '@/components/home/home-context';
import { SegmentedControl } from '@/components/system/segmented-control';
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from '@/components/ui/resizable';
import { useDashboard } from '@/contexts/dashboard-context';
import { useDeadlineBadge } from '@/hooks/use-deadline-badge';
import { homeStorageIdentity } from '@/lib/home/document-scope';

/**
 * Home as three tabs (docs/home-tabs.md), a trial:
 *
 *   Today     the main chat, and the deck beside it
 *   Board     what your agents need from you, have finished, and are doing
 *   My work   your own tasks and notes
 *
 * On a phone or a tablet each shows one thing at a time.
 */
export function HomeTabScreen({ narrow }: { narrow?: 'phone' | 'tablet' }) {
  const { homeTab, activeView, showBoardChat } = useDashboard();
  if (homeTab === 'board') return <WorkBoard chatId={activeView.kind === 'home' ? activeView.chat ?? null : null} onShowChat={showBoardChat} />;
  if (homeTab === 'work') return narrow ? <WorkNarrow touch={narrow === 'phone'} /> : <WorkWide />;
  if (narrow === 'phone') return <TodayPhone />;
  return narrow ? <ContentPanel panelId="a" only={['chat', 'deck']} /> : <PanelLayout only={{ a: ['chat'], b: ['deck'] }} />;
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

function WorkNarrow({ touch }: { touch: boolean }) {
  const { workList, setWorkList } = useDashboard();
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className={touch ? 'shrink-0 px-3 pb-2' : 'shrink-0 px-3 py-2'}>
        <SegmentedControl mode="choice" size={touch ? 'touch' : 'compact'} stretch={touch} ariaLabel="My work" value={workList} onChange={setWorkList}
          options={[{ value: 'tasks', label: 'Tasks' }, { value: 'notes', label: 'Notes' }, { value: 'stream', label: 'Stream' }]} />
      </div>
      <div className="min-h-0 flex-1"><ContentPanel panelId="a" mobileTab={workList} /></div>
    </div>
  );
}

const NO_STORAGE: LayoutStorage = { getItem: () => null, setItem: () => {} };

/** Tasks, with notes beside them, or the stream when you go to it. */
function WorkWide() {
  const { workList, setWorkList } = useDashboard();
  const [storage] = useState<LayoutStorage>(() => (typeof window === 'undefined' ? NO_STORAGE : window.localStorage));
  const { defaultLayout, onLayoutChanged } = useDefaultLayout({ id: homeStorageIdentity('ri.home.work-layout', useHomeStorageScope()), storage });
  const beside = workList === 'stream' ? 'stream' : 'notes';
  return (
    <ResizablePanelGroup orientation="horizontal" defaultLayout={defaultLayout} onLayoutChanged={onLayoutChanged} className="flex-1">
      <ResizablePanel id="tasks" defaultSize="50%" minSize="25%" className="flex min-h-0 min-w-0 flex-col">
        <section aria-label="Tasks" className="flex min-h-0 flex-1 flex-col">
          <h2 className="flex h-9 shrink-0 items-center px-4 text-[13px] font-semibold">Tasks</h2>
          <div className="min-h-0 flex-1"><ContentPanel panelId="a" mobileTab="tasks" /></div>
        </section>
      </ResizablePanel>
      <ResizableHandle className={SPLIT_HANDLE} />
      <ResizablePanel id="beside" defaultSize="50%" minSize="25%" className="flex min-h-0 min-w-0 flex-col">
        <section aria-label={beside === 'notes' ? 'Notes' : 'Stream'} className="flex min-h-0 flex-1 flex-col">
          <div className="flex h-9 shrink-0 items-center px-3">
            <SegmentedControl mode="choice" ariaLabel="Beside your tasks" value={beside} onChange={setWorkList}
              options={[{ value: 'notes', label: 'Notes' }, { value: 'stream', label: 'Stream' }]} />
          </div>
          <div className="min-h-0 flex-1"><ContentPanel panelId="b" mobileTab={beside} /></div>
        </section>
      </ResizablePanel>
    </ResizablePanelGroup>
  );
}
