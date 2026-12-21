/**
 * The agent's plan: its own to-do list, as agentex reports it (`plan` events,
 * agentex 0.0.57+, with `ProviderConfig.planTools` on). Each event carries the
 * whole current list, stored as one `system` row whose content is `plan`. The
 * transcript never shows those rows: Progress above the message box does
 * (components/chat-ui/activity/plan-box.tsx).
 *
 * Client-safe: no agentex import, so the browser can decode stored rows.
 */

/** `chat_events.content` of a stored plan row (`source: 'system'`). */
export const PLAN_EVENT_CONTENT = 'plan';

export type PlanStepStatus = 'pending' | 'in_progress' | 'completed' | 'cancelled';

export interface PlanStep {
  /** Stable within one plan: the harness's id, else the step's position. */
  id: string;
  title: string;
  /** Present-tense label while the step runs, when the harness has one. */
  activeTitle: string | null;
  status: PlanStepStatus;
}

export interface PlanSnapshot {
  /** When this version of the plan was written. */
  at: string;
  steps: PlanStep[];
  explanation: string | null;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value : null;
}

const STATUSES: ReadonlySet<string> = new Set(['pending', 'in_progress', 'completed', 'cancelled']);

/** The steps a stored plan row carries (the whole agentex event, or the DTO's trimmed `{ steps, explanation }`). */
export function decodePlan(raw: unknown): Omit<PlanSnapshot, 'at'> | null {
  const record = asRecord(raw);
  if (!record || !Array.isArray(record.steps)) return null;
  const steps: PlanStep[] = [];
  for (const item of record.steps) {
    const step = asRecord(item);
    const title = text(step?.title);
    if (!step || !title) continue;
    steps.push({
      id: text(step.id) ?? String(steps.length + 1),
      title,
      activeTitle: text(step.activeTitle),
      status: typeof step.status === 'string' && STATUSES.has(step.status) ? step.status as PlanStepStatus : 'pending',
    });
  }
  return { steps, explanation: text(record.explanation) };
}

/** Whether a row is a stored plan. */
export function isPlanRow(row: { source: string; content: string | null }): boolean {
  return row.source === 'system' && row.content === PLAN_EVENT_CONTENT;
}

/**
 * The checklist a chat had when its work last finished: its plan event's id
 * (`chat_sessions.plan_closed_id`) and the steps that event holds.
 */
export interface ClosedPlan {
  id: string;
  steps: PlanStep[];
}

const stepKey = (step: PlanStep) => JSON.stringify([step.id, step.title, step.status]);

/**
 * What Progress shows: the latest checklist, or nothing once finished work
 * closed it. Where the harness's list lasts the whole session (Claude's
 * Tasks), new work's checklist arrives with every earlier step beside it, so
 * the steps still there unchanged from the closed checklist stay behind,
 * including one the agent forgot to check off. A list the agent rewrites
 * whole, numbered by position (Codex, OpenCode), shows as written: the same
 * step repeated is new work.
 */
export function visiblePlan(
  latest: (PlanSnapshot & { id: string }) | null,
  closed: ClosedPlan | null,
  listLastsSession: boolean,
): PlanSnapshot | null {
  if (!latest || latest.id === closed?.id) return null;
  if (!closed || !listLastsSession) return latest;
  const settled = new Set(closed.steps.map(stepKey));
  const steps = latest.steps.filter((step) => !settled.has(stepKey(step)));
  return steps.length > 0 ? { ...latest, steps } : null;
}

/** Whether any step is still to do or under way. A plan with none left is finished. */
export function planIsOpen(plan: Pick<PlanSnapshot, 'steps'> | null): boolean {
  return !!plan && plan.steps.some((step) => step.status === 'pending' || step.status === 'in_progress');
}

/** "3 of 5 steps done". A dropped step is no longer part of the count. */
export function planProgress(steps: readonly PlanStep[]): string {
  const kept = steps.filter((step) => step.status !== 'cancelled');
  return `${kept.filter((step) => step.status === 'completed').length} of ${kept.length} ${kept.length === 1 ? 'step' : 'steps'} done`;
}
