'use client';

import { useMemo } from 'react';
import { AgentIcon } from '@/components/agents/agent-icon';
import { ChipButton } from '@/components/system/chip-button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from '@/components/system/menu';
import { useDashboard } from '@/contexts/dashboard-context';
import type { WorkspaceWithCounts } from '@/db/types';
import { useActivityBuckets } from '@/hooks/use-activity-buckets';
import { useWorkspaces } from '@/hooks/use-workspaces';
import { agentsOnBoard, boardColumns } from '@/lib/sessions/work-board';

const ALL = 'all';

/** The agent Board is showing, or null for all of them. One that's been archived since is all of them again. */
export function useBoardAgent(): WorkspaceWithCounts | null {
  const { boardAgentId } = useDashboard();
  const { data: agents } = useWorkspaces({ status: 'active' });
  return (boardAgentId && agents?.find((agent) => agent.id === boardAgentId)) || null;
}

/**
 * Board for one agent at a time (docs/home-tabs.md), in the bar with Home's
 * tabs. It lists the agents that have a chat on the board, the ones waiting on
 * you most first, so it also says where your answers are needed. The count on
 * the tab stays everyone's, so what's left out is never out of sight.
 */
export function BoardAgentFilter() {
  const { setBoardAgentId } = useDashboard();
  const { recent, all } = useActivityBuckets();
  const { data: agents } = useWorkspaces({ status: 'active' });
  const shown = useBoardAgent();
  const listed = useMemo(() => {
    const here = agentsOnBoard(boardColumns(recent, all));
    // The one picked stays in the list once its last chat has left the board.
    if (shown && !here.some(({ id }) => id === shown.id)) here.push({ id: shown.id, needsYou: 0 });
    return here.flatMap(({ id, needsYou }) => {
      const agent = agents?.find((other) => other.id === id);
      return agent ? [{ agent, needsYou }] : [];
    });
  }, [recent, all, agents, shown]);
  // With one agent there's nothing to pick.
  if (listed.length < 2 && !shown) return null;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <ChipButton type="button" variant="ghost" disclosure pressed={!!shown} aria-label={shown ? `Agent: ${shown.name}` : 'All agents'} className="min-w-0 max-w-64 shrink">
          {shown && <AgentIcon workspace={shown} size="xs" className="shrink-0" />}
          <span className="min-w-0 truncate">{shown?.name ?? 'All agents'}</span>
        </ChipButton>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-64">
        <DropdownMenuRadioGroup value={shown?.id ?? ALL} onValueChange={(id) => setBoardAgentId(id === ALL ? null : id)}>
          <DropdownMenuRadioItem value={ALL}>All agents</DropdownMenuRadioItem>
          {listed.map(({ agent, needsYou }) => (
            <DropdownMenuRadioItem key={agent.id} value={agent.id} aria-label={needsYou ? `${agent.name}, ${needsYou} ${needsYou === 1 ? 'needs' : 'need'} you` : agent.name}>
              <AgentIcon workspace={agent} size="xs" className="shrink-0" />
              <span className="min-w-0 flex-1 truncate">{agent.name}</span>
              {needsYou > 0 && <span className="shrink-0 tabular-nums text-muted-foreground">{needsYou}</span>}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
