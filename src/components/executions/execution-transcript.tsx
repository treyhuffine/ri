'use client';

import { useMemo } from 'react';
import type { WorkspaceRecord } from '@/db/types';
import { PlanBox } from '@/components/chat-ui/activity/plan-box';
import type { ChatSessionWithExecution } from '@/lib/api/dto/records';
import { useClientEventStatus, useLoadOlderEvents, useRuntimeStatus, useSessionEvents } from '@/hooks/use-execution';
import { useForkHistory } from '@/hooks/use-fork-history';
import { useSubagentLaunches } from '@/hooks/use-subagent-launches';
import { useTurnChanges } from '@/hooks/use-turn-changes';
import { useNewMessagesSince } from '@/hooks/use-workspaces';
import { useOptionalHomeContext } from '@/components/home/home-context';
import { ForkOrigin } from '@/components/chat-ui/forks/fork-origin';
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
  const { data: runtime } = useRuntimeStatus(session.id);
  const clientStatus = useClientEventStatus(session.id);
  const older = useLoadOlderEvents(session.id, events);
  // A fork starts with other chats' messages, which show above its own.
  const history = useForkHistory(session, { loaded: events?.length, hasOlder: older.hasOlder });
  const shown = useMemo(() => (events && history.events.length > 0 ? [...history.events, ...events] : events), [events, history.events]);
  const eventHeader = useMemberMessageHeader(shown, session.id);
  const launchEvents = useSubagentLaunches(session.id, events);
  const newSince = useNewMessagesSince(session);
  const messages = events?.reduce((n, event) => n + Number(event.source === 'user'), 0) ?? 0;
  // Only a chat with a folder of its own has its turns looked at.
  const { data: changes } = useTurnChanges(session.id, !!session.executionId && !isLoading, messages);
  const home = useOptionalHomeContext();
  const readerMemberId = home?.home.kind === 'team' ? home.viewer.id : null;
  // A `localhost` link in what it says is on the computer it runs on (src/components/browser/use-local-links.ts).
  const elsewhere = session.location && !session.location.isHome ? session.location.name : undefined;
  return (
    <div className="contents" data-runs-on={elsewhere}>
      <ChatAudience createdByMemberId={session.createdByMemberId} />
      <ChatTranscript
        session={session}
        events={shown}
        launchEvents={launchEvents}
        isLoading={isLoading || history.isLoading}
        clientStatus={clientStatus}
        loadOlder={older.hasOlder ? older.loadOlder : history.loadOlder}
        isLoadingOlder={older.isLoadingOlder || history.isLoadingOlder}
        hasOlder={older.hasOlder || history.hasOlder}
        isRunning={isRunning}
        runningSince={runtime?.runningSince}
        voiceSentIds={voiceSentIds}
        scrollClassName={scrollClassName}
        eventHeader={eventHeader}
        newSince={newSince}
        readerMemberId={readerMemberId}
        changes={changes}
        forkOrigin={session.forkedFrom && !older.hasOlder && <ForkOrigin from={session.forkedFrom} started={messages > 0} problem={history.problem} onRetry={history.retry} />}
        before={<SetupCard session={session} workspace={workspace} />}
        after={<PlanBox key={session.id} sessionId={session.id} isRunning={isRunning} />}
      />
    </div>
  );
}
