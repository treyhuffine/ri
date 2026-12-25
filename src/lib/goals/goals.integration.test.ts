/**
 * Goals from the message that sets one to the ping that says it's done
 * (docs/goals.md): a real home and runner, and a stand-in harness that works
 * toward a goal as Codex (turn after turn) and Claude Code (one open turn) do.
 */
import { uuidv7 } from 'uuidv7';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestHome, type TestHome } from '@/test/fixtures/home';
import { FAKE_MODEL_ID, installFakeHarness, type FakeHarness, type FakeTurn } from '@/test/fixtures/fake-harness';
import type { NotificationEvent } from '@/lib/notifications/types';
import { GOAL_MAX_CHARS, GOAL_NOTE_EVENT, GOAL_RESUME_MESSAGE, goalActiveMs } from './goal';

const sent = vi.hoisted(() => [] as NotificationEvent[]);
vi.mock('@/lib/notifications/notify', async (actual) => ({
  ...(await actual<typeof import('@/lib/notifications/notify')>()),
  notify: vi.fn(async (event: NotificationEvent) => { sent.push(event); }),
  queueNotification: vi.fn((event: NotificationEvent) => { sent.push(event); return null; }),
}));

const q = await import('@/lib/db/queries');
const executor = await import('@/lib/executor/adapter');
const queue = await import('@/lib/sessions/message-queue');
const { operationContext } = await import('@/lib/server/operation');
const { POST } = await import('@/lib/server/operations/sessions/[id]/messages');
const { closeAllSessions } = await import('@/lib/runner/local-runner');

let home: TestHome;
let fake: FakeHarness;
let chatId: string;

async function start(harness: 'codex' | 'claude') {
  vi.stubEnv('RI_MIRROR_DISABLED', '1');
  home = await createTestHome({ prefix: 'ri-goals-' });
  const identity = await import('@/lib/home/identity');
  identity.resetHomeIdentityCache();
  identity.ensureHomeIdentity();
  fake = installFakeHarness(harness);
  const workspace = q.createWorkspace({ name: 'Garden', cwd: home.root, isGit: false, filesToCopy: [] });
  chatId = q.createExecutionWithChat({ workspaceId: workspace.id, harness, label: 'Garden planner' }).session.id;
  q.updateChatSession(chatId, { model: FAKE_MODEL_ID });
}

beforeEach(() => { sent.length = 0; });

afterEach(async () => {
  await closeAllSessions();
  await vi.waitFor(() => expect(executor.isRunning(chatId)).toBe(false), { timeout: 5_000 }).catch(() => {});
  fake.restore();
  executor._resetExecutorState();
  (await import('@/lib/home/identity')).resetHomeIdentityCache();
  await home.cleanup();
  vi.unstubAllEnvs();
});

async function send(content: string) {
  const input = { params: { id: chatId }, body: { content, id: uuidv7() } };
  return POST(input, operationContext(new Request('http://fixture/'), input, '/sessions/[id]/messages'));
}
const goal = () => q.getChatSession(chatId)?.goal ?? null;
const quiet = () => vi.waitFor(() => expect(executor.isRunning(chatId)).toBe(false), { timeout: 5_000, interval: 10 });
const notes = () => q.listRecentChatEvents(chatId, 50).reverse()
  .filter((event) => event.content === GOAL_NOTE_EVENT).map((event) => (event.raw as { text: string }).text);
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
/** Holds a turn open until the test lets it go. */
function gate() {
  let open!: () => void;
  const opened = new Promise<void>((resolve) => { open = resolve; });
  return { open, opened };
}

describe('Codex, one turn after another', () => {
  beforeEach(() => start('codex'));

  it('works through its own turns until the goal is met, then pings once', async () => {
    const running: boolean[] = [];
    let turns = 0;
    fake.onTurn(async (turn) => {
      turns += 1;
      running.push(executor.isRunning(chatId));
      await turn.say(`Step ${turns}`);
      await pause(20);
      if (turns === 3) await turn.goal('met');
    });
    expect((await send('/goal Every page loads in under a second')).ok).toBe(true);
    await vi.waitFor(() => expect(goal()?.status).toBe('met'), { timeout: 5_000 });
    await quiet();
    expect(turns).toBe(3);
    expect(fake.latest().messages).toEqual(['Every page loads in under a second']);
    expect(goal()).toMatchObject({ objective: 'Every page loads in under a second', typed: 'Every page loads in under a second' });
    // Never quiet between two turns: the queue and the pings read that as done.
    expect(running).toEqual([true, true, true]);
    await vi.waitFor(() => expect(sent.filter((event) => event.type === 'execution.finished')).toHaveLength(1));
    expect(sent[0]).toMatchObject({ body: 'Step 3', title: expect.stringContaining('✅') });
  });

  it('pauses when the person presses Stop, keeps the queue waiting, and goes on with /goal resume', async () => {
    const hold = gate();
    const seen: string[] = [];
    fake.onTurn(async (turn) => { seen.push(turn.message); await hold.opened; if (!turn.signal.aborted) await turn.goal('met'); });
    await send('/goal Every page loads in under a second');
    await vi.waitFor(() => expect(seen).toHaveLength(1));
    queue.queueMessage({ chatSessionId: chatId, id: uuidv7(), content: 'Then write it up', attachments: [], draft: null, appContext: null, apiKeyId: null });
    await executor.abort(chatId);
    await quiet();
    expect(goal()?.status).toBe('paused');
    await pause(100);
    expect(seen).toHaveLength(1);
    expect(q.listQueuedMessages(chatId)).toHaveLength(1);
    hold.open();
    await send('/goal resume');
    // The queue goes once the goal is met.
    await vi.waitFor(() => expect(seen).toEqual(['Every page loads in under a second', GOAL_RESUME_MESSAGE, 'Then write it up']), { timeout: 5_000 });
    await quiet();
  });

  it('holds the queue when Stop lands in a turn Codex started itself', async () => {
    let turns = 0;
    const hold = gate();
    fake.onTurn(async () => { turns += 1; if (turns === 2) await hold.opened; });
    await send('/goal Every page loads in under a second');
    await vi.waitFor(() => expect(turns).toBe(2));
    queue.queueMessage({ chatSessionId: chatId, id: uuidv7(), content: 'Then write it up', attachments: [], draft: null, appContext: null, apiKeyId: null });
    await executor.abort(chatId);
    await quiet();
    await pause(100);
    expect(goal()?.status).toBe('paused');
    expect(turns).toBe(2);
    expect(q.listQueuedMessages(chatId)).toHaveLength(1);
    expect(sent.filter((event) => event.type === 'execution.finished')).toEqual([]);
  });

  it('clears the goal at once, and the turn under way is the last', async () => {
    let turns = 0;
    const hold = gate();
    fake.onTurn(async () => { turns += 1; await hold.opened; });
    await send('/goal Every page loads in under a second');
    await vi.waitFor(() => expect(turns).toBe(1));
    await send('/goal clear');
    expect(notes()).toEqual(['Goal cleared.']);
    await vi.waitFor(() => expect(goal()).toBeNull());
    hold.open();
    await quiet();
    expect(turns).toBe(1);
    expect(fake.latest().getGoal()).toBeNull();
  });

  it('replaces a goal with a new one, still working', async () => {
    const seen: string[] = [];
    const hold = gate();
    fake.onTurn(async (turn) => { seen.push(turn.message); if (seen.length === 1) await hold.opened; else await turn.goal('met'); });
    await send('/goal Every page loads in under a second');
    await vi.waitFor(() => expect(seen).toHaveLength(1));
    await send('/goal Every page loads in under half a second');
    await vi.waitFor(() => expect(goal()?.objective).toBe('Every page loads in under half a second'));
    expect(goal()?.status).toBe('active');
    hold.open();
    await vi.waitFor(() => expect(goal()?.status).toBe('met'), { timeout: 5_000 });
    await quiet();
  });

  it('asks for the person when it gets stuck, and goes on with their answer', async () => {
    const seen: string[] = [];
    fake.onTurn(async (turn) => {
      seen.push(turn.message);
      if (seen.length === 1) { await turn.say('Which image service should it use?'); await turn.goal('blocked', { blockedReason: 'needs_input' }); }
      else await turn.goal('met');
    });
    await send('/goal Every page loads in under a second');
    await vi.waitFor(() => expect(goal()?.status).toBe('blocked'));
    await quiet();
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({ title: expect.stringContaining('Needs you'), body: expect.stringContaining('needs you to go on') });
    await send('Use the free one');
    await vi.waitFor(() => expect(goal()?.status).toBe('met'), { timeout: 5_000 });
    expect(seen[1]).toBe('Use the free one');
  });

  it('waits out a usage limit that stops it, then goes on with the goal', async () => {
    const seen: string[] = [];
    const resetsAt = Math.round(Date.now() / 1000) + 3_600;
    fake.onTurn(async (turn) => {
      seen.push(turn.message);
      await pause(20);
      if (seen.length === 2) {
        // In a turn Codex started itself, so no send of ours failed.
        q.insertChatEvent({ sessionId: chatId, role: 'system', source: 'rate_limit', toolIsError: true, content: "You've hit your usage limit",
          raw: { providerType: 'codex', errorCode: 'rate_limited', resetsAt } });
        await turn.goal('blocked', { blockedReason: 'usage_limit' });
      }
      if (seen.length === 3) await turn.goal('met');
    });
    await send('/goal Every page loads in under a second');
    await vi.waitFor(() => expect(goal()?.blockedReason).toBe('usage_limit'), { timeout: 5_000 });
    await quiet();
    await vi.waitFor(() => expect(queue.listQueue(chatId).limit).not.toBeNull());
    await queue.continueAfterLimit(chatId);
    await vi.waitFor(() => expect(goal()?.status).toBe('met'), { timeout: 5_000 });
    expect(seen).toEqual(['Every page loads in under a second', '', 'Continue where you left off.']);
  });

  it('starts nothing for a command Ri does itself', async () => {
    await send('/goal clear');
    await send('/goal');
    expect(notes()).toHaveLength(2);
    expect(notes()[1]).toContain('No goal set.');
    expect(fake.sessions).toHaveLength(0);
    // Done, so opening the chat later sends neither to the agent.
    const health = await import('@/lib/executor/health');
    expect(await health.healthCheckSession(chatId, { redispatchOrphans: true, force: true })).toMatchObject({ redispatched: false });
    expect(fake.sessions).toHaveLength(0);
  });

  it('sets the goal when recovery sends a message that never went', async () => {
    q.insertChatEvent({ sessionId: chatId, role: 'user', source: 'user', content: '/goal Every page loads in under a second' });
    fake.onTurn(async (turn) => { await turn.goal('met'); });
    const health = await import('@/lib/executor/health');
    expect(await health.healthCheckSession(chatId, { redispatchOrphans: true, force: true })).toMatchObject({ redispatched: true });
    await vi.waitFor(() => expect(goal()?.status).toBe('met'), { timeout: 5_000 });
    expect(fake.latest().messages).toEqual(['Every page loads in under a second']);
  });

  /** The goal's first turn runs, Stop pauses it, and Ri closes the harness, as on a restart. */
  async function pausedAndClosed(turn: (turn: FakeTurn) => Promise<void>) {
    let first = true;
    const hold = gate();
    fake.onTurn(async (t) => { if (first) { first = false; await hold.opened; } else await turn(t); });
    await send('/goal Every page loads in under a second');
    await vi.waitFor(() => expect(first).toBe(false));
    await executor.abort(chatId);
    await quiet();
    await closeAllSessions();
    expect(goal()?.status).toBe('paused');
  }

  it('stays paused when the conversation opens again for another message', async () => {
    const seen: string[] = [];
    await pausedAndClosed(async (turn) => { seen.push(turn.message); });
    // The harness saved it as still on, as when the server died before the pause.
    const [nativeId, saved] = [...fake.goals][0]!;
    fake.goals.set(nativeId, { ...saved, status: 'active' });
    await send('How far did you get?');
    await vi.waitFor(() => expect(seen).toEqual(['How far did you get?']));
    await quiet();
    await pause(100);
    expect(seen).toHaveLength(1);
    expect(goal()?.status).toBe('paused');
  });

  it('stays cleared when it was cleared while the harness was closed', async () => {
    await pausedAndClosed(async () => {});
    await send('/goal clear');
    // Hidden on every screen, until the harness hears it too.
    expect(goal()?.status).toBe('cleared');
    await send('Now tidy the README');
    await vi.waitFor(() => expect(goal()).toBeNull());
    expect(fake.goals.size).toBe(0);
    await quiet();
  });

  /** Ri stopped overnight with the goal on, five minutes after it was set. */
  function interruptedOvernight() {
    const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
    q.setChatGoal(chatId, { objective: 'Every page loads fast', typed: null, status: 'active', reason: null, blockedReason: null, startedAt: minutesAgo(600), statusAt: minutesAgo(600), activeMs: 0 });
    q.insertChatEvent({ sessionId: chatId, role: 'assistant', source: 'agent', content: 'Home is done.', createdAt: minutesAgo(595) });
  }

  it("doesn't count the night as work when a stopped goal goes on", async () => {
    interruptedOvernight();
    await send('/goal');
    expect(notes().at(-1)).toContain('The agent stopped before it was met.');
    const hold = gate();
    fake.onTurn(async (turn) => { await hold.opened; await turn.goal('met'); });
    await send('/goal resume');
    await vi.waitFor(() => expect(executor.isRunning(chatId)).toBe(true));
    expect(goalActiveMs(goal()!)).toBeGreaterThanOrEqual(5 * 60_000);
    expect(goalActiveMs(goal()!)).toBeLessThan(6 * 60_000);
    hold.open();
    await vi.waitFor(() => expect(goal()?.status).toBe('met'));
    expect(goal()!.activeMs).toBeLessThan(6 * 60_000);
  });

  it('pauses a goal whose agent is already gone', async () => {
    interruptedOvernight();
    await send('/goal pause');
    expect(goal()).toMatchObject({ status: 'paused' });
    expect(notes()).toEqual(['Goal paused.']);
    expect(fake.sessions).toHaveLength(0);
  });

  it("says so when the harness can't keep a goal, and sends the message as an ordinary one", async () => {
    fake.goalMechanism = 'emulated';
    const seen: string[] = [];
    fake.onTurn(async (turn) => { seen.push(turn.message); });
    await send('/goal Every page loads in under a second');
    await vi.waitFor(() => expect(goal()).toMatchObject({ status: 'blocked', blockedReason: 'refused' }));
    await quiet();
    expect(seen).toEqual(['Every page loads in under a second']);
  });

  it("lets go of a met goal with the person's next message", async () => {
    fake.onTurn(async (turn) => { await turn.goal('met'); });
    await send('/goal Every page loads in under a second');
    await vi.waitFor(() => expect(goal()?.status).toBe('met'));
    await quiet();
    fake.onTurn(async () => {});
    await send('Thanks. Now the README');
    expect(goal()).toBeNull();
    await quiet();
  });

  it('refuses a goal that is too long before it saves the message', async () => {
    const refused = await send(`/goal ${'x'.repeat(GOAL_MAX_CHARS + 1)}`);
    expect(refused).toMatchObject({ ok: false, status: 409, body: { error: expect.stringContaining('4,000 characters') } });
    expect(q.listRecentChatEvents(chatId, 5)).toEqual([]);
  });
});

describe('Codex, on a model with Persistent', () => {
  beforeEach(async () => {
    await start('codex');
    const discovery = await import('@/lib/harness/model-discovery');
    vi.spyOn(discovery, 'getHarnessModelCatalog').mockResolvedValue([
      { id: FAKE_MODEL_ID, label: 'Fake model', supportedEfforts: ['medium', 'persistent'], defaultEffort: 'medium' },
    ] as never);
  });
  afterEach(() => { vi.restoreAllMocks(); });

  it('turns Persistent on and sends the goal as the message, in one turn', async () => {
    const seen: string[] = [];
    fake.onTurn(async (turn) => { seen.push(turn.message); });
    await send('/goal Every page loads in under a second');
    await vi.waitFor(() => expect(seen).toEqual(['Every page loads in under a second']));
    await quiet();
    expect(q.getChatSession(chatId)?.effort).toBe('persistent');
    expect(goal()).toBeNull();
    expect(notes()).toEqual([expect.stringContaining('Working in Persistent.')]);
  });

  it("won't change the level under a turn that's running", async () => {
    const hold = gate();
    let turns = 0;
    fake.onTurn(async () => { turns += 1; await hold.opened; });
    await send('Look around first');
    await vi.waitFor(() => expect(turns).toBe(1));
    expect(await send('/goal Every page loads in under a second')).toMatchObject({ ok: false, status: 409, body: { error: expect.stringContaining('Queue this message') } });
    expect(q.getChatSession(chatId)?.effort).not.toBe('persistent');
    hold.open();
    await quiet();
  });
});

describe('Claude Code, in one turn', () => {
  beforeEach(() => start('claude'));

  it('waits a moment after the turn for the verdict, so one ping says how it went', async () => {
    fake.onTurn(async (turn) => {
      await turn.say('All 14 pages load in under a second.');
      // Read from the transcript, a little after the turn's end.
      setTimeout(() => void turn.goal('met', { reason: 'Every page was timed.' }), 150);
    });
    await send('/goal Every page loads in under a second');
    await vi.waitFor(() => expect(goal()).toMatchObject({ status: 'met', reason: 'Every page was timed.' }), { timeout: 5_000 });
    await quiet();
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({ title: expect.stringContaining('✅'), body: 'All 14 pages load in under a second.' });
  });

  it("asks for the person when the goal can't be met", async () => {
    fake.onTurn(async (turn) => {
      await turn.say('The host allows two requests a second.');
      await turn.goal('blocked', { blockedReason: 'impossible', reason: 'The host is the limit.' });
    });
    await send('/goal Every page loads in under a second');
    await quiet();
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({ title: expect.stringContaining('Needs you'), body: "Goal: can't be met as written. The host is the limit." });
  });
});

describe('a harness with no goals', () => {
  it('gets /goal as the message it is', async () => {
    await start('claude');
    const chat = q.getChatSession(chatId)!;
    q.updateChatSession(chat.id, { harness: 'cursor' });
    const { goalMessage } = await import('./goal-command');
    const message = q.insertChatEvent({ sessionId: chatId, role: 'user', source: 'user', content: '/goal ship it' })!;
    expect(await goalMessage(message, { source: 'human', sessionId: null, apiKeyId: null })).toEqual({ content: '/goal ship it', goal: null });
  });
});
