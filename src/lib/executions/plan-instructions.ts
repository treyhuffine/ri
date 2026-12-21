import type { HarnessId } from '@/lib/harness/registry';

interface HarnessPlan {
  /** What the agent is told about its plan tool. */
  tools: string;
  /**
   * The list lasts the whole session, each step under an id never reused, so
   * new work's checklist arrives with every earlier step beside it. Progress
   * leaves those behind (lib/executions/plan.ts, `visiblePlan`). A list the
   * agent rewrites whole each time, numbered by position, shows as written:
   * a step that repeats earlier work's is new work.
   */
  listLastsSession: boolean;
}

/**
 * How each harness keeps a plan, or null for one Ri gets no plan from.
 *
 * Claude Code hands its to-do tools over only when asked (it defers them
 * behind ToolSearch), so turning them on isn't enough: in trials on 2.1.341
 * Claude planned in none of three runs with the tools on, and in the one run
 * told to load them. `ENABLE_TOOL_SEARCH=false` would also do it, by putting
 * every connector's tools in every chat. Its Tasks keep every task for the
 * session (`~/.claude/tasks/<session>/`), finished ones included, and number
 * them in one sequence. Codex's `update_plan` and OpenCode's `todowrite` send
 * the whole list each call.
 */
export const HARNESS_PLANS: Record<HarnessId, HarnessPlan | null> = {
  claude: {
    tools: 'Your plan tools are `TaskCreate` and `TaskUpdate`. If they aren\'t loaded, load both first with ToolSearch (`select:TaskCreate,TaskUpdate`). They hold your own checklist, separate from the person\'s tasks in Ri.',
    listLastsSession: true,
  },
  codex: { tools: 'Your plan tool is `update_plan`.', listLastsSession: false },
  opencode: { tools: 'Your plan tool is `todowrite`.', listLastsSession: false },
  cursor: null,
  antigravity: null,
};

/** What a chat's agent is told about keeping a plan, shown in Progress. */
export function planInstructions(harness: HarnessId): string {
  const plan = HARNESS_PLANS[harness];
  if (!plan) return '';
  return '**Keep a plan the person can follow.** When a request takes three or more steps, list them before you start. ' +
    'Mark each step in progress when you start it and done when you finish it. ' +
    `The steps appear in Progress above the message box. Skip it for questions and quick changes. ${plan.tools}`;
}
