"use client";

import { useDashboard } from '@/contexts/dashboard-context';
import { ContentPanel } from '@/components/dashboard/content-panel';
import { HomeTabScreen } from '@/components/dashboard/home-tabs';
import { ExecutionView } from '@/components/executions/execution-view';
import { AgentView } from '@/components/agents/agent-view';
import { AppsShell } from '@/components/apps/apps-shell';
import { SkillView } from '@/components/skills/skill-view';
import { PhoneDocument } from '@/components/documents/documents-page';
import { MobileAgentsView } from './mobile-agents-view';
import { MobileMoreView } from './mobile-more-view';
import { MobileTabBar } from './mobile-tab-bar';
import { MobileTopBar } from './mobile-top-bar';
import { MobileCreateSheet } from './mobile-create-sheet';
import { useOptionalTeam, useTeamNav } from '@/components/team/team-context';
import { openChatSearch } from '@/components/workspaces/chat-search-store';

export function MobileLayout() {
  const { mobileTab, activeSessionId, activeView, goHome, homeTab } = useDashboard();
  const team = useOptionalTeam();
  const nav = useTeamNav();
  const backToAgents = team ? () => nav.show('agents') : goHome;

  // When the user has tapped into a session (the execution view), the
  // agents tab takes over the whole content area with the chat surface —
  // header + transcript + composer. The ExecutionHeader's close button
  // (which goes Home) brings them back to the workspaces list. Other tabs
  // aren't affected.
  const isExecutionActive = activeSessionId !== null;
  // An agent's view takes the agents tab over the same way: its main chat
  // full screen, with its chats and tools as tabs. Back returns to the list
  // of agents.
  const appRoute = activeView.kind === 'apps' ? activeView.route : null;
  const agentId = activeView.kind === 'agent' ? activeView.id : null;
  const agentTab = activeView.kind === 'agent' ? activeView.tab : undefined;
  // A skill's builder does the same: its chat full screen, the skill behind
  // a Chat / Skill switch.
  const skillRef = activeView.kind === 'skill' ? activeView.ref : null;

  const onHomeTab = homeTab !== null && (mobileTab === 'chat' || mobileTab === 'deck');
  // A chat open over the Board has the screen, as one on its own page does.
  const overBoard = onHomeTab && activeView.kind === 'home' && !!activeView.chat;

  const renderContent = () => {
    if (appRoute !== null) return <AppsShell route={appRoute}/>;
    // The Notes & tasks page is for a wider window. Here its address with
    // nothing open is the list of notes.
    if (activeView.kind === 'documents') return <ContentPanel panelId="a" mobileTab="notes" />;
    if (mobileTab === 'agents' && isExecutionActive) {
      return <ExecutionView sessionId={activeSessionId} />;
    }
    if (mobileTab === 'agents' && agentId) {
      return <AgentView workspaceId={agentId} tab={agentTab} onBack={backToAgents} assumeNarrow />;
    }
    if (mobileTab === 'agents' && skillRef) {
      return <SkillView skillRef={skillRef} onBack={goHome} assumeNarrow />;
    }
    // Chat and Deck are both in Today, and Board and My work beside it.
    if (onHomeTab) return <HomeTabScreen narrow="phone" />;
    switch (mobileTab) {
      case 'review':
        return <ContentPanel panelId="a" mobileTab={team ? 'chat' : 'review'} />;
      case 'chat':
        return <ContentPanel panelId="a" mobileTab="chat" />;
      case 'tasks':
        return <ContentPanel panelId="a" mobileTab="tasks" />;
      case 'notes':
        return <ContentPanel panelId="a" mobileTab="notes" />;
      case 'deck':
        return <ContentPanel panelId="a" mobileTab="deck" />;
      case 'agents':
        return <MobileAgentsView />;
      case 'more':
        return <MobileMoreView />;
      default:
        return <ContentPanel panelId="a" mobileTab="chat" />;
    }
  };

  // Hide the search/inbox top bar while in an execution chat — the
  // ExecutionHeader already serves as the page header on that screen.
  const showTopBar = !overBoard && !(mobileTab === 'agents' && (isExecutionActive || agentId || skillRef || appRoute !== null));

  if (activeView.kind === 'documents' && activeView.doc) return <PhoneDocument doc={activeView.doc} />;

  return (
    <>
      {/* On Agents, Search finds chats: the way to any chat, by name or by
          something said in it (docs/chat-lenses.md). */}
      {showTopBar && <MobileTopBar
        onOpenAccount={team ? () => nav.openSettings('access') : undefined}
        {...(mobileTab === 'agents' ? { onSearch: openChatSearch, searchLabel: 'Search chats…' } : {})}
      />}
      {/* flex-col so children (each content view + ExecutionView) get
          full width via cross-axis stretch and grow vertically through
          flex-1. Without this, ExecutionView's outer `flex flex-1`
          can't propagate (its previous parent was a non-flex block) and
          the composer floats up to wherever the transcript ends instead
          of pinning to the bottom of the viewport. Existing content
          views (`h-full` AgentsView / MoreView / ContentPanel) keep
          working because the parent now has an explicit computed
          height. */}
      <div className="flex flex-col flex-1 min-h-0 overflow-hidden">
        {renderContent()}
      </div>
      <MobileTabBar />
      <MobileCreateSheet />
    </>
  );
}
