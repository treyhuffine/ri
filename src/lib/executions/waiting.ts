/**
 * When a working agent is waiting, and until when. In Persistent a Codex turn
 * stays open for hours and sleeps between looks at its work
 * (docs/persistent-mode.md), so "working" with a clock that only counts up
 * would read as stuck.
 */
import { SLEEP_TOOL, sleepDurationMs } from '@/lib/executions/tool-display';
import { isSubagentEvent } from '@/lib/executions/subagent';
import type { ChatEventRecord } from '@/lib/api/dto/records';

/** A shorter wait reads as working. */
const MIN_WAIT_MS = 60_000;

type WaitEvent = Pick<ChatEventRecord, 'source' | 'toolName' | 'toolInput' | 'externalToolCallId' | 'externalParentToolCallId' | 'createdAt'>;

/** What the main agent does. A person's message wakes a sleep, so it counts too. */
const ACTIVITY: ReadonlySet<string> = new Set(['user', 'agent', 'thinking', 'tool_call', 'tool_result', 'result']);

/**
 * The time the agent's sleep ends, or null when it isn't sleeping: the last
 * thing it did is a `sleep` with no result yet. `events` oldest first.
 */
export function waitingUntil(events: readonly WaitEvent[]): string | null {
  const last = events.findLast((event) => ACTIVITY.has(event.source) && !isSubagentEvent(event));
  if (last?.source !== 'tool_call' || last.toolName !== SLEEP_TOOL) return null;
  const ms = sleepDurationMs(last.toolInput);
  const started = Date.parse(last.createdAt);
  if (ms === null || ms < MIN_WAIT_MS || Number.isNaN(started)) return null;
  return new Date(started + ms).toISOString();
}
