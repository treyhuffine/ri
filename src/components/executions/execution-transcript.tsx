'use client';

import type { WorkspaceRecord } from '@/db/types';
import { PlanBox } from '@/components/chat-ui/activity/plan-box';
import type { ChatSessionWithExecution } from '@/lib/api/dto/records';
import { useClientEventStatus, useLoadOlderEvents, useSessionEvents } from '@/hooks/use-execution';
import { useSubagentLaunches } from '@/hooks/use-subagent-launches';
import { useTurnChanges } from '@/hooks/use-turn-changes';
import { useNewMessagesSince } from '@/hooks/use-workspaces';
import { useOptionalHomeContext } from '@/components/home/home-context';
import { ChatTranscript } from '@/components/chat-ui/chat-transcript';
import { SetupCard } from './setup-card';
import { ChatAudience, useMemberMessageHeader } from '@/components/chat-ui/member-attribution';

interface ExecutionTranscriptProps {
  session: ChatSessionWithExecution;
  workspace: WorkspaceRecord | undefined;
  isRunning: boolean;
  /** Event ids that this client sent via voice — drives the badge under user messages. */
  voiceSentIds?: ReadonlySet<string>;
  /**
   * Padding on the scroller keeps the content clear of the tools box
   * while the scrollbar stays at the far right edge of the column.
   */
  scrollClassName?: string;
}


/** The owning Home supplies authors and audience around the common transcript. */
export function ExecutionTranscript({ session, workspace, isRunning, voiceSentIds, scrollClassName }: ExecutionTranscriptProps) {
  const { data: events, isLoading } = useSessionEvents(session.id);
  const eventHeader = useMemberMessageHeader(events, session.id);
  const clientStatus = useClientEventStatus(session.id);
  const { loadOlder, isLoadingOlder, hasOlder } = useLoadOlderEvents(session.id, events);
  const launchEvents = useSubagentLaunches(session.id, events);
  const newSince = useNewMessagesSince(session);
  const messages = events?.reduce((n, event) => n + Number(event.source === 'user'), 0) ?? 0;
  // Only a chat with a folder of its own has its turns looked at.
  const { data: changes } = useTurnChanges(session.id, !!session.executionId && !isLoading, messages);
  const home = useOptionalHomeContext();
  const readerMemberId = home?.home.kind === 'team' ? home.viewer.id : null;
  return (
    <>
      <ChatAudience createdByMemberId={session.createdByMemberId} />
      <ChatTranscript
        session={session}
        events={events}
        launchEvents={launchEvents}
        isLoading={isLoading}
        clientStatus={clientStatus}
        loadOlder={loadOlder}
        isLoadingOlder={isLoadingOlder}
        hasOlder={hasOlder}
        isRunning={isRunning}
        voiceSentIds={voiceSentIds}
        scrollClassName={scrollClassName}
        eventHeader={eventHeader}
        newSince={newSince}
        readerMemberId={readerMemberId}
        changes={changes}
        before={<SetupCard session={session} workspace={workspace} />}
        after={<PlanBox key={session.id} sessionId={session.id} isRunning={isRunning} />}
      />
    </>
  );
}
