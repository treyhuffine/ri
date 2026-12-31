'use client';

import { BoardAgentFilter, useBoardAgent } from '@/components/board/board-agent-filter';
import { WorkBoard } from '@/components/board/work-board';
import { ContentPanel } from '@/components/dashboard/content-panel';
import { HomePageBar, HomeToolsMenu } from '@/components/dashboard/home-bar';
import { PanelLayout } from '@/components/dashboard/panel-layout';
import { CORE_TABS, MORE_TABS } from '@/components/dashboard/panel-tabs';
import { DocumentsPage } from '@/components/documents/documents-page';
import { SegmentedControl } from '@/components/system/segmented-control';
import { HOTKEYS } from '@/constants/commands';
import { useDashboard } from '@/contexts/dashboard-context';
import { isMyList, MY_LISTS, MY_TAB_LABEL } from '@/lib/client/home-tabs';
import type { AnyPanelTab } from '@/types/dashboard';

/**
 * Home as three tabs (docs/home-tabs.md), a trial:
 *
 *   Coordinator   the main chat, and the deck beside it
 *   Board         what your agents need from you, have finished, and are doing
 *   My stuff      your tasks, notes, stream and areas, two at a time, or the
 *                 Notes & tasks page
 *
 * The tabs are in a bar across the top of the page, with the tab's own choices
 * at its right. A tablet shows one thing at a time. A phone isn't part of it.
 */
export function HomeTabScreen({ tablet = false }: { tablet?: boolean }) {
  const { homeTab, activeView, showBoardChat } = useDashboard();
  const agent = useBoardAgent();
  const editor = activeView.kind === 'documents';
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <HomePageBar>
        {homeTab === 'mine' ? <>{tablet && !editor && <MyListSwitch />}<MyViewSwitch /></> : homeTab === 'board' ? <BoardAgentFilter />
          : <>{tablet && <CoordinatorTabletSwitch />}<HomeToolsMenu /></>}
      </HomePageBar>
      {editor ? <DocumentsPage doc={activeView.doc ?? null} />
        : homeTab === 'board' ? <WorkBoard chatId={activeView.kind === 'home' ? activeView.chat ?? null : null} agent={agent} onShowChat={showBoardChat} />
        : homeTab === 'mine' ? tablet ? <MyOneList /> : <MyLists />
        // The bar has the switch, so the panel needs no strip of its own.
        : tablet ? <div className="min-h-0 flex-1"><ContentPanel panelId="a" only={[]} /></div> : <PanelLayout key="coordinator" only={{ a: ['chat'], b: ['deck'] }} />}
    </div>
  );
}

const labelOf = (id: AnyPanelTab) => [...CORE_TABS, ...MORE_TABS].find((tab) => tab.id === id)?.label ?? id;

/** A tablet's Coordinator shows the chat or the deck, or a tool opened from More. */
function CoordinatorTabletSwitch() {
  const { panelATab, setPanelTab } = useDashboard();
  const shown = [...CORE_TABS, ...MORE_TABS].filter(({ id }) => id === 'chat' || id === 'deck' || id === panelATab);
  return <SegmentedControl mode="choice" ariaLabel="Coordinator" value={panelATab} onChange={(tab) => setPanelTab('a', tab)} grow={false}
    options={shown.map(({ id, label }) => ({ value: id, label }))} />;
}

/** Lists side by side, or one list with what you open from it in tabs. */
function MyViewSwitch() {
  const { activeView, openMyView } = useDashboard();
  return <SegmentedControl mode="choice" grow={false} ariaLabel="View" value={activeView.kind === 'documents' ? 'editor' : 'lists'} onChange={openMyView}
    options={[
      { value: 'lists', label: 'Lists', hint: 'Your lists, side by side' },
      { value: 'editor', label: 'Editor', hint: 'Notes and tasks open in tabs', shortcut: HOTKEYS.documents.label },
    ]} />;
}

const BOTH = { a: MY_LISTS, b: MY_LISTS };

/** Two panels, each with all of your lists as tabs. */
function MyLists() {
  const { myLists } = useDashboard();
  return <PanelLayout key="mine" layoutId="ri.home.mine-layout" only={BOTH}
    tabs={{ showing: myLists.sides, onPick: (panel, tab) => { if (isMyList(tab)) myLists.pick(panel, tab); } }} />;
}

/** The one list a tablet has room for, picked in the bar. */
function MyOneList() {
  const { myLists } = useDashboard();
  return <div className="min-h-0 flex-1"><ContentPanel panelId="a" mobileTab={myLists.one} /></div>;
}

function MyListSwitch() {
  const { myLists } = useDashboard();
  return <SegmentedControl mode="choice" grow={false} ariaLabel={MY_TAB_LABEL} value={myLists.one} onChange={myLists.show}
    options={MY_LISTS.map((list) => ({ value: list, label: labelOf(list) }))} />;
}
