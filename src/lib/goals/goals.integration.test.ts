/**
 * Goals from the message that sets one to the ping that says it's done
 * (docs/goals.md): a real home and runner, and a stand-in harness that works
 * toward a goal as Codex (turn after turn) and Claude Code (one open turn) do.
 */
import { eq } from 'drizzle-orm';
import { uuidv7 } from 'uuidv7';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestHome, type TestHome } from '@/test/fixtures/home';
import { FAKE_MODEL_ID, installFakeHarness, type FakeHarness, type FakeSession, type FakeTurn } from '@/test/fixtures/fake-harness';
import { getDb } from '@/lib/db';
import { queuedMessages } from '@/lib/db/schema';
import type { NotificationEvent } from '@/lib/notifications/types';
import { toChatEventDTO } from '@/lib/api/dto/chat-event';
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
/** Ri goes down in the middle of a turn, comes back, and looks at what it cut off. */
async function restart() {
  // Its agents go with it, so nothing says how their turns ended.
  for (const session of fake.sessions) session.emit = async () => {};
  await closeAllSessions();
  await vi.waitFor(() => expect(executor.isRunning(chatId)).toBe(false), { timeout: 5_000 });
  executor._resetExecutorState();
  const { reconcileAllSessions } = await import('@/lib/executor/reconcile');
  return (await reconcileAllSessions({ markInterrupted: true })).pickedUp;
}
/** Whether the chat shows as unread, so the person knows it needs them. */
function unread() {
  const chat = q.getChatSession(chatId)!;
  return [chat.unreadMarkerAt, chat.lastOutcomeEventAt].some((at) => !!at && at > (chat.lastViewedAt ?? ''));
}
const lastMessage = () => q.listRecentChatEvents(chatId, 50).find((event) => event.source === 'user')!;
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
    // The person stopped it, so there is nothing to tell them.
    expect(sent.filter((event) => event.type === 'execution.finished')).toEqual([]);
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

  /** The turn Codex just ended may have it start another in a moment. */
  async function betweenTurns() {
    fake.goalGapMs = 200;
    let turns = 0;
    fake.onTurn(async () => { turns += 1; });
    await send('/goal Every page loads in under a second');
    await vi.waitFor(() => expect(fake.latest().state).toBe('idle'));
    await vi.waitFor(() => expect(turns).toBe(1));
    await pause(20);
    expect(executor.isRunning(chatId)).toBe(true);
    return () => turns;
  }

  it.each(['in a turn', 'between two turns'])("stops for sure when Codex doesn't confirm the pause %s", async (when) => {
    fake.unconfirmedGoals.add('pause');
    let turns = () => 0;
    if (when === 'between two turns') turns = await betweenTurns();
    else {
      let seen = 0;
      turns = () => seen;
      fake.onTurn(async (turn) => { seen += 1; await new Promise((resolve) => turn.signal.addEventListener('abort', resolve)); });
      await send('/goal Every page loads in under a second');
      await vi.waitFor(() => expect(seen).toBe(1));
    }
    const working = fake.latest();
    await executor.abort(chatId);
    await quiet();
    expect(goal()?.status).toBe('paused');
    // Codex still has the goal on, so only a closed session keeps it from going on.
    expect(fake.goals.get(working.sessionId)?.status).toBe('active');
    expect(working.state).toBe('closed');
    await pause(300);
    expect(turns()).toBe(1);

    // It opens at work on the goal. Not confirmed again, so the message doesn't go in beside it.
    fake.worksOnResume = true;
    const seen: string[] = [];
    fake.onTurn(async (turn) => { seen.push(turn.message); if (!turn.message) await new Promise((resolve) => turn.signal.addEventListener('abort', resolve)); });
    await send('How far did you get?');
    await vi.waitFor(() => expect(q.listRecentChatEvents(chatId, 5).find((event) => event.source === 'error')?.content).toContain("didn't confirm its goal was paused"));
    await quiet();
    expect(seen).toEqual(['']);
    expect(goal()?.status).toBe('paused');

    // Confirmed: what it had started ends first, and then it reads the message.
    fake.unconfirmedGoals.clear();
    await send('How far did you get?');
    await vi.waitFor(() => expect(seen).toEqual(['', '', 'How far did you get?']));
    await quiet();
    await pause(50);
    expect(seen).toHaveLength(3);
    expect(goal()?.status).toBe('paused');
  });

  it("stops for sure when Codex takes neither the pause nor the stop", async () => {
    fake.unconfirmedGoals.add('pause');
    fake.refusesStop = true;
    let turns = 0;
    fake.onTurn(async (turn) => { turns += 1; await new Promise((resolve) => turn.signal.addEventListener('abort', resolve)); });
    await send('/goal Every page loads in under a second');
    await vi.waitFor(() => expect(turns).toBe(1));
    await executor.abort(chatId);
    await quiet();
    expect(goal()?.status).toBe('paused');
    expect(fake.latest().state).toBe('closed');
  });

  it("says so when the turn can't be stopped and the goal is only paused", async () => {
    fake.refusesStop = true;
    const hold = gate();
    fake.onTurn(async () => { await hold.opened; });
    await send('/goal Every page loads in under a second');
    await vi.waitFor(() => expect(fake.sessions[0]?.state).toBe('thinking'));
    await expect(executor.abort(chatId)).rejects.toThrow('could not be stopped');
    expect(goal()?.status).toBe('paused');
    hold.open();
    await quiet();
  });

  it.each(['cleared', 'paused'] as const)("sends nothing to an agent that won't say whether it still has the goal the person %s", async (how) => {
    const seen: string[] = [];
    await pausedAndClosed(async (turn) => { seen.push(turn.message); });
    const [nativeId, saved] = [...fake.goals][0]!;
    fake.goals.set(nativeId, { ...saved, status: 'active' });
    if (how === 'cleared') await send('/goal clear');
    fake.silentAboutGoals = true;
    await send('Now tidy the README');
    await vi.waitFor(() => expect(q.listRecentChatEvents(chatId, 5).find((event) => event.source === 'error')?.content).toContain(`didn't confirm its goal was ${how}`));
    await quiet();
    expect(goal()?.status).toBe(how);
    expect(fake.latest().state).toBe('closed');

    fake.silentAboutGoals = false;
    await send('Now tidy the README');
    await vi.waitFor(() => expect(seen).toEqual(['Now tidy the README']));
    await quiet();
    expect(goal()?.status).toBe(how === 'cleared' ? undefined : how);
  });

  it.each(['in a turn', 'between two turns'])("clears for sure %s, whatever runs in the background", async (when) => {
    fake.unconfirmedGoals.add('clear');
    const runsInBackground = (session: FakeSession) => session.emit({ type: 'background_task', phase: 'started', taskId: 'server', taskType: 'shell', description: 'Dev server', status: 'running' });
    const hold = gate();
    let turns = () => 0;
    if (when === 'between two turns') turns = await betweenTurns();
    else {
      let seen = 0;
      turns = () => seen;
      fake.onTurn(async () => { seen += 1; await hold.opened; });
      await send('/goal Every page loads in under a second');
      await vi.waitFor(() => expect(seen).toBe(1));
    }
    await runsInBackground(fake.latest());
    await vi.waitFor(() => expect(executor.hasBackgroundTasks(chatId)).toBe(true));
    await send('/goal clear');
    if (when === 'in a turn') expect(fake.latest().state).toBe('thinking');
    hold.open();
    await vi.waitFor(() => expect(fake.latest().state).toBe('closed'));
    await quiet();
    await pause(300);
    expect(turns()).toBe(1);
    expect(goal()?.status).toBe('cleared');
  });

  it("clears for sure when Codex doesn't confirm it", async () => {
    fake.unconfirmedGoals.add('clear');
    let turns = 0;
    const hold = gate();
    fake.onTurn(async () => { turns += 1; await hold.opened; });
    await send('/goal Every page loads in under a second');
    await vi.waitFor(() => expect(turns).toBe(1));
    const working = fake.latest();
    await send('/goal clear');
    // Hidden, and still owed: the agent has it.
    expect(goal()?.status).toBe('cleared');
    hold.open();
    await quiet();
    await vi.waitFor(() => expect(working.state).toBe('closed'));
    await pause(50);
    expect(turns).toBe(1);
    // The next message takes it away first.
    fake.unconfirmedGoals.clear();
    await send('Now tidy the README');
    await vi.waitFor(() => expect(goal()).toBeNull());
    await quiet();
    expect(fake.goals.size).toBe(0);
  });

  it.each([true, false])('says nothing about work stopping when the goal is cleared between two turns (confirmed: %s)', async (confirmed) => {
    if (!confirmed) fake.unconfirmedGoals.add('clear');
    const turns = await betweenTurns();
    const pings = await import('@/lib/notifications/turn-pings');
    expect(pings._owedReport(chatId)).toBeDefined();
    await send('/goal clear');
    await quiet();
    await pause(300);
    expect(turns()).toBe(1);
    expect(pings._owedReport(chatId)).toBeUndefined();
    expect(sent.filter((event) => event.type === 'execution.finished')).toEqual([]);
  });

  it("keeps the goal it has when Codex doesn't let go of it for a new one", async () => {
    fake.unconfirmedGoals.add('clear');
    const hold = gate();
    let turns = 0;
    fake.onTurn(async (turn) => { turns += 1; await hold.opened; await turn.goal('met'); });
    await send('/goal Every page loads in under a second');
    await vi.waitFor(() => expect(turns).toBe(1));
    await send('/goal Every page has a title');
    await vi.waitFor(() => expect(q.listRecentChatEvents(chatId, 5).find((event) => event.source === 'error')?.content).toContain("the new one wasn't set"));
    expect(goal()).toMatchObject({ objective: 'Every page loads in under a second', status: 'active' });
    hold.open();
    await vi.waitFor(() => expect(goal()?.status).toBe('met'));
    await quiet();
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

  const queueIt = (content: string) => queue.queueMessage({ chatSessionId: chatId, id: uuidv7(), content, attachments: [], draft: null, appContext: null, apiKeyId: null });

  it.each([1, 2])("doesn't take a queued message for the answer to its question (asked in turn %i)", async (asksIn) => {
    const seen: string[] = [];
    const hold = gate();
    fake.onTurn(async (turn) => {
      seen.push(turn.message);
      if (seen.length === asksIn) { await hold.opened; await turn.goal('blocked', { blockedReason: 'needs_input' }); }
      if (turn.message === 'Use the free one') await turn.goal('met');
    });
    await send('/goal Every page loads in under a second');
    await vi.waitFor(() => expect(seen).toHaveLength(asksIn));
    queueIt('Then write it up');
    hold.open();
    await quiet();
    await pause(100);
    expect(goal()).toMatchObject({ status: 'blocked', blockedReason: 'needs_input' });
    expect(q.listQueuedMessages(chatId)).toHaveLength(1);
    // The answer goes on with the goal, and once it's met the queue moves.
    await send('Use the free one');
    await vi.waitFor(() => expect(seen.at(-1)).toBe('Then write it up'), { timeout: 5_000 });
    expect(seen.slice(asksIn)).toEqual(['Use the free one', 'Then write it up']);
    await quiet();
  });

  it('leaves the question open when a message written before it arrives at its time', async () => {
    const seen: string[] = [];
    const hold = gate();
    fake.onTurn(async (turn) => { seen.push(turn.message); if (seen.length === 1) { await hold.opened; await turn.goal('blocked', { blockedReason: 'needs_input' }); } });
    await send('/goal Every page loads in under a second');
    await vi.waitFor(() => expect(seen).toHaveLength(1));
    const { message } = q.addQueuedMessage({ id: uuidv7(), chatSessionId: chatId, content: 'Check the deploy', attachments: [], draft: null, appContext: null,
      apiKeyId: null, sendAt: new Date(Date.now() + 3_600_000).toISOString(), limitEventId: null, automatic: false });
    await pause(10);
    hold.open();
    await vi.waitFor(() => expect(goal()?.status).toBe('blocked'));
    await quiet();
    q.updateQueuedMessage(chatId, message.id, { sendAt: new Date().toISOString() });
    await queue.drainMessageQueue(chatId);
    await vi.waitFor(() => expect(seen).toEqual(['Every page loads in under a second', 'Check the deploy']));
    await quiet();
    expect(goal()).toMatchObject({ status: 'blocked', blockedReason: 'needs_input' });
  });

  it("keeps the queue waiting for the answer through a turn the person didn't start, and lets what they queue after it go", async () => {
    const seen: string[] = [];
    const hold = gate();
    let working = gate();
    fake.onTurn(async (turn) => {
      seen.push(turn.message);
      if (seen.length === 1) { await hold.opened; await turn.goal('blocked', { blockedReason: 'needs_input' }); }
      if (turn.message.startsWith('Check')) await working.opened;
      if (turn.message === 'Then open an issue') await turn.goal('met');
    });
    await send('/goal Every page loads in under a second');
    await vi.waitFor(() => expect(seen).toHaveLength(1));
    queueIt('Then write it up');
    hold.open();
    await quiet();
    const atItsTime = async (content: string) => {
      const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
      const { message } = q.addQueuedMessage({ id: uuidv7(), chatSessionId: chatId, content, attachments: [], draft: null, appContext: null,
        apiKeyId: null, sendAt: minutesAgo(1), limitEventId: null, automatic: false });
      getDb().update(queuedMessages).set({ createdAt: minutesAgo(10) }).where(eq(queuedMessages.id, message.id)).run();
      await queue.drainMessageQueue(chatId);
      await vi.waitFor(() => expect(seen.at(-1)).toBe(content));
    };
    await atItsTime('Check the deploy');
    working.open();
    await quiet();
    await pause(100);
    expect(seen).toHaveLength(2);
    expect(q.listQueuedMessages(chatId).map((message) => message.content)).toEqual(['Then write it up']);

    // Nothing left from before it asked, a while ago: what they queue now is their word, and its answer.
    q.removeQueuedMessage(chatId, q.listQueuedMessages(chatId)[0]!.id);
    q.setChatGoal(chatId, { ...goal()!, statusAt: new Date(Date.now() - 60_000).toISOString() });
    working = gate();
    await atItsTime('Check the logs');
    queueIt('Then open an issue');
    working.open();
    await vi.waitFor(() => expect(seen.at(-1)).toBe('Then open an issue'));
    await quiet();
  });

  it('counts a turn that starts right after a pause as a turn of its own', async () => {
    const seen: string[] = [];
    fake.onTurn(async (turn) => { seen.push(turn.message); if (seen.length === 1) await new Promise((resolve) => turn.signal.addEventListener('abort', resolve)); });
    await send('/goal Every page loads in under a second');
    await vi.waitFor(() => expect(seen).toHaveLength(1));
    queueIt('Then write it up');
    await executor.abort(chatId);
    await quiet();
    sent.length = 0;
    await send('Tidy the README first');
    await vi.waitFor(() => expect(seen.slice(1)).toEqual(['Tidy the README first', 'Then write it up']), { timeout: 5_000 });
    await quiet();
    await vi.waitFor(() => expect(sent.filter((event) => event.type === 'execution.finished')).toHaveLength(2));
  });

  it('lets the queue move again in later turns, with the goal still paused', async () => {
    const seen: string[] = [];
    fake.onTurn(async (turn) => { seen.push(turn.message); if (seen.length === 1) await new Promise((resolve) => turn.signal.addEventListener('abort', resolve)); });
    await send('/goal Every page loads in under a second');
    await vi.waitFor(() => expect(seen).toHaveLength(1));
    await executor.abort(chatId);
    await quiet();
    // As when the person comes back to it later.
    q.setChatGoal(chatId, { ...goal()!, statusAt: new Date(Date.now() - 60_000).toISOString() });
    queueIt('Then write it up');
    await send('Tidy the README first');
    await vi.waitFor(() => expect(seen.slice(1)).toEqual(['Tidy the README first', 'Then write it up']), { timeout: 5_000 });
    await quiet();
    expect(goal()?.status).toBe('paused');
  });

  it('waits out a usage limit that stops it, then goes on with the goal', async () => {
    const seen: string[] = [];
    const resetsAt = Math.round(Date.now() / 1000) + 3_600;
    fake.goalGapMs = 50;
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

  it("takes Ri's Continue away with a goal a usage limit stopped, and leaves the person's own messages", async () => {
    fake.onTurn(async (turn) => {
      await pause(20);
      // Codex says when only in words.
      q.insertChatEvent({ sessionId: chatId, role: 'system', source: 'rate_limit', toolIsError: true, raw: { providerType: 'codex', errorCode: 'rate_limited' },
        content: "You've hit your usage limit. Try again at Nov 28th, 2099 3:15 PM." });
      await turn.goal('blocked', { blockedReason: 'usage_limit' });
      return { status: 'failed', errorCode: 'rate_limited', errorMessage: "You've hit your usage limit" };
    });
    await send('/goal Every page loads in under a second');
    await quiet();
    await vi.waitFor(() => expect(queue.listQueue(chatId).messages).toMatchObject([{ automatic: true }]));
    const later = new Date(Date.now() + 7_200_000).toISOString();
    queue.queueMessage({ chatSessionId: chatId, id: uuidv7(), content: 'Check the deploy', attachments: [], draft: null, appContext: null, apiKeyId: null, sendAt: later });
    await send('/goal clear');
    expect(goal()).toBeNull();
    expect(queue.listQueue(chatId)).toMatchObject({ messages: [{ content: 'Check the deploy', sendAt: later }], limit: { autoContinue: false } });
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

describe.each(['codex', 'claude'] as const)('after a restart in the middle of a turn, on %s', (harness) => {
  beforeEach(() => start(harness));

  /** Works on the goal until Ri goes down. The turns after that run `then`. */
  async function cutOffAtWork(then: (turn: FakeTurn) => Promise<void>) {
    const seen: string[] = [];
    fake.onTurn(async (turn) => {
      seen.push(turn.message);
      await turn.say('Home is done.');
      if (seen.length > 1) return then(turn);
      await new Promise((resolve) => turn.signal.addEventListener('abort', resolve));
    });
    await send('/goal Every page loads in under a second');
    await vi.waitFor(() => expect(q.listRecentChatEvents(chatId, 5)[0]).toMatchObject({ source: 'agent', content: 'Home is done.' }));
    return seen;
  }

  it('goes on with the goal by itself, and says Ri sent the message', async () => {
    const seen = await cutOffAtWork(async (turn) => { await turn.goal('met'); });
    expect(await restart()).toBe(1);
    await vi.waitFor(() => expect(goal()?.status).toBe('met'), { timeout: 5_000 });
    await quiet();
    expect(seen).toEqual(['Every page loads in under a second', GOAL_RESUME_MESSAGE]);
    expect(toChatEventDTO(lastMessage())).toMatchObject({ content: '/goal resume', sentAfterRestart: true });
  });

  it('leaves it for the person when it brings Ri down again within the hour', async () => {
    const seen = await cutOffAtWork((turn) => new Promise((resolve) => { turn.signal.addEventListener('abort', () => resolve()); }));
    expect(await restart()).toBe(1);
    const seenAt = new Date().toISOString();
    await vi.waitFor(() => expect(seen).toHaveLength(2));
    await pause(20);
    q.updateChatSession(chatId, { lastViewedAt: seenAt });
    expect(await restart()).toBe(0);
    expect(unread()).toBe(true);
    expect(goal()?.status).toBe('active');
  });

  it('goes on with one that has worked since a usage limit, and leaves one still waiting to its Continue', async () => {
    const seen = await cutOffAtWork(async (turn) => { await turn.goal('met'); });
    const limit = { eventId: 'limit', resetAt: null, limit: null, stops: 1 };
    // Only a turn that finishes clears the wait, and this one worked for hours after it.
    q.setChatLimitState(chatId, { ...limit, at: new Date(Date.now() + 60_000).toISOString() });
    expect(await restart()).toBe(0);
    q.setChatLimitState(chatId, { ...limit, at: new Date(Date.now() - 3_600_000).toISOString() });
    expect(await restart()).toBe(1);
    await vi.waitFor(() => expect(goal()?.status).toBe('met'), { timeout: 5_000 });
    expect(seen).toHaveLength(2);
  });

  it("doesn't talk over a turn that started before Ri looked", async () => {
    const seen = await cutOffAtWork(async () => {});
    const { pickUpAfterRestart } = await import('./after-restart');
    expect(await pickUpAfterRestart(chatId, q.listRecentChatEvents(chatId, 1)[0]!)).toBe(false);
    expect(seen).toHaveLength(1);
  });

  it("doesn't start a goal the person paused", async () => {
    await cutOffAtWork(async () => {});
    await executor.abort(chatId);
    await quiet();
    expect(await restart()).toBe(0);
    expect(goal()?.status).toBe('paused');
  });

  it("marks the chat unread when the person's own message may not have arrived", async () => {
    await cutOffAtWork(async () => {});
    q.insertChatEvent({ sessionId: chatId, role: 'user', source: 'user', content: 'Start with the slow ones' });
    expect(await restart()).toBe(0);
    expect(unread()).toBe(true);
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

  const level = () => q.getChatSession(chatId)?.effort;
  /** What each agent process was opened at. */
  const openedAt = () => fake.sessions.map((session) => (session.ctx.config as { effort?: string }).effort);

  it('turns Persistent on and sends the goal as the message, in one turn', async () => {
    const seen: { message: string; level: unknown }[] = [];
    fake.onTurn(async (turn) => { seen.push({ message: turn.message, level: level() }); });
    await send('/goal Every page loads in under a second');
    await vi.waitFor(() => expect(seen).toEqual([{ message: 'Every page loads in under a second', level: 'persistent' }]));
    await quiet();
    expect(goal()).toBeNull();
    expect(notes()).toEqual([expect.stringContaining('Then this chat goes back to Medium.')]);
  });

  it('goes back to the level the chat had once the work ends, and the next message runs at it', async () => {
    await send('Look around first');
    await quiet();
    await send('/goal Every page loads in under a second');
    await quiet();
    expect(q.getChatSession(chatId)).toMatchObject({ effort: 'medium', effortBeforeGoal: null });
    // The agent stays open, with whatever it left running to look at.
    expect(fake.latest().state).not.toBe('closed');
    const running: boolean[] = [];
    fake.onTurn(async () => { running.push(executor.isRunning(chatId)); });
    await send('Now the README');
    await vi.waitFor(() => expect(running).toEqual([true]));
    await quiet();
    expect(openedAt()).toEqual(['medium', 'persistent', 'medium']);
    expect(fake.latest().resumed).toBe(true);
    // And the one after that goes to the same agent.
    await send('Thanks');
    await quiet();
    expect(fake.sessions).toHaveLength(3);
  });

  it('goes back when the person stops it', async () => {
    fake.onTurn(async (turn) => { await new Promise((resolve) => turn.signal.addEventListener('abort', resolve)); });
    await send('/goal Every page loads in under a second');
    await vi.waitFor(() => expect(executor.isRunning(chatId)).toBe(true));
    await vi.waitFor(() => expect(fake.sessions).toHaveLength(1));
    await vi.waitFor(() => expect(fake.latest().messages).toHaveLength(1));
    await executor.abort(chatId);
    await quiet();
    expect(level()).toBe('medium');
  });

  it('stays in Persistent when the turn fails, and goes back once the work is taken up and ends', async () => {
    fake.onTurn(async () => ({ status: 'failed', errorMessage: 'The connection dropped.' }));
    await send('/goal Every page loads in under a second');
    await quiet();
    expect(level()).toBe('persistent');
    fake.onTurn(async () => {});
    await send('Carry on');
    await quiet();
    expect(level()).toBe('medium');
    expect(openedAt().at(-1)).toBe('persistent');
  });

  it('stays in Persistent while it asks the person something, and goes on in it with the answer', async () => {
    const seen: { message: string; level: unknown }[] = [];
    fake.onTurn(async (turn) => {
      seen.push({ message: turn.message, level: level() });
      if (seen.length === 1) q.setChatTurnStatus(chatId, { line: 'Pick a host to measure', needsYou: true, effort: null, unblocks: null, at: new Date().toISOString() });
    });
    await send('/goal Every page loads in under a second');
    await quiet();
    expect(level()).toBe('persistent');
    await send('The staging one');
    await quiet();
    expect(seen).toEqual([{ message: 'Every page loads in under a second', level: 'persistent' }, { message: 'The staging one', level: 'persistent' }]);
    expect(level()).toBe('medium');
  });

  it('goes back when the person stops it before it starts', async () => {
    const { getProvider } = await import('@agentex/agent');
    const provider = getProvider(fake.providerType) as { createSession: (config: unknown) => Promise<unknown> };
    const createSession = provider.createSession.bind(provider);
    const opening = gate();
    vi.spyOn(provider, 'createSession').mockImplementation(async (config) => { await opening.opened; return createSession(config); });
    const sending = send('/goal Every page loads in under a second');
    await vi.waitFor(() => expect(provider.createSession).toHaveBeenCalled());
    expect(level()).toBe('persistent');
    await executor.abort(chatId);
    opening.open();
    await sending;
    await quiet();
    await vi.waitFor(() => expect(level()).toBe('medium'));
    expect(fake.sessions.flatMap((session) => session.messages)).toEqual([]);
  });

  it('goes on in Persistent after a restart, then goes back', async () => {
    const seen: { message: string; level: unknown }[] = [];
    fake.onTurn(async (turn) => {
      seen.push({ message: turn.message, level: level() });
      await turn.say('Home is done.');
      if (seen.length === 1) await new Promise((resolve) => turn.signal.addEventListener('abort', resolve));
    });
    await send('/goal Every page loads in under a second');
    await vi.waitFor(() => expect(q.listRecentChatEvents(chatId, 5)[0]).toMatchObject({ content: 'Home is done.' }));
    expect(await restart()).toBe(1);
    await vi.waitFor(() => expect(seen).toHaveLength(2));
    await quiet();
    expect(seen[1]).toEqual({ message: 'Continue where you left off.', level: 'persistent' });
    expect(level()).toBe('medium');

    // Persistent the person picked is theirs to take up again.
    q.updateChatSession(chatId, { effort: 'persistent' });
    q.insertChatEvent({ sessionId: chatId, role: 'assistant', source: 'agent', content: 'Halfway through.' });
    expect(await restart()).toBe(0);
    expect(unread()).toBe(true);
  });

  it('leaves a level the person picked alone', async () => {
    const { PATCH } = await import('@/lib/server/operations/sessions/[id]');
    const pick = async (effort: 'medium' | 'persistent') => {
      const input = { params: { id: chatId }, body: { effort } };
      expect((await PATCH(input, operationContext(new Request('http://fixture/'), input, '/sessions/[id]'))).ok).toBe(true);
    };
    await pick('persistent');
    await send('/goal Every page loads in under a second');
    await quiet();
    expect(level()).toBe('persistent');
    expect(notes()).toEqual([]);

    // Picked while a goal's Persistent waits after a failure, it's theirs too.
    await pick('medium');
    fake.onTurn(async () => ({ status: 'failed', errorMessage: 'The connection dropped.' }));
    await send('/goal Every page has a title');
    await quiet();
    expect(q.getChatSession(chatId)).toMatchObject({ effort: 'persistent', effortBeforeGoal: 'medium' });
    await pick('medium');
    expect(q.getChatSession(chatId)).toMatchObject({ effort: 'medium', effortBeforeGoal: null });
    await pick('persistent');
    fake.onTurn(async () => {});
    await send('Carry on');
    await quiet();
    expect(level()).toBe('persistent');
  });

  it.each(['open', 'closed'])('takes the last goal away first, set on another model, with the agent %s', async (agent) => {
    const discovery = await import('@/lib/harness/model-discovery');
    const astra = await discovery.getHarnessModelCatalog('codex');
    vi.mocked(discovery.getHarnessModelCatalog).mockResolvedValue([{ id: FAKE_MODEL_ID, label: 'Fake model', supportedEfforts: ['medium'], defaultEffort: 'medium' }] as never);
    const seen: string[] = [];
    fake.onTurn(async (turn) => { seen.push(turn.message); if (seen.length === 1) await new Promise((resolve) => turn.signal.addEventListener('abort', resolve)); });
    await send('/goal Every page loads in under a second');
    await vi.waitFor(() => expect(seen).toHaveLength(1));
    await executor.abort(chatId);
    await quiet();
    expect(goal()?.status).toBe('paused');
    if (agent === 'closed') await closeAllSessions();

    vi.mocked(discovery.getHarnessModelCatalog).mockResolvedValue(astra);
    await send('/goal Every page has a title');
    await vi.waitFor(() => expect(seen).toEqual(['Every page loads in under a second', 'Every page has a title']));
    await quiet();
    expect(goal()).toBeNull();
    expect(fake.goals.size).toBe(0);
    expect(openedAt().at(-1)).toBe('persistent');
  });

  it('sends the goal again when Ri went down just after it said Persistent was on', async () => {
    const seen: string[] = [];
    fake.onTurn(async (turn) => { seen.push(turn.message); });
    await send('/goal Every page loads in under a second');
    await vi.waitFor(() => expect(seen).toHaveLength(1));
    await quiet();
    // The same rows as then, in a chat where nothing came after them.
    const [message, line] = q.listRecentChatEvents(chatId, 50).reverse().filter((event) => event.source === 'user' || event.content === GOAL_NOTE_EVENT);
    const cutOff = q.createExecutionWithChat({ workspaceId: q.getChatSession(chatId)!.workspaceId!, harness: 'codex', label: 'Cut off' }).session.id;
    q.updateChatSession(cutOff, { model: FAKE_MODEL_ID, effort: 'persistent' });
    q.insertChatEvent({ sessionId: cutOff, role: 'user', source: 'user', content: message!.content });
    q.insertChatEvent({ sessionId: cutOff, role: 'system', source: 'system', content: GOAL_NOTE_EVENT, raw: line!.raw });
    const health = await import('@/lib/executor/health');
    expect(await health.healthCheckSession(cutOff, { redispatchOrphans: true, force: true })).toMatchObject({ redispatched: true });
    await vi.waitFor(() => expect(seen).toEqual(['Every page loads in under a second', 'Every page loads in under a second']));
    await vi.waitFor(() => expect(executor.isRunning(cutOff)).toBe(false));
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

  it.each(['clear', 'pause'])("takes Ri's Continue away with /goal %s after a usage limit, which leaves the goal on", async (command) => {
    fake.onTurn(async () => {
      q.insertChatEvent({ sessionId: chatId, role: 'system', source: 'rate_limit', toolIsError: true, content: "You've hit your session limit",
        raw: { providerType: 'claude', raw: { type: 'assistant', error: 'rate_limit', api_error_params: { rate_limit_info: { resetsAt: Math.round(Date.now() / 1000) + 3_600 } } } } });
      return { status: 'failed', errorCode: 'rate_limited', errorMessage: "You've hit your session limit" };
    });
    await send('/goal Every page loads in under a second');
    await quiet();
    await vi.waitFor(() => expect(queue.listQueue(chatId).messages).toMatchObject([{ automatic: true }]));
    expect(goal()?.status).toBe('active');
    await send(`/goal ${command}`);
    expect(goal()?.status).toBe(command === 'pause' ? 'paused' : undefined);
    expect(queue.listQueue(chatId)).toMatchObject({ messages: [], limit: { autoContinue: false } });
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
