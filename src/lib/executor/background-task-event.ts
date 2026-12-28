/**
 * Client-safe background-task lifecycle decoding.
 *
 * Agentex 0.0.33+ emits a provider-neutral `background_task` StreamEvent.
 * Older stored Claude events used the forward-compatible `unknown` envelope,
 * so the decoder keeps that legacy path for existing transcripts.
 *
 * This module deliberately has no Agentex import. It is shared by the server
 * executor state and browser-side transcript reducer without pulling the Node
 * SDK into the client bundle.
 */

export type BackgroundTaskPhase =
  | 'started'
  | 'progress'
  | 'completed'
  // Legacy Claude phases retained for stored 0.0.32-and-earlier events.
  | 'updated'
  | 'notification';

export type BackgroundTaskStatus =
  | 'pending'
  | 'running'
  | 'paused'
  | 'completed'
  | 'failed'
  | 'stopped'
  // Claude historically reported this terminal spelling in task patches.
  | 'killed';

export interface DecodedBackgroundTaskEvent {
  phase: BackgroundTaskPhase;
  taskId: string;
  taskType: string | null;
  status: BackgroundTaskStatus | null;
  description: string | null;
  summary: string | null;
  /** The task that started this one, when a subagent started it. Null for the chat's own tasks. */
  parentTaskId: string | null;
  /**
   * Whether the task runs detached from the call that started it, so the turn
   * can end while it keeps going. `false` is a foreground step the agent is
   * waiting on: Claude reports a long foreground command or subagent as a
   * task too. Null when the record does not say (agentex <= 0.0.56 outside
   * Claude, whose raw record carries it).
   */
  backgrounded: boolean | null;
  providerType: string | null;
  /** Claude launch tool id, available on legacy events and normalized raw. */
  toolUseId: string | null;
  /**
   * Set only on the record that actually hands the task's result back.
   *
   * A single completion arrives as two wire records — a state patch and a
   * result delivery — and before agentex 0.0.37 they normalized to the same
   * shape, so both rendered. This is what distinguishes them: the delivery
   * carries the summary and the launching tool call, the patch carries
   * neither. Null on every non-delivering record, including a task that was
   * stopped or killed (cut short, nothing handed back).
   *
   * Absent on events from agentex <= 0.0.36, which is why the transcript falls
   * back to terminality when no record in a session ever reports one.
   */
  report: {
    summary: string | null;
    outputFile: string | null;
    usage: {
      totalTokens: number | null;
      toolUses: number | null;
      durationMs: number | null;
    } | null;
  } | null;
  usage: {
    totalTokens: number | null;
    toolUses: number | null;
    durationMs: number | null;
  } | null;
}

export const TERMINAL_BACKGROUND_TASK_STATUSES: ReadonlySet<BackgroundTaskStatus> = new Set([
  'completed',
  'failed',
  'stopped',
  'killed',
]);

/**
 * Task types that are a subagent: agentex's neutral `subagent`, and the legacy
 * Claude spellings on events from 0.0.32 and earlier. Everything else is a
 * process (a shell command) or a kind agentex couldn't name.
 */
export const SUBAGENT_TASK_TYPES: readonly string[] = ['subagent', 'local_agent', 'remote_agent'];

export function isSubagentTaskType(taskType: string | null | undefined): boolean {
  return !!taskType && SUBAGENT_TASK_TYPES.includes(taskType);
}

/** Normalize agentex's `report`, absent on events from <= 0.0.36. */
function reportFrom(value: unknown): DecodedBackgroundTaskEvent['report'] {
  const r = asRecord(value);
  if (!r) return null;
  return {
    summary: str(r.summary),
    outputFile: str(r.outputFile),
    usage: usageFrom(asRecord(r.usage) ? { usage: r.usage } : null),
  };
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function str(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

function bool(value: unknown): boolean | null {
  return typeof value === 'boolean' ? value : null;
}

function num(value: unknown): number | null {
  return typeof value === 'number' ? value : null;
}

function status(value: unknown): BackgroundTaskStatus | null {
  return value === 'pending'
    || value === 'running'
    || value === 'paused'
    || value === 'completed'
    || value === 'failed'
    || value === 'stopped'
    || value === 'killed'
    ? value
    : null;
}

function usageFrom(raw: Record<string, unknown> | null): DecodedBackgroundTaskEvent['usage'] {
  const usage = asRecord(raw?.usage);
  if (!usage) return null;
  return {
    totalTokens: num(usage.total_tokens) ?? num(usage.totalTokens),
    toolUses: num(usage.tool_uses) ?? num(usage.toolUses),
    durationMs: num(usage.duration_ms) ?? num(usage.durationMs),
  };
}

/** Decode one normalized or legacy background-task lifecycle event. */
export function decodeBackgroundTaskEvent(value: unknown): DecodedBackgroundTaskEvent | null {
  const event = asRecord(value);
  if (!event) return null;

  if (event.type === 'background_task') {
    const phase = event.phase;
    if (phase !== 'started' && phase !== 'progress' && phase !== 'completed') return null;
    const taskId = str(event.taskId);
    if (!taskId) return null;

    // Agentex keeps the provider payload on `raw`. Read optional Claude-only
    // detail from it so the existing command/output sheet remains useful.
    const raw = asRecord(event.raw);
    const patch = asRecord(raw?.patch);
    const taskType = str(event.taskType);
    const description = str(event.description) ?? str(patch?.description);
    return {
      phase,
      taskId,
      taskType,
      status: status(event.status),
      description: event.providerType === 'codex' && description && isSubagentTaskType(taskType)
        ? readableTaskName(description) : description,
      summary: str(event.summary) ?? str(raw?.summary),
      // agentex 0.0.57+ names both; older builds left them on Claude's raw record.
      parentTaskId: str(event.parentTaskId) ?? str(raw?.parent_task_id),
      backgrounded: bool(event.backgrounded) ?? bool(raw?.is_backgrounded) ?? bool(patch?.is_backgrounded),
      providerType: str(event.providerType),
      toolUseId: str(event.toolUseId) ?? str(raw?.tool_use_id),
      report: reportFrom(event.report),
      usage: usageFrom(raw),
    };
  }

  // Compatibility with Agentex <=0.0.32. Claude surfaced task lifecycle as
  // an `unknown` StreamEvent with the CLI system payload nested under `raw`.
  if (event.type !== 'unknown' || event.providerType !== 'claude') return null;
  const raw = asRecord(event.raw);
  if (!raw) return null;
  const subtype = str(raw.subtype);
  const phase: BackgroundTaskPhase | null =
    subtype === 'task_started' ? 'started'
      : subtype === 'task_progress' ? 'progress'
        : subtype === 'task_updated' ? 'updated'
          : subtype === 'task_notification' ? 'notification'
            : null;
  if (!phase) return null;

  const taskId = str(raw.task_id);
  if (!taskId) return null;
  const patch = phase === 'updated' ? asRecord(raw.patch) : null;
  return {
    phase,
    taskId,
    taskType: str(raw.task_type),
    status: patch ? status(patch.status) : status(raw.status),
    description: patch ? str(patch.description) : str(raw.description),
    summary: str(raw.summary),
    parentTaskId: str(raw.parent_task_id),
    backgrounded: bool(patch ? patch.is_backgrounded : raw.is_backgrounded),
    providerType: 'claude',
    // agentex <= 0.0.32 had no delivery/patch distinction on the wire.
    report: null,
    toolUseId: str(raw.tool_use_id),
    usage: usageFrom(raw),
  };
}

/**
 * Whether this lifecycle update means the task is still active. Explicit
 * terminal status wins, followed by the provider-neutral terminal phase.
 */
export function isActiveBackgroundTaskEvent(event: DecodedBackgroundTaskEvent): boolean {
  if (event.status && TERMINAL_BACKGROUND_TASK_STATUSES.has(event.status)) return false;
  return event.phase !== 'completed';
}

/** What a task is, gathered across its records: each one says only part of it. */
export interface BackgroundTaskFacts {
  taskType: string | null;
  parentTaskId: string | null;
  backgrounded: boolean | null;
}

/** Fold one record into what is known of its task. Only its start names the type and the parent. */
export function mergeTaskFacts(known: BackgroundTaskFacts | undefined, event: DecodedBackgroundTaskEvent): BackgroundTaskFacts {
  return {
    taskType: event.taskType ?? known?.taskType ?? null,
    parentTaskId: event.parentTaskId ?? known?.parentTaskId ?? null,
    backgrounded: event.backgrounded ?? known?.backgrounded ?? null,
  };
}

/**
 * Codex names a subagent by its path in the chat ("/root/review_1513_repair").
 * The name is the last part, in words: "Review 1513 repair".
 */
export function readableTaskName(name: string): string {
  const last = /^(?:\/root\/(?:[\w-]+\/)*)?([\w-]+)$/.exec(name)?.[1];
  const words = last?.replace(/[_-]+/g, ' ').trim();
  return words ? words[0]!.toUpperCase() + words.slice(1) : name;
}

/**
 * Whether a task is work the chat's agent left running: one it started itself
 * (not a subagent's helper) that runs in the background (not the foreground
 * step it is waiting on). This is what "still going" counts: a subagent the
 * agent will hear back from, or a command such as a dev server.
 */
export function isLeftRunning(task: { parentTaskId?: string | null; backgrounded?: boolean | null }): boolean {
  return !task.parentTaskId && task.backgrounded !== false;
}
