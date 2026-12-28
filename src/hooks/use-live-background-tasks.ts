'use client';

import { useQuery } from '@tanstack/react-query';
import { useMemo } from 'react';

import {
  liveTaskIdsToFetch,
  mergeEventLists,
  selectVisibleBackgroundTasks,
  withLivePlaceholders,
} from '@/components/chat-ui/activity/background-task-visibility';
import { useBackgroundTasks, type BackgroundTask } from '@/hooks/use-background-tasks';
import { useRuntimeStatus, useSessionEvents } from '@/hooks/use-execution';
import type { ChatEventDTO } from '@/lib/api/dto/chat-event';
import { sessionsApi } from '@/lib/api/sessions';
import { isLeftRunning, isSubagentTaskType } from '@/lib/executor/background-task-event';

export interface LiveBackgroundWork {
  /** The loaded page plus the events of live tasks that started before it. */
  events: ChatEventDTO[];
  /** Every task the chat knows of, running first. */
  tasks: BackgroundTask[];
  /** Still running. */
  running: BackgroundTask[];
  /** Running subagents the chat's agent started itself, in the foreground or the background. */
  subagents: BackgroundTask[];
  /**
   * Commands the agent left running in the background (a dev server, a
   * watch). Its own foreground commands are steps of the turn, not this.
   */
  commands: BackgroundTask[];
}

export function liveWorkOf(tasks: BackgroundTask[]): Pick<LiveBackgroundWork, 'running' | 'subagents' | 'commands'> {
  const running = tasks.filter((t) => t.isActive);
  const own = running.filter((t) => !t.parentTaskId);
  return {
    running,
    subagents: own.filter((t) => isSubagentTaskType(t.taskType)),
    commands: own.filter((t) => !isSubagentTaskType(t.taskType) && isLeftRunning(t)),
  };
}

/**
 * Background work for one chat: the runtime is the authority on what is live,
 * the transcript on what each task is. The transcript loads its newest page
 * only, so a long-lived task (a dev server an agent left running) can start
 * further back than that page while the runtime still reports it live. Those
 * tasks' own events (lifecycle, launching call, output) are fetched and merged
 * in, so the box, the detail and its Stop button all cover them.
 */
export function useLiveBackgroundTasks(sessionId: string): LiveBackgroundWork {
  const { data: pageEvents } = useSessionEvents(sessionId);
  const { data: runtime } = useRuntimeStatus(sessionId);
  const runtimeHas = runtime?.backgroundTasks;
  const runtimeIds = runtime?.backgroundTaskIds;
  const pageTasks = useBackgroundTasks(pageEvents);
  const missing = useMemo(() => liveTaskIdsToFetch(pageTasks, runtimeHas, runtimeIds), [pageTasks, runtimeHas, runtimeIds]);
  const { data: olderTaskEvents } = useQuery({
    queryKey: ['session', sessionId, 'background-task-events', missing.join(',')],
    queryFn: () => sessionsApi.backgroundTaskEvents(sessionId, missing),
    enabled: missing.length > 0,
    staleTime: 30_000,
  });
  const events = useMemo(
    () => mergeEventLists(pageEvents ?? [], missing.length > 0 ? olderTaskEvents ?? [] : []),
    [pageEvents, olderTaskEvents, missing.length],
  );
  const transcriptTasks = useBackgroundTasks(events);
  // Anything the runtime reports live that no event describes still shows, unnamed, rather than hiding.
  const tasks = useMemo(
    () => withLivePlaceholders(
      selectVisibleBackgroundTasks(transcriptTasks, runtimeHas, runtimeIds),
      runtimeHas,
      runtimeIds,
    ),
    [transcriptTasks, runtimeHas, runtimeIds],
  );
  return useMemo(() => ({ events, tasks, ...liveWorkOf(tasks) }), [events, tasks]);
}
