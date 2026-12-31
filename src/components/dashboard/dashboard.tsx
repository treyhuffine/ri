"use client";

import { Suspense, useEffect, useRef, useCallback } from 'react';
import { DashboardProvider, useDashboard } from '@/contexts/dashboard-context';
import { useLatestExecutionId } from '@/hooks/use-latest-execution';
import { HOTKEYS, matchesHotkey } from '@/constants/commands';
import { TopHud } from './top-hud';
import { PowerRail } from './power-rail';
import { PanelLayout } from './panel-layout';
import { HomeTabScreen } from './home-tabs';
import { ExecutionView } from '@/components/executions/execution-view';
import { DashboardAgentView } from '@/components/agents/dashboard-agent-view';
import { AppsShell } from '@/components/apps/apps-shell';
import { SkillView } from '@/components/skills/skill-view';
import { FocusView } from './focus-view';
import { DocumentsPage } from '@/components/documents/documents-page';
import { WindowLinks } from '@/components/shared/window-links';
import { WindowTitle } from './window-title';
import { SearchOverlay } from '@/components/shared/search-overlay';
import { NoteSlideout } from '@/components/notes/note-slideout';
import { TaskSlideout } from '@/components/tasks/task-slideout';
import { TaskBoardModal } from '@/components/tasks/task-board-modal';
import { chatPullLink, requestPull } from '@/lib/client/pull-navigation';
import { OPEN_CODE_REVIEW } from '@/lib/client/code-review';
import { requestWorkbenchView, takeWorkbenchView, useWorkbenchViewRequests } from '@/components/executions/workbench/view-request';
import { CalendarModal } from '@/components/calendar/calendar-modal';
import { TriggersModal } from '@/components/triggers/triggers-modal';
import { ResultsModal } from '@/components/results/results-modal';
import { AreaSlideout } from '@/components/dashboard/area-slideout';
import { AreasSheet } from '@/components/dashboard/areas-sheet';
import { SettingsModal } from '@/components/settings/settings-modal';
import { closeSettings } from '@/components/settings/settings-store';
import { ANYWHERE, OPEN_BROWSER, showBrowser } from '@/components/browser/show-browser';
import { useLocalLinks } from '@/components/browser/use-local-links';
import { useOutsideLinks } from '@/components/browser/use-outside-links';
import { useClientLocation } from '@/hooks/use-client-location';
import { HERE, hereOn } from '@/hooks/use-native-browser';
import { FeedbackDialog } from '@/components/feedback/feedback-trigger';
import { LaunchModal } from '@/components/workspaces/launcher/launch-modal';
import { ChatSearchModal } from '@/components/workspaces/chat-search-modal';
import { ArchiveChatsModal } from '@/components/workspaces/archive-chats-modal';
import { MobileLayout } from '@/components/mobile/mobile-layout';
import { TabletLayout } from '@/components/mobile/tablet-layout';
import { AuthRecoveryCard } from '@/components/auth/auth-recovery-card';
import { useRailContextHydrate } from '@/hooks/use-rail-context-hydrate';
import { useGlobalSessionStream } from '@/hooks/use-global-session-stream';
import { useHarnessCatalogRefresh } from '@/hooks/use-harness-catalog-refresh';
import { useViewportTier } from '@/hooks/use-viewport-tier';
import { useTeamRefresh } from '@/components/spaces/use-team-refresh';
import { TaskLaunchIntent } from '@/components/tasks/task-launch-intent';
import { HomeShell } from '@/components/home/home-shell';
import { HomeBoundary, useHomeContext } from '@/components/home/home-context';
import { TeamSettings } from '@/components/team/team-settings';
import { useSearchParams } from '@/lib/navigation';
import { MobileAgentsView } from '@/components/mobile/mobile-agents-view';
import { TeamSearch } from '@/components/team/team-search';
import { ScratchpadColumn, ScratchpadSheet, ScratchpadShortcut } from '@/components/scratchpad/scratchpad-host';
import { DeckContainer } from '@/components/deck/deck-container';
import { closeTaskBoard, toggleBoard } from '@/lib/client/task-board';
import { closeCalendarModal, toggleCalendarModal } from '@/lib/client/calendar-modal';
import { installShortcutHints, placeKeyBlocked } from '@/lib/client/place-keys';
import { ShortcutBadges } from '@/components/shared/shortcut-badges';
import { openLauncher } from '@/components/workspaces/launcher/launcher-store';
import { openChatSearch } from '@/components/workspaces/chat-search-store';

export function DashboardShell() {
  const team = useHomeContext().home.kind === 'team';
  const params = useSearchParams();
  const allAgents = team && params.get('view') === 'agents';
  const {
    activeView, showPanelTab, setMobileTab, setPanelTab,
    goHome, homeTabs, homeTab, openHomeTab,
    openExecution,
    openDocuments,
    openNoteId, openTaskId, openAreaId, areasListOpen,
    popSlideout, closeAllSlideouts, slideoutStack,
    triggerVoiceChat,
    toggleQuickCapture,
    toggleRailCollapsed,
    toggleExecutionRailOpen,
    toggleAppsRailOpen,
  } = useDashboard();

  // Home, an agent's view, or an execution (see `ActiveView`). A missing or
  // archived id renders "not found" inside its view and offers a way back.
  // Execution and Apps have their own compact rail state. Home and agent
  // views retain the person's global preference.
  const isExecutionView = activeView.kind === 'execution';
  // The Notes & tasks page is part of Home there (docs/home-tabs.md).
  const isHome = activeView.kind === 'home' || homeTab !== null;

  // Sync the rail GET's pending/running snapshots into the dashboard
  // context so the header's status pills and the agent rows' status pips
  // both reflect cross-session state. The global lifecycle stream refreshes
  // background sessions, with the rail poll as a safety net.
  useRailContextHydrate();
  useGlobalSessionStream();
  useHarnessCatalogRefresh();
  // Keep a ref so the keyboard handler can read the current rail context
  // without re-binding on every navigation.
  // Home's tabs are full screens, so the rail starts folded there as it does in a chat.
  const railView = homeTab ? 'execution' : activeView.kind;
  const railViewRef = useRef(railView);
  useEffect(() => { railViewRef.current = railView; }, [railView]);

  // Latest validated execution id — drives ⌘E "reopen" from the
  // dashboard. Kept in a ref so the global keydown handler can read
  // the current value without re-subscribing as the rail data changes.
  const latestExecutionId = useLatestExecutionId();
  const latestExecutionIdRef = useRef(latestExecutionId);
  useEffect(() => { latestExecutionIdRef.current = latestExecutionId; }, [latestExecutionId]);

  // Global hotkeys: voice chat (⌘J), quick capture (⌘⇧K), rail toggle (⌘\)
  // and the rail's places (New chat, Search chats, the Board's two views,
  // Calendar, Notes & tasks). A team has New chat and Search chats in its
  // rail, and none of the others. ⌘\ toggles the current view's rail override, or
  // the global preference on Home and agent views.
  useEffect(() => installShortcutHints(), []);
  useEffect(() => {
    // Over a window, a note or the calendar, Board's tab is still behind it.
    const goToBoard = () => { closeTaskBoard(); closeCalendarModal(); closeAllSlideouts(); openHomeTab('board'); };
    const handleKeyDown = (e: KeyboardEvent) => {
      const place = matchesHotkey(e, HOTKEYS.newChat) ? () => openLauncher({ workspaceId: null })
        : matchesHotkey(e, HOTKEYS.searchChats) ? openChatSearch
        : team ? null
        : matchesHotkey(e, HOTKEYS.agentBoard) ? () => { if (homeTabs) goToBoard(); else toggleBoard('activity'); }
        : matchesHotkey(e, HOTKEYS.taskBoard) ? () => toggleBoard('tasks')
        : matchesHotkey(e, HOTKEYS.calendar) ? toggleCalendarModal
        : matchesHotkey(e, HOTKEYS.documents) ? openDocuments
        : null;
      if (place) {
        if (placeKeyBlocked(e)) return;
        e.preventDefault();
        place();
        return;
      }
      if (!team && matchesHotkey(e, HOTKEYS.voiceChat)) {
        e.preventDefault();
        triggerVoiceChat();
        return;
      }
      if (!team && matchesHotkey(e, HOTKEYS.quickCapture)) {
        e.preventDefault();
        toggleQuickCapture();
        return;
      }
      if (matchesHotkey(e, HOTKEYS.toggleRail)) {
        e.preventDefault();
        if (railViewRef.current === 'execution') {
          toggleExecutionRailOpen();
        } else if (railViewRef.current === 'apps') {
          toggleAppsRailOpen();
        } else {
          toggleRailCollapsed();
        }
        return;
      }
      if (matchesHotkey(e, HOTKEYS.closeView)) {
        // Close whichever view is open. From Home, reopen the latest execution.
        if (!isHome) {
          e.preventDefault();
          goHome();
          return;
        }
        const latest = latestExecutionIdRef.current;
        if (latest) {
          e.preventDefault();
          openExecution(latest);
        }
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [triggerVoiceChat, toggleQuickCapture, toggleRailCollapsed, toggleExecutionRailOpen, toggleAppsRailOpen, goHome, openExecution, openDocuments, isHome, team, homeTabs, openHomeTab, closeAllSlideouts]);

  const hasHistory = slideoutStack.length > 1;
  const tier = useViewportTier();
  const openTool = useRef<(settled: boolean, view: 'review' | 'browser') => string>(() => 'home');
  useEffect(() => {
    if (team || !tier) return;
    // Open a tool where the person is, and say where (for Code review, the
    // scope a requested PR is held for). A chat or agent shows it in its own.
    // `settled` means the page has loaded, so a mounted workbench has already
    // taken the ask by the time `requestWorkbenchView` returns. One that's left
    // waiting has no workbench (a main chat or another chat with no tools), so
    // Home's opens instead of nothing. On a fresh load the ask waits for the
    // workbench to mount, as before.
    const open = (settled = true, view: 'review' | 'browser' = 'review') => {
      const target = activeView.kind === 'execution' && !activeView.history ? activeView.id
        : activeView.kind === 'agent' ? 'agent:' + activeView.id : null;
      if (target) {
        requestWorkbenchView(target, view);
        if (!settled || !takeWorkbenchView(target)) return target;
      }
      if (activeView.kind !== 'home' && !homeTab) goHome();
      if (tier === 'phone') {
        setMobileTab(view === 'review' ? 'review' : 'more');
        // The phone's Browser is a page of More, which takes this as it opens.
        if (view === 'browser') requestWorkbenchView('home', view);
      } else if (tier === 'tablet') setPanelTab('a', view);
      else showPanelTab(view);
      return 'home';
    };
    openTool.current = open;
    const openFromEvent = () => requestPull(open(), null);
    const follow = (event: MouseEvent) => {
      const ref = chatPullLink(event);
      if (!ref || (activeView.kind === 'execution' && activeView.history)) return;
      event.preventDefault();
      requestPull(open(), ref);
    };
    document.addEventListener('click', follow, true);
    window.addEventListener(OPEN_CODE_REVIEW, openFromEvent);
    const url = new URL(window.location.href);
    if (url.searchParams.has('codeReview')) {
      url.searchParams.delete('codeReview');
      window.history.replaceState(window.history.state, '', url);
      requestPull(open(false), null);
    }
    return () => {
      document.removeEventListener('click', follow, true);
      window.removeEventListener(OPEN_CODE_REVIEW, openFromEvent);
    };
  }, [activeView, homeTab, team, tier, goHome, setMobileTab, setPanelTab, showPanelTab]);
  // A link clicked in another app opens in the person's own browser, wherever they are in Ri.
  useOutsideLinks(team || !tier ? null : (settled, profile) => {
    closeSettings();
    showBrowser(ANYWHERE, profile ? hereOn(profile) : HERE);
    const target = openTool.current(settled, 'browser');
    // Whatever was on screen last may have no tools to show it in.
    if (!settled && target !== 'home') setTimeout(() => { if (takeWorkbenchView(target)) openTool.current(true, 'browser'); }, 3_000);
  });
  useLocalLinks(useClientLocation().kind === 'remote' && !team && !!tier);
  useEffect(() => {
    const show = () => { closeSettings(); openTool.current(true, 'browser'); };
    window.addEventListener(OPEN_BROWSER, show);
    return () => window.removeEventListener(OPEN_BROWSER, show);
  }, []);
  // The main chat asks for them in the browser. A phone has no tab to show it in, so its card opens it instead.
  useWorkbenchViewRequests(isHome && !team && (tier === 'desktop' || tier === 'tablet') ? 'home' : null, useCallback(({ view }) => {
    if (view !== 'browser') return;
    if (tier === 'tablet') setPanelTab('a', 'browser');
    else showPanelTab('browser');
  }, [tier, setPanelTab, showPanelTab]));

  return (
    // Light or dark is the document's to say (`APPEARANCE_SCRIPT`). The server only knows
    // dark, so a class here showed a dark page in a light window until React started.
    <div>
      {!team && <><PersonalDashboardServices /><WindowTitle view={activeView} /></>}
      <HomeShell header={<div className="hidden md:block"><TopHud /></div>}>
        {/* One layout for the viewport (useViewportTier). All three render
            only while the viewport isn't known yet, hidden by CSS. */}
        {/* Mobile layout: <md */}
        {(tier === null || tier === 'phone') && (
          <div className="flex flex-col flex-1 min-h-0 overflow-hidden md:hidden">
            <MobileLayout />
          </div>
        )}

        {/* Tablet layout: md–lg */}
        {(tier === null || tier === 'tablet') && (
          <div className="hidden md:flex lg:hidden flex-1 min-h-0 overflow-hidden">
            <TabletLayout />
          </div>
        )}

        {/* Desktop layout: ≥lg */}
        {(tier === null || tier === 'desktop') && (
          <div className="hidden lg:flex flex-1 min-h-0 overflow-hidden">
            <PowerRail compact={isExecutionView || homeTab !== null} />
            {activeView.kind === 'apps' ? (<AppsShell route={activeView.route}/>) : activeView.kind === 'execution' ? (
              <ExecutionView sessionId={activeView.id} />
            ) : activeView.kind === 'agent' ? (
              <DashboardAgentView view={activeView} />
            ) : activeView.kind === 'skill' ? (
              <SkillView skillRef={activeView.ref} />
            ) : homeTab ? (
              <HomeTabScreen />
            ) : activeView.kind === 'documents' ? (
              <DocumentsPage doc={activeView.doc ?? null} />
            ) : (
              allAgents ? <MobileAgentsView /> : <PanelLayout />
            )}
            {/* Working memory, or the deck, beside every screen (docs/scratchpad.md). */}
            {!team && <ScratchpadColumn deck={<DeckContainer />} />}
          </div>
        )}

        {!team && <FocusView />}
        {team ? <TeamSearch /> : <SearchOverlay />}
        <TaskBoardModal />
        {!team && <><CalendarModal /><TriggersModal /></>}
        <ResultsModal />
        <NoteSlideout
          noteId={openNoteId}
          onClose={popSlideout}
          onCloseAll={closeAllSlideouts}
          hasHistory={hasHistory}
        />
        <TaskSlideout
          taskId={openTaskId}
          onClose={popSlideout}
          onCloseAll={closeAllSlideouts}
          hasHistory={hasHistory}
        />
        <AreaSlideout
          areaId={openAreaId}
          onClose={popSlideout}
          onCloseAll={closeAllSlideouts}
          hasHistory={hasHistory}
        />
        <AreasSheet
          open={areasListOpen}
          onOpenChange={(open) => { if (!open) closeAllSlideouts() }}
        />
        {team ? <TeamSettings /> : <SettingsModal />}
        <FeedbackDialog />
        <LaunchModal />
        {!team && <TaskLaunchIntent />}
        <ChatSearchModal />
        <ArchiveChatsModal />
        <ShortcutBadges />
        <WindowLinks />
        {!team && <><ScratchpadSheet /><ScratchpadShortcut /><AuthRecoveryCard /></>}
      </HomeShell>
    </div>
  );
}

function PersonalDashboardServices() {
  useTeamRefresh();
  return null;
}


export function Dashboard() {
  // Suspense boundary is required because DashboardProvider reads the URL via
  // useSearchParams (the source of truth for `activeView`).
  return (
    <Suspense fallback={null}>
      <HomeBoundary><DashboardProvider>
        <DashboardShell />
      </DashboardProvider></HomeBoundary>
    </Suspense>
  );
}
