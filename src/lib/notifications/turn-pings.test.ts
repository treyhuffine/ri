/**
 * Pings at the end of a turn, against a real (temp) home: what Ri sends when
 * a turn it sent ends, when a turn Claude started itself ends, and when work
 * that promised a report stops before any turn brings it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestHome, type TestHome } from '@/test/fixtures/home';
import * as q from '@/lib/db/queries';
import type { ChatSessionRecord } from '@/db/types';
import { runnerState } from '@/lib/runner/live-state';
import { parseStreamEvent } from '@/lib/runner/parse';
import type { ChatGoal } from '@/lib/goals/goal';
import type { ChatTurnStatus } from '@/lib/sessions/turn-status';
import type { NotificationEvent } from './types';

const sent = vi.hoisted(() => [] as NotificationEvent[]);
vi.mock('./notify', async (actual) => ({
  ...(await actual<typeof import('./notify')>()),
  notify: vi.fn(async (event: NotificationEvent) => { sent.push(event); }),
}));
vi.mock('@agentex/agent', () => ({}));

const { notifyRunTerminal } = await import('./emit');
const { STOPPED_GRACE_MS, _owedReport, noteChatQuiet, noteGoalCleared, notifyOwnTurnEnded } = await import('./turn-pings');

let home: TestHome;
let chat: ChatSessionRecord;
let clock: number;

const START = '2026-12-03T10:00:00.000Z';
const at = (offsetSeconds: number) => new Date(Date.parse(START) + offsetSeconds * 1000).toISOString();

beforeEach(async () => {
  sent.length = 0;
  home = await createTestHome({ prefix: 'ri-turn-pings-' });
  const workspace = q.createWorkspace({ name: 'App', cwd: home.root, isGit: false, filesToCopy: [] });
  chat = q.createExecutionWithChat({ workspaceId: workspace.id, harness: 'claude', label: 'Fix auth' }).session;
  clock = Date.parse(START);
});

afterEach(async () => {
  vi.useRealTimers();
  runnerState.backgroundTasks.delete(chat.id);
  runnerState.backgroundTaskFacts.delete(chat.id);
  runnerState.runningSessions.delete(chat.id);
  await home.cleanup();
});

function event(input: Partial<Parameters<typeof q.insertChatEvent>[0]>) {
  clock += 1000;
  return q.insertChatEvent({ sessionId: chat.id, role: 'assistant', source: 'agent', createdAt: new Date(clock).toISOString(), ...input });
}
const prompt = (content: string) => event({ role: 'user', source: 'user', content });
const reply = (content: string) => event({ content });

function status(line: string, needsYou: boolean, atIso: string): void {
  const value: ChatTurnStatus = { line, needsYou, effort: needsYou ? 'quick' : null, unblocks: null, at: atIso };
  q.setChatTurnStatus(chat.id, value);
}

/** A subagent the agent started, still running: its start event, and the runtime listing it. */
function subagentRunning(taskType = 'subagent'): void {
  const row = parseStreamEvent(chat.id, {
    type: 'background_task', phase: 'started', taskId: 'task-1', taskType, description: 'Review the diff', status: 'running',
    providerType: 'claude', sessionId: 'native-1', messageId: null, eventId: null, parentToolCallId: null, timestamp: at(5), raw: {},
  } as never);
  q.insertChatEvent(row!);
  runnerState.backgroundTasks.set(chat.id, new Set(['task-1']));
  runnerState.backgroundTaskFacts.set(chat.id, new Map([['task-1', { taskType, parentTaskId: null, backgrounded: true }]]));
}

function workEnded(): void {
  runnerState.backgroundTasks.delete(chat.id);
  runnerState.backgroundTaskFacts.delete(chat.id);
}

/** A run Ri sent, started at START. */
function startRun(opts: { triggerId?: string } = {}) {
  const run = q.createRun({ harness: 'claude', triggerKind: opts.triggerId ? 'cron' : 'manual', triggerId: opts.triggerId, status: 'queued', chatSessionId: chat.id, executionId: chat.executionId });
  q.markRunStarted(run.id, START);
  return run;
}
async function complete(run: { id: string }, failed = false) {
  if (failed) q.markRunFailed(run.id, { errorCode: 'agent_error', errorMessage: 'It broke.' });
  else q.markRunCompleted(run.id);
  await notifyRunTerminal(run.id);
}

/** Another chat's message, taken in by this run. */
function answersAnotherChat(runId: string): void {
  const other = q.createChatSession({ harness: 'claude', type: 'execution', userId: 'local' });
  const id = crypto.randomUUID();
  q.createAgentDelivery({
    id, kind: 'message', senderKind: 'agent', sourceSessionId: other.id, targetAddress: `session:${chat.id}`, targetSessionId: chat.id,
    eventId: `event-${id}`, payload: { version: 1, content: 'Is a backfill needed?', prompt: 'Is a backfill needed?', attachments: [] },
    status: 'accepted', acceptedByRunId: runId,
  });
}

const ownTurn = (startedAt: string, reason = 'result') => ({ type: 'own_turn_ended' as const, turnId: 'turn-1', startedAt, reason });
/** A moment after now: a turn Claude starts itself comes after the run whose work it carries on. */
const soon = (seconds: number) => new Date(Date.now() + seconds * 1000).toISOString();

describe('the end of a turn Ri sent', () => {
  it('leads a needs-you ping with what the agent needs, and drops the check mark', async () => {
    const run = startRun();
    prompt('Merge the nine PRs');
    reply('All nine are merged. The exposure change is being built.');
    status('Give the go for staging', true, at(30));
    await complete(run);

    expect(sent).toHaveLength(1);
    expect(sent[0].title).toBe('Needs you · Fix auth');
    expect(sent[0].body).toBe('Give the go for staging');
    expect(sent[0].fullBody).toBe('Give the go for staging\n\nAll nine are merged. The exposure change is being built.');
  });

  it('pings your own finished work with its reply', async () => {
    const run = startRun();
    prompt('Fix the bug');
    reply('Fixed it. Tests pass.');
    status('Fixed the bug, nothing needed', false, at(30));
    await complete(run);
    expect(sent.map((e) => [e.title, e.body])).toEqual([['✅ Fix auth', 'Fixed it. Tests pass.']]);
  });

  it('ignores a status from an earlier turn', async () => {
    status('Give the go for staging', true, at(-600));
    const run = startRun();
    prompt('Also fix the typo');
    reply('Fixed.');
    await complete(run);
    expect(sent[0].title).toBe('✅ Fix auth');
  });

  it('stays quiet when an answer to another chat needs nothing, and pings when it needs you', async () => {
    const quiet = startRun();
    answersAnotherChat(quiet.id);
    reply('No backfill needed.');
    status('Answered: no backfill needed', false, at(30));
    await complete(quiet);
    expect(sent).toEqual([]);

    const asks = startRun();
    answersAnotherChat(asks.id);
    reply('A backfill is needed. Approve it?');
    status('Approve the backfill', true, at(40));
    await complete(asks);
    expect(sent.map((e) => e.title)).toEqual(['Needs you · Fix auth']);
  });

  it('stays quiet when a schedule’s run needs nothing', async () => {
    const trigger = q.createTrigger({ name: 'Nightly', targetKind: 'coordinator', harness: 'claude', prompt: 'Check CI', kind: 'manual', enabled: true });
    const run = startRun({ triggerId: trigger.id });
    reply('CI is green.');
    status('CI is green, nothing needed', false, at(30));
    await complete(run);
    expect(sent).toEqual([]);
  });

  it('still pings an answer to another chat when the agent set no status', async () => {
    const run = startRun();
    answersAnotherChat(run.id);
    reply('Done.');
    await complete(run);
    expect(sent.map((e) => e.title)).toEqual(['✅ Fix auth']);
  });

  it('always pings a failure', async () => {
    subagentRunning();
    const run = startRun();
    await complete(run, true);
    expect(sent.map((e) => e.title)).toEqual(['❌ Fix auth']);
  });
});

describe('work still running at the end of a turn', () => {
  it('holds the ping while a subagent runs, and owes a report on it', async () => {
    subagentRunning();
    const run = startRun();
    reply('Started a review. I’ll report when it’s back.');
    await complete(run);
    expect(sent).toEqual([]);
    expect(_owedReport(chat.id)).toBeDefined();
  });

  it('does not hold it for a command left running, like a dev server', async () => {
    subagentRunning('process');
    const run = startRun();
    reply('The dev server is up on :3000.');
    await complete(run);
    expect(sent.map((e) => e.title)).toEqual(['✅ Fix auth']);
    expect(_owedReport(chat.id)).toBeUndefined();
  });

  it('pings a question at once, even with a subagent still running', async () => {
    subagentRunning();
    const run = startRun();
    reply('Review running. Meanwhile, which branch should I target?');
    status('Pick the target branch', true, at(30));
    await complete(run);
    expect(sent.map((e) => e.title)).toEqual(['Needs you · Fix auth']);
    expect(_owedReport(chat.id)).toBeUndefined();
  });

  it('says the work stopped when no turn reports on it, and marks the chat unread', async () => {
    subagentRunning();
    const run = startRun();
    await complete(run);
    vi.useFakeTimers();
    workEnded();
    noteChatQuiet(chat.id);
    vi.advanceTimersByTime(STOPPED_GRACE_MS - 1);
    expect(sent).toEqual([]);
    vi.advanceTimersByTime(1);

    expect(sent).toHaveLength(1);
    expect(sent[0].title).toBe('Needs you · Fix auth');
    expect(sent[0].body).toMatch(/stopped before it reported back/);
    expect(q.getChatSession(chat.id)!.unreadMarkerAt).toBeTruthy();
    expect(_owedReport(chat.id)).toBeUndefined();
  });

  it('says nothing more when the turn that reports comes in time', async () => {
    subagentRunning();
    const run = startRun();
    await complete(run);
    vi.useFakeTimers();
    workEnded();
    noteChatQuiet(chat.id);

    // Claude wakes on the subagent's report and finishes.
    reply('The review passed. Ready to merge.');
    status('Say "merge 1345" to merge it', true, soon(2));
    await notifyOwnTurnEnded(chat.id, ownTurn(soon(1)));
    vi.advanceTimersByTime(STOPPED_GRACE_MS);

    expect(sent.map((e) => [e.title, e.body])).toEqual([['Needs you · Fix auth', 'Say "merge 1345" to merge it']]);
  });

  it('waits out a reporting turn that runs past the grace', async () => {
    subagentRunning();
    const run = startRun();
    await complete(run);
    vi.useFakeTimers();
    workEnded();
    noteChatQuiet(chat.id);
    runnerState.runningSessions.add(chat.id);
    vi.advanceTimersByTime(STOPPED_GRACE_MS);
    expect(sent).toEqual([]);
  });
});

describe('a goal', () => {
  const goal = (more: Partial<ChatGoal>, seconds = 0) => q.setChatGoal(chat.id, {
    objective: 'Every page loads fast', typed: null, status: 'active', reason: null, blockedReason: null, startedAt: soon(-60), statusAt: soon(seconds), activeMs: 0, ...more,
  });
  /** The turn ended with the goal still active, so nothing was said yet. */
  async function turnEndedMidGoal() {
    goal({}, -60);
    const run = startRun();
    reply('Home and search are done. Settings next.');
    await complete(run);
    expect(sent).toEqual([]);
    expect(_owedReport(chat.id)).toBeDefined();
  }

  it('holds the ping between its turns, and pings when a later one meets it', async () => {
    await turnEndedMidGoal();
    reply('Every page loads in under a second.');
    goal({ status: 'met' }, 5);
    await notifyOwnTurnEnded(chat.id, ownTurn(soon(1)));
    expect(sent.map((e) => [e.title, e.body])).toEqual([['✅ Fix auth', 'Every page loads in under a second.']]);
    noteChatQuiet(chat.id);
    expect(sent).toHaveLength(1);
  });

  it('pings at once when it settles after its turn ended', async () => {
    await turnEndedMidGoal();
    goal({ status: 'met' }, 5);
    noteChatQuiet(chat.id);
    expect(sent.map((e) => e.title)).toEqual(['✅ Fix auth']);
    expect(_owedReport(chat.id)).toBeUndefined();
  });

  it('leads with why it stopped short', async () => {
    await turnEndedMidGoal();
    reply('I need the staging password.');
    goal({ status: 'blocked', blockedReason: 'needs_input', reason: 'The staging password is missing.' }, 5);
    await notifyOwnTurnEnded(chat.id, ownTurn(soon(1)));
    expect(sent.map((e) => [e.title, e.body])).toEqual([['Needs you · Fix auth', 'Goal: needs you to go on. The staging password is missing.']]);
  });

  it('says nothing when the person paused or cleared it', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout'] });
    for (const status of ['paused', 'cleared'] as const) {
      await turnEndedMidGoal();
      goal({ status }, 5);
      if (status === 'paused') await notifyOwnTurnEnded(chat.id, ownTurn(soon(1)));
      noteChatQuiet(chat.id);
      vi.advanceTimersByTime(STOPPED_GRACE_MS);
      expect(sent).toEqual([]);
      expect(_owedReport(chat.id)).toBeUndefined();
    }
  });

  it('owes nothing once the person clears it, unless a subagent is still at work', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout'] });
    await turnEndedMidGoal();
    q.setChatGoal(chat.id, null);
    noteGoalCleared(chat.id);
    noteChatQuiet(chat.id);
    vi.advanceTimersByTime(STOPPED_GRACE_MS);
    expect(sent).toEqual([]);

    await turnEndedMidGoal();
    subagentRunning();
    q.setChatGoal(chat.id, null);
    noteGoalCleared(chat.id);
    workEnded();
    noteChatQuiet(chat.id);
    vi.advanceTimersByTime(STOPPED_GRACE_MS);
    expect(sent.map((e) => e.title)).toEqual(['Needs you · Fix auth']);
  });

  it('says the work stopped when the goal is still on and no turn follows', async () => {
    await turnEndedMidGoal();
    vi.useFakeTimers();
    noteChatQuiet(chat.id);
    vi.advanceTimersByTime(STOPPED_GRACE_MS);
    expect(sent.map((e) => e.title)).toEqual(['Needs you · Fix auth']);
  });
});

describe('the end of a turn Claude started itself', () => {
  it('pings when it needs you, which it never did before', async () => {
    const run = startRun();
    await complete(run);
    sent.length = 0;
    reply('#1345 passed review and the fixes are in.');
    const startedAt = soon(1);
    status('Say "merge 1345" to merge it', true, soon(2));
    await notifyOwnTurnEnded(chat.id, ownTurn(startedAt));

    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      type: 'execution.finished',
      title: 'Needs you · Fix auth',
      body: 'Say "merge 1345" to merge it',
      url: `/?session=${chat.id}`,
      dedupeKey: `execution.finished:own:${chat.id}:${startedAt}`,
    });
  });

  it('pings your finished work with its reply', async () => {
    const run = startRun();
    await complete(run);
    sent.length = 0;
    reply('The review is back and every fix is in.');
    await notifyOwnTurnEnded(chat.id, ownTurn(soon(1)));
    expect(sent.map((e) => [e.title, e.body])).toEqual([['✅ Fix auth', 'The review is back and every fix is in.']]);
  });

  it('is for whoever the run it carries on was for', async () => {
    const run = startRun();
    answersAnotherChat(run.id);
    status('Checking, nothing needed yet', false, at(30));
    await complete(run);
    reply('No backfill needed after all.');
    status('Answered: no backfill needed', false, soon(2));
    await notifyOwnTurnEnded(chat.id, ownTurn(soon(1)));
    expect(sent).toEqual([]);
  });

  it('leaves the ping to a message sent while it ran, which joined the turn', async () => {
    const startedAt = new Date(Date.now() - 5000).toISOString();
    const run = startRun();
    reply('Switched to the other branch as you asked.');
    await notifyOwnTurnEnded(chat.id, ownTurn(startedAt));
    expect(sent).toEqual([]);
    await complete(run);
    expect(sent.map((e) => e.title)).toEqual(['✅ Fix auth']);
  });

  it('says nothing for a turn a person stopped', async () => {
    reply('Partway');
    await notifyOwnTurnEnded(chat.id, ownTurn(at(280), 'interrupted'));
    expect(sent).toEqual([]);
  });

  it('says the work stopped when the harness went away mid-turn', async () => {
    vi.useFakeTimers();
    await notifyOwnTurnEnded(chat.id, ownTurn(at(280), 'session_closed'));
    expect(sent).toEqual([]);
    vi.advanceTimersByTime(STOPPED_GRACE_MS);
    expect(sent.map((e) => e.title)).toEqual(['Needs you · Fix auth']);
  });

  it('says nothing for a chat that isn’t an execution’s', async () => {
    const main = q.createChatSession({ harness: 'claude', type: 'execution', userId: 'local' });
    await notifyOwnTurnEnded(main.id, ownTurn(at(280)));
    expect(sent).toEqual([]);
  });
});
