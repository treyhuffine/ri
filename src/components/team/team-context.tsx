'use client';

import { createContext, useCallback, useContext, useMemo } from 'react';
import { usePathname, useRouter, useSearchParams } from '@/lib/navigation';
import { useOptionalDashboard } from '@/contexts/dashboard-context';
import type { AgentTab } from '@/types/dashboard';
import { isAgentTab } from '@/lib/client/active-view';
import type { TeamSettingsSectionId } from './team-settings-sections';

export interface TeamIdentity {
  team: { id: string; name: string; members: number; hostedOn: string | null };
  member: { id: string; name: string; role: 'owner' | 'member' };
}

export const TeamContext = createContext<TeamIdentity | null>(null);

/** The team and the signed-in member. Only inside a team's shell. */
export function useTeam(): TeamIdentity {
  const value = useContext(TeamContext);
  if (!value) throw new Error('useTeam is only for a team space.');
  return value;
}

export function useOptionalTeam() { return useContext(TeamContext); }

export type TeamView = 'board' | 'notes' | 'chat' | 'agents';

/**
 * Where this screen is in the team: its own URL, so a reload, a shared link
 * and the back button all keep it, and nothing another screen does moves it
 * (docs/homes-spec.md §3.2).
 */
export function useTeamNav() {
  const dashboard = useOptionalDashboard();
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const rawView = params.get('view');
  const view: TeamView = dashboard?.activeView.kind === 'agent' ? 'agents' : dashboard?.activeView.kind === 'execution' ? 'chat' : rawView === 'notes' || rawView === 'chat' || rawView === 'agents' ? rawView : params.has('session') || params.has('chat') ? 'chat' : 'board';
  const taskId = params.get('task');
  const noteId = params.get('note');
  /** The shared chat open in the Chat view (docs/homes-spec.md §9.9). */
  const chatId = params.get('chat') ?? params.get('session');
  const agentId = params.get('agent');
  const rawTab = params.get('tab') ?? params.get('agentTab');
  const agentTab = isAgentTab(rawTab) ? rawTab : undefined;
  const areaId = params.get('area');
  const mine = params.get('mine') === '1';
  /** Notes marked as decisions only (docs/homes-spec.md §9.7). */
  const decisions = params.get('kind') === 'decision';
  const panel = params.get('panel');

  const set = useCallback(
    (changes: Record<string, string | null>, mode: 'push' | 'replace' = 'push') => {
      const next = new URLSearchParams(params.toString());
      for (const [key, value] of Object.entries(changes)) {
        if (value === null || value === '') next.delete(key);
        else next.set(key, value);
      }
      const query = next.toString();
      const url = query ? `${pathname}?${query}` : pathname;
      if (mode === 'replace') router.replace(url, { scroll: false });
      else router.push(url, { scroll: false });
    },
    [params, pathname, router],
  );

  return useMemo(
    () => ({
      view,
      taskId,
      noteId,
      chatId,
      agentId,
      agentTab,
      areaId,
      mine,
      decisions,
      panel,
      settingsSection: params.get('settings'),
      openSettings: (section: TeamSettingsSectionId) => set({ panel: 'settings', settings: section }),
      remoteSetup: params.get('setup') === 'remote',
      finishRemoteSetup: () => set({ setup: null, panel: null, settings: null }, 'replace'),
      show: (next: TeamView) => dashboard && next !== 'agents' ? dashboard.showPanelTab(next === 'board' ? 'tasks' : next) : set({ view: next === 'board' ? null : next, chat: null, session: null, agent: null, agentTab: null, tab: null }),
      openAgent: (id: string, tab?: AgentTab, pinnedChatId?: string) => dashboard ? (pinnedChatId ? dashboard.openExecution(pinnedChatId) : dashboard.openAgent(id, tab)) : set({ view: pinnedChatId ? 'chat' : 'agents', agent: id, agentTab: tab ?? null, chat: pinnedChatId ?? null, session: null, task: null, note: null, panel: null }),
      openTask: (id: string) => dashboard ? dashboard.openTask(id) : set({ task: id, note: null }),
      openNote: (id: string) => dashboard ? dashboard.openNote(id) : set({ note: id, task: null }),
      pinChat: (id: string) => set({ view: 'chat', chat: id, session: null }, 'replace'),
      openChat: (id: string | null) => dashboard && id ? dashboard.openExecution(id) : set({ view: 'chat', chat: id, session: null, agent: null, agentTab: null, task: null, note: null, panel: null }),
      closeDetail: () => dashboard ? dashboard.popSlideout() : set({ task: null, note: null }, 'replace'),
      filterArea: (id: string | null) => set({ area: id }, 'replace'),
      setMine: (on: boolean) => set({ mine: on ? '1' : null }, 'replace'),
      setDecisions: (on: boolean) => set({ kind: on ? 'decision' : null }, 'replace'),
      openPanel: (name: 'settings' | 'search' | null) => set({ panel: name, settings: null }, name ? 'push' : 'replace'),
    }),
    [view, taskId, noteId, chatId, agentId, agentTab, areaId, mine, decisions, panel, set, params, dashboard],
  );
}
