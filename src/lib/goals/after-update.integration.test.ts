/**
 * Update now ends running chats, and the next server carries them on
 * (docs/always-on-spec.md 6.3): a real home and runner with a stand-in harness.
 */
import { uuidv7 } from 'uuidv7';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createTestHome, type TestHome } from '@/test/fixtures/home';
import { FAKE_MODEL_ID, installFakeHarness, type FakeHarness, type FakeTurn } from '@/test/fixtures/fake-harness';
import { restartRi } from '@/test/fixtures/restart';
import { toChatEventDTO } from '@/lib/api/dto/chat-event';
import { CONTINUE_AFTER_UPDATE_MESSAGE } from '@/lib/sessions/queue-view';
import { runnerState } from '@/lib/runner/live-state';

const q = await import('@/lib/db/queries');
const executor = await import('@/lib/executor/adapter');
const { operationContext } = await import('@/lib/server/operation');
const { POST } = await import('@/lib/server/operations/sessions/[id]/messages');
const { closeAllSessions } = await import('@/lib/runner/local-runner');
const { workingChats } = await import('@/lib/sessions/working-chats');

let home: TestHome;
let fake: FakeHarness;
let chatId: string;
let seen: string[];

beforeEach(async () => {
  vi.stubEnv('RI_MIRROR_DISABLED', '1');
  home = await createTestHome({ prefix: 'ri-after-update-' });
  const identity = await import('@/lib/home/identity');
  identity.resetHomeIdentityCache();
  identity.ensureHomeIdentity();
  fake = installFakeHarness('claude');
  const workspace = q.createWorkspace({ name: 'Garden', cwd: home.root, isGit: false, filesToCopy: [] });
  chatId = q.createExecutionWithChat({ workspaceId: workspace.id, harness: 'claude', label: 'Garden planner' }).session.id;
  q.updateChatSession(chatId, { model: FAKE_MODEL_ID });
  seen = [];
});
afterEach(async () => {
  await closeAllSessions();
  await quiet().catch(() => {});
  fake.restore();
  executor._resetExecutorState();
  (await import('@/lib/home/identity')).resetHomeIdentityCache();
  await home.cleanup();
  vi.unstubAllEnvs();
});

const quiet = () => vi.waitFor(() => expect(executor.isRunning(chatId)).toBe(false), { timeout: 5_000, interval: 10 });
const events = () => q.listRecentChatEvents(chatId, 20);
const untilStopped = (turn: FakeTurn) => new Promise<void>((resolve) => { turn.signal.addEventListener('abort', () => resolve()); });
async function send(content: string) {
  const input = { params: { id: chatId }, body: { content, id: uuidv7() } };
  await POST(input, operationContext(new Request('http://fixture/'), input, '/sessions/[id]/messages'));
}
/** The first turn runs `first` and then until Ri goes down. The turns after it just reply. */
function work(first: (turn: FakeTurn) => Promise<unknown>) {
  fake.onTurn(async (turn) => {
    seen.push(turn.message);
    if (seen.length > 1) { await turn.say('Done.'); return; }
    await first(turn);
    await untilStopped(turn);
  });
}
const restart = (options: { update: boolean }) => restartRi(fake, options);

it('carries on a chat an update ended, and the chat says Ri sent the message', async () => {
  work((turn) => turn.say('The beds are planned.'));
  await send('Plan the garden');
  await vi.waitFor(() => expect(events()[0]).toMatchObject({ source: 'agent' }));
  expect(await restart({ update: true })).toMatchObject({ pickedUp: 1, interrupted: 0 });
  await vi.waitFor(() => expect(events().some((event) => event.content === 'Done.')).toBe(true), { timeout: 5_000 });
  await quiet();
  expect(seen).toEqual(['Plan the garden', CONTINUE_AFTER_UPDATE_MESSAGE]);
  const message = events().find((event) => event.source === 'user')!;
  expect(toChatEventDTO(message)).toMatchObject({ content: CONTINUE_AFTER_UPDATE_MESSAGE, sentAfterRestart: true });
});

it('does it again for a second update within the hour, which a crash gets only once', async () => {
  fake.onTurn(async (turn) => { seen.push(turn.message); await turn.say('Working.'); await untilStopped(turn); });
  await send('Plan the garden');
  await vi.waitFor(() => expect(events()[0]).toMatchObject({ source: 'agent' }));
  for (const turns of [2, 3]) {
    expect((await restart({ update: true })).pickedUp).toBe(1);
    await vi.waitFor(() => { expect(seen).toHaveLength(turns); expect(events()[0]).toMatchObject({ source: 'agent' }); }, { timeout: 5_000 });
  }
});

it('leaves a chat a crash cut off for the person, as before', async () => {
  work((turn) => turn.say('The beds are planned.'));
  await send('Plan the garden');
  await vi.waitFor(() => expect(events()[0]).toMatchObject({ source: 'agent' }));
  expect(await restart({ update: false })).toMatchObject({ pickedUp: 0, redispatched: 0 });
  expect(seen).toEqual(['Plan the garden']);
});

it("sends the person's own message again when the agent hadn't started on it", async () => {
  work((turn) => turn.say('The beds are planned.'));
  await send('Plan the garden');
  await vi.waitFor(() => expect(events()[0]).toMatchObject({ source: 'agent' }));
  // Written moments before the update, while the agent was at work.
  q.insertChatEvent({ sessionId: chatId, role: 'user', source: 'user', content: 'Start with the roses' });
  expect(await restart({ update: true })).toMatchObject({ redispatched: 1, pickedUp: 0, interrupted: 0 });
  await vi.waitFor(() => expect(seen).toEqual(['Plan the garden', 'Start with the roses']), { timeout: 5_000 });
  await quiet();
});

it('counts a chat waiting on a subagent as working, and one that left a command running as done', async () => {
  fake.onTurn(async (turn) => { seen.push(turn.message); await turn.say('Asked a subagent.'); });
  await send('Plan the garden');
  await quiet();
  const task = (taskType: string) => {
    runnerState.backgroundTasks.set(chatId, new Set(['task-1']));
    runnerState.backgroundTaskFacts.set(chatId, new Map([['task-1', { taskType }]]) as never);
  };
  task('local_bash');
  expect(workingChats()).toEqual([]);
  task('local_agent');
  expect(workingChats()).toEqual([chatId]);
  // Its turn had ended, so nothing in the chat looks cut off.
  expect((await restart({ update: true })).pickedUp).toBe(1);
  await vi.waitFor(() => expect(seen).toEqual(['Plan the garden', CONTINUE_AFTER_UPDATE_MESSAGE]), { timeout: 5_000 });
  await quiet();
});

it('leaves one that already said it needs the person', async () => {
  fake.onTurn(async (turn) => { seen.push(turn.message); await turn.say('Which bed first?'); });
  await send('Plan the garden');
  await quiet();
  runnerState.backgroundTasks.set(chatId, new Set(['task-1']));
  runnerState.backgroundTaskFacts.set(chatId, new Map([['task-1', { taskType: 'local_agent' }]]) as never);
  q.updateChatSession(chatId, { turnStatus: { line: 'Pick a bed', needsYou: true } as never });
  expect(workingChats()).toEqual([]);
});

const runs = () => q.listRuns().map(({ status, errorCode, statusReason }) => ({ status, errorCode, statusReason }));
it('finishes the run the update ended, rather than failing it and starting another', async () => {
  work((turn) => turn.say('The beds are planned.'));
  await send('Plan the garden');
  await vi.waitFor(() => expect(events()[0]).toMatchObject({ source: 'agent' }));
  await restart({ update: true });
  await vi.waitFor(() => expect(events().some((event) => event.content === 'Done.')).toBe(true), { timeout: 5_000 });
  await quiet();
  expect(runs()).toEqual([{ status: 'completed', errorCode: null, statusReason: null }]);
});

it('fails the run of a chat the update ended that cannot carry on, as a crash does', async () => {
  work((turn) => turn.say('The beds are planned.'));
  await send('Plan the garden');
  await vi.waitFor(() => expect(events()[0]).toMatchObject({ source: 'agent' }));
  // A usage limit keeps its own Continue.
  q.updateChatSession(chatId, { limitState: { at: new Date(Date.now() + 1000).toISOString() } as never });
  expect(await restart({ update: true })).toMatchObject({ pickedUp: 0 });
  expect(runs()).toEqual([{ status: 'failed', errorCode: 'process_restart', statusReason: null }]);
});

it("finishes that run with the person's own message, when that is what goes again", async () => {
  work((turn) => turn.say('The beds are planned.'));
  await send('Plan the garden');
  await vi.waitFor(() => expect(events()[0]).toMatchObject({ source: 'agent' }));
  q.insertChatEvent({ sessionId: chatId, role: 'user', source: 'user', content: 'Start with the roses' });
  expect(await restart({ update: true })).toMatchObject({ redispatched: 1 });
  await vi.waitFor(() => expect(events().some((event) => event.content === 'Done.')).toBe(true), { timeout: 5_000 });
  await quiet();
  expect(runs()).toEqual([{ status: 'completed', errorCode: null, statusReason: null }]);
});
