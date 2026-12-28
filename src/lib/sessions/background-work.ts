/**
 * What a chat has running in the background, counted the way the plan box
 * shows it (docs/chat-sessions.md, "The plan box"): the subagents its agent
 * started, and the commands it left running. A subagent's own helpers report
 * to it rather than to the agent, and a foreground command is the step the
 * agent is on, so neither counts.
 *
 * The rail asks this on every refresh, so it reads what the runner remembers.
 * Connected devices include the same facts in live signals and heartbeats.
 */
import { isLeftRunning, isSubagentTaskType } from '@/lib/executor/background-task-event';
import { backgroundTaskFacts, listBackgroundTaskIds } from '@/lib/executor/live-state';

export interface BackgroundWork {
  subagents: number;
  /** Includes a task nothing describes: it's running, so it's never hidden. */
  commands: number;
}

export function backgroundWork(chatSessionId: string): BackgroundWork {
  const ids = listBackgroundTaskIds(chatSessionId);
  if (ids.length === 0) return { subagents: 0, commands: 0 };
  const known = backgroundTaskFacts(chatSessionId);
  const work: BackgroundWork = { subagents: 0, commands: 0 };
  for (const id of ids) {
    const facts = known.get(id);
    if (facts?.parentTaskId) continue;
    if (isSubagentTaskType(facts?.taskType)) work.subagents += 1;
    else if (isLeftRunning(facts ?? {})) work.commands += 1;
  }
  return work;
}
