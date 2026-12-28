/**
 * Progress closes the agent's checklist when its work finishes, and only
 * then (sessions/plan-close.ts). Driven through the runner's own signals, as
 * a turn's end reaches the home.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTestHome, type TestHome } from '@/test/fixtures/home';

let home: TestHome;
let chat: string;
let q: typeof import('@/lib/db/queries');
let signal: (s: import('@/lib/runner/types').RunnerSignal) => void;
let runnerState: typeof import('@/lib/runner/live-state').runnerState;
let closedFrames: number;
let unsubscribe: () => void;

const step = (title: string, status: string) => ({ id: title, title, activeTitle: null, status });
const plan = (steps: ReturnType<typeof step>[]) =>
  q.insertChatEvent({ sessionId: chat, role: 'system', source: 'system', content: 'plan', raw: { type: 'plan', steps, explanation: null } })!;
const ended = (extra: Partial<Extract<import('@/lib/runner/types').RunnerSignal, { type: 'turn_result' }>> = {}) =>
  signal({ type: 'turn_result', turnId: 't', runId: null, ok: true, error: null, summary: null, ...extra });
const status = (needsYou: boolean) => q.setChatTurnStatus(chat, { line: needsYou ? 'Pick one' : 'Done', needsYou, effort: null, unblocks: null, at: new Date().toISOString() });
const shown = () => q.getVisiblePlan(chat)?.steps.map((s) => s.title) ?? null;

beforeEach(async () => {
  home = await createTestHome({ prefix: 'ri-plan-close-' });
  q = await import('@/lib/db/queries');
  ({ runnerState } = await import('@/lib/runner/live-state'));
  const { homeSink } = await import('@/lib/executor/home-sink');
  const { subscribe, sessionChannel } = await import('@/lib/realtime/bus');
  chat = q.createChatSession({ type: 'execution', harness: 'claude', userId: 'local' }).id;
  signal = (s) => homeSink.signal(chat, s);
  closedFrames = 0;
  unsubscribe = subscribe(sessionChannel(chat), (m) => { if (m.kind === 'plan_closed') closedFrames++; });
  plan([step('Find it', 'completed'), step('Fix it', 'in_progress'), step('Ship it', 'pending')]);
});

afterEach(async () => {
  unsubscribe();
  runnerState.backgroundTasks.delete(chat);
  runnerState.backgroundTaskFacts.delete(chat);
  await home.cleanup();
});

describe('a turn that finished the work', () => {
  it('closes the checklist and tells the open chat, once', () => {
    status(false);
    ended();
    expect(shown()).toBeNull();
    expect(closedFrames).toBe(1);
    ended();
    expect(closedFrames).toBe(1);
  });

  it('closes it without a status line too, as in a main chat', () => {
    ended();
    expect(shown()).toBeNull();
  });

  it('closes after a turn the harness started itself, once its subagents are done', () => {
    runnerState.backgroundTasks.set(chat, new Set(['task-1']));
    runnerState.backgroundTaskFacts.set(chat, new Map([['task-1', { taskType: 'subagent', parentTaskId: null, backgrounded: true }]]));
    ended();
    expect(shown()).toEqual(['Find it', 'Fix it', 'Ship it']);
    runnerState.backgroundTasks.delete(chat);
    runnerState.backgroundTaskFacts.delete(chat);
    signal({ type: 'own_turn_ended', turnId: 't2', startedAt: new Date().toISOString(), reason: 'result' });
    expect(shown()).toBeNull();
  });
});

describe('work that carries on keeps its checklist', () => {
  it('when the agent asked for the person', () => {
    status(true);
    ended();
    expect(shown()).toEqual(['Find it', 'Fix it', 'Ship it']);
  });

  it('when the turn failed, was stopped or hit a limit', () => {
    ended({ ok: false, error: 'You hit your usage limit' });
    ended({ stopped: true });
    signal({ type: 'own_turn_ended', turnId: 't2', startedAt: new Date().toISOString(), reason: 'cancelled' });
    expect(shown()).toEqual(['Find it', 'Fix it', 'Ship it']);
    expect(closedFrames).toBe(0);
  });

  it('while it works toward a goal, however many turns that takes', () => {
    const goal = { objective: 'Ship it', typed: null, reason: null, blockedReason: null, startedAt: '2026-12-25T10:00:00.000Z', statusAt: '2026-12-25T10:00:00.000Z', activeMs: 0 };
    q.setChatGoal(chat, { ...goal, status: 'active' });
    ended();
    expect(shown()).toEqual(['Find it', 'Fix it', 'Ship it']);
    // Paused or stuck, it's still the work to come back to.
    for (const status of ['paused', 'blocked'] as const) {
      q.setChatGoal(chat, { ...goal, status });
      ended();
      expect(shown()).toEqual(['Find it', 'Fix it', 'Ship it']);
    }
    q.setChatGoal(chat, { ...goal, status: 'met' });
    signal({ type: 'own_turn_ended', turnId: 't2', startedAt: new Date().toISOString(), reason: 'result' });
    expect(shown()).toBeNull();
  });

  it('until a goal the agent was stuck on is cleared, with nothing else left to do', async () => {
    const { clearGoal } = await import('@/lib/executor/adapter');
    const goal = { objective: 'Ship it', typed: null, reason: null, startedAt: '2026-12-25T10:00:00.000Z', statusAt: '2026-12-25T10:00:00.000Z', activeMs: 0 };
    // Stopped by the person or a limit, the work is still there to go on with.
    for (const left of [{ status: 'paused', blockedReason: null }, { status: 'blocked', blockedReason: 'usage_limit' }] as const) {
      q.setChatGoal(chat, { ...goal, ...left });
      await clearGoal(chat);
      expect(shown()).toEqual(['Find it', 'Fix it', 'Ship it']);
    }
    q.setChatGoal(chat, { ...goal, status: 'blocked', blockedReason: 'needs_input' });
    ended();
    expect(shown()).toEqual(['Find it', 'Fix it', 'Ship it']);
    await clearGoal(chat);
    expect(shown()).toBeNull();
    expect(closedFrames).toBe(1);
  });

  it('while a subagent runs, but not for a command left running', () => {
    runnerState.backgroundTasks.set(chat, new Set(['server']));
    runnerState.backgroundTaskFacts.set(chat, new Map([['server', { taskType: 'process', parentTaskId: null, backgrounded: true }]]));
    ended();
    expect(shown()).toBeNull();
  });

  it('while a request it sent another chat is open', () => {
    const other = q.createChatSession({ type: 'execution', harness: 'codex', userId: 'local' });
    q.createAgentRequest({ id: 'req-1', sourceSessionId: chat, sourceAddress: `session:${chat}`, targetAddress: `session:${other.id}`, targetSessionId: other.id, requestKey: 'review', kind: 'question' });
    ended();
    expect(shown()).toEqual(['Find it', 'Fix it', 'Ship it']);
    q.updateAgentRequest('req-1', { status: 'completed' });
    ended();
    expect(shown()).toBeNull();
  });
});

it("shows the next work only its own steps, though Claude's list carries the old ones", () => {
  ended();
  plan([step('Find it', 'completed'), step('Fix it', 'in_progress'), step('Ship it', 'pending'), step('Write the notes', 'in_progress')]);
  expect(shown()).toEqual(['Write the notes']);
});
