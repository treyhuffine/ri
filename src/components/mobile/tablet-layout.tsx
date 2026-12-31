"use client";

import { useDashboard } from '@/contexts/dashboard-context';
import { ContentPanel } from '@/components/dashboard/content-panel';
import { HomeTabScreen } from '@/components/dashboard/home-tabs';
import { PowerRail } from '@/components/dashboard/power-rail';
import { ExecutionView } from '@/components/executions/execution-view';
import { DashboardAgentView } from '@/components/agents/dashboard-agent-view';
import { AppsShell } from '@/components/apps/apps-shell';
import { useOptionalHomeContext } from '@/components/home/home-context';
import { SkillView } from '@/components/skills/skill-view';
import { DocumentsPage } from '@/components/documents/documents-page';
import { MobileAgentsView } from './mobile-agents-view';

/**
 * Tablet layout (768–1024px): the desktop rail, always collapsed, and one
 * main surface, Home, an agent's view, or an execution, whichever is active.
 * The rail's Agents button opens the agent tree as a flyout over the page
 * (tap it, or rest a pointer on it), so the window never gives up 256px to
 * it. The agent view measures itself, so at these widths it shows one pane
 * at a time, picked by tabs in its header (docs/agents-view-spec.md §11).
 */
export function TabletLayout() {
  const { activeView, homeTab, mobileTab } = useDashboard();
  const team = useOptionalHomeContext()?.home.kind === 'team';

  return (
    <div className="flex flex-1 min-h-0 overflow-hidden">
      <PowerRail fixed />

      <div className="flex-1 min-w-0 min-h-0 overflow-hidden flex flex-col">
        {activeView.kind === 'apps' ? (<AppsShell route={activeView.route}/>) : activeView.kind === 'execution' ? (
          <ExecutionView sessionId={activeView.id} />
        ) : activeView.kind === 'agent' ? (
          <DashboardAgentView view={activeView} />
        ) : activeView.kind === 'skill' ? (
          <SkillView skillRef={activeView.ref} />
        ) : homeTab ? (
          <HomeTabScreen tablet />
        ) : activeView.kind === 'documents' ? (
          <DocumentsPage doc={activeView.doc ?? null} />
        ) : team && mobileTab === 'agents' ? <MobileAgentsView /> : (
          <ContentPanel panelId="a" mobileTab={team ? mobileTab === 'chat' ? 'chat' : mobileTab === 'notes' ? 'notes' : 'tasks' : undefined} />
        )}
      </div>
    </div>
  );
}
