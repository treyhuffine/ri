/**
 * The whole path of a pull request watch: the action an agent calls, the
 * database, the delivery, the runner and the turn it starts. Only GitHub and
 * the model are stand-ins.
 */
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestHome, type TestHome } from '@/test/fixtures/home';
import { installFakeHarness, type FakeHarness, type FakeTurnScript } from '@/test/fixtures/fake-harness';
import * as q from '@/lib/db/queries';
import type { Pull, PullGate } from '../review/types';
import { MAX_ASKS, MAX_WAKES, SETTLE_MS } from './decide';

const github = vi.hoisted(() => ({
  pulls: new Map<string, unknown>(), reads: [] as string[], fail: null as Error | null, during: null as (() => void | Promise<void>) | null,
}));
vi.mock('../review/github', async original => ({
  ...await original<object>(),
  account: async () => 'sam',
  fetchPull: async (_viewer: string, ref: { repo: string; number: number }) => {
    const key = `${ref.repo.toLowerCase()}#${ref.number}`;
    github.reads.push(key);
    if (github.fail) throw github.fail;
    const { gate, ...pull } = structuredClone(github.pulls.get(key)) as Pull;
    await github.during?.();
    return { summary: pull, details: { ...pull, gate }, etag: null };
  },
}));

const REF = { repo: 'acme/site', number: 7 };
const URL = 'https://github.com/acme/site/pull/7';
const check = (name: string, state: PullGate['checks'][number]['state'], id = `${name}-1`) => ({ id, name, state, required: false, url: null });
function pull(gate: Partial<PullGate> = {}, extra: Partial<Pull> = {}): Pull {
  return {
    url: URL, ...REF, title: 'Add search', author: 'sam', updatedAt: '', state: 'OPEN', draft: false, head: 'search', base: 'main',
    headSha: 'a'.repeat(40), baseSha: 'b'.repeat(40), additions: 1, deletions: 1, decision: null, checks: null, nodeId: 'n', body: '', createdAt: '',
    labels: [], reviewers: [], runs: [], mergeable: 'MERGEABLE', mergeMethods: ['squash'], canUpdate: true, changedFiles: 1,
    gate: { checks: [check('test', 'passed')], holds: [], running: false, unlisted: false, mergeState: 'CLEAN', autoMerge: false, ...gate }, ...extra,
  };
}
const RUNNING = pull({ checks: [check('test', 'pending')] });
const FAILED = pull({ checks: [check('test', 'failed')], mergeState: 'UNSTABLE' });
const set = (p: Pull, number = 7) => github.pulls.set(`acme/site#${number}`, { ...p, number });

const MINUTE = 60_000;

let home: TestHome;
let harness: FakeHarness;
let chat: string;
let turns: string[];
let now: number;

beforeEach(async () => {
  home = await createTestHome({ prefix: 'ri-pull-watch-' });
  harness = installFakeHarness('claude');
  (await import('@/lib/home/identity')).ensureHomeIdentity();
  Object.assign(github, { reads: [], fail: null, during: null });
  github.pulls.clear();
  vi.useFakeTimers({ toFake: ['Date'], now: now = Date.now() });
  turns = [];
  agent(async turn => { await turn.say('Done.'); });
  chat = newChat();
  say('Watch it and merge it once it’s green.');
  set(RUNNING);
  // Records what would be sent. Its provider doesn't exist, so nothing leaves.
  q.createNotificationChannel({ userId: 'local', kind: 'integration', providerId: 'unknown', config: {}, events: ['execution.finished', 'execution.needs_input'], enabled: true });
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(async () => {
  for (const finish of holds.splice(0)) finish();
  await (await import('@/lib/coordination/service')).stopAgentCoordination();
  const executor = await import('@/lib/executor/adapter');
  await vi.waitFor(() => expect(executor.listRunningSessions()).toHaveLength(0));
  executor._resetExecutorState();
  vi.useRealTimers();
  vi.restoreAllMocks();
  harness.restore();
  await home.cleanup();
});

function agent(script: FakeTurnScript) {
  harness.onTurn(async turn => { turns.push(turn.message); return script(turn); });
}
/** A turn that goes on until the test says so, or the test is over. */
const holds: (() => void)[] = [];
function hold() {
  let finish!: () => void;
  const held = new Promise<void>(resolve => { finish = resolve; });
  holds.push(finish);
  return { held, finish };
}
function newChat() {
  const folder = path.join(home.root, `project-${Math.random().toString(36).slice(2)}`);
  fs.mkdirSync(folder);
  const workspace = q.createWorkspace({ name: 'Site', cwd: folder, isGit: false, browserEnabled: false });
  return q.createExecutionWithChat({ workspaceId: workspace.id, harness: 'claude', label: 'Search' }).session.id;
}
/** The person writes in a chat, without starting a turn. */
const say = (content: string, sessionId = chat, extra: Partial<Parameters<typeof q.insertChatEvent>[0]> = {}) =>
  q.insertChatEvent({ sessionId, role: 'user', source: 'user', content, ...extra })!;
async function act(name: string, input: object, sessionId = chat) {
  const { runAction } = await import('@/lib/actions/dispatch');
  return runAction(name, input, { remote: true, actor: { source: 'ai', sessionId } });
}
async function watch(until: 'ready' | 'merged' = 'merged', fix = false, sessionId = chat) {
  const answer = await act('watch_pull_request', { url: URL, until, fix }, sessionId);
  expect(answer).toMatchObject({ ok: true });
  return (answer as { result: { watching: boolean; standing?: string; asked: string } }).result;
}
/** Time passes, Ri looks at what's due, and any turn that starts runs to its end. */
async function pass(ms = 0) {
  vi.setSystemTime(now += ms);
  const { sweepPullWatches } = await import('./service');
  const { drainAgentCoordination } = await import('@/lib/coordination/service');
  await sweepPullWatches();
  await drainAgentCoordination();
  await idle();
}
async function idle() {
  const { listRunningSessions } = await import('@/lib/executor/adapter');
  await vi.waitFor(() => {
    expect(listRunningSessions()).toHaveLength(0);
    expect(chatRuns().filter(run => ['queued', 'running'].includes(run.status))).toHaveLength(0);
  }, { timeout: 10_000, interval: 5 });
}
const chatRuns = () => q.listRuns({ executionId: q.getChatSession(chat)!.executionId! });
/** Ri decides to message the agent, and goes no further. */
async function decideOnly() {
  const held = vi.spyOn(await import('@/lib/coordination/service'), 'drainAgentCoordination').mockResolvedValue();
  const { sweepPullWatches } = await import('./service');
  vi.setSystemTime(now += MINUTE);
  await sweepPullWatches();
  const id = current().state.wake?.deliveryId ?? null;
  if (id) await vi.waitFor(() => expect(held).toHaveBeenCalled());
  held.mockRestore();
  return id;
}
const current = (sessionId = chat) => q.chatPullWatches(sessionId, { ended: true })[0];
/** The watch's messages to the agent that the transcript shows. */
const messages = () => q.listChatEvents(chat).filter(event => { const watch = (event.raw as { agentCoordination?: { pullWatch?: { note?: boolean } } } | null)?.agentCoordination?.pullWatch; return watch && !watch.note; });
const notes = (sessionId = chat) => q.listChatEvents(sessionId).filter(event => (event.raw as { agentCoordination?: { pullWatch?: { note?: boolean } } } | null)?.agentCoordination?.pullWatch?.note).map(event => event.content);
async function pings() {
  const { getDb } = await import('@/lib/db');
  const { notificationDeliveries } = await import('@/lib/db/schema');
  return getDb().select().from(notificationDeliveries).all().filter(row => row.dedupeKey.startsWith('pull-watch:') || row.eventType === 'execution.finished').map(row => row.eventType);
}
describe('merge it once it’s green', () => {
  beforeEach(async () => { await watch('merged'); });

  it('notices a turn that ended without merging, asks once more, then tells the person', async () => {
    await pass(MINUTE);
    expect(turns).toHaveLength(0);
    set(pull());
    await pass(MINUTE);
    expect(turns).toHaveLength(1);
    expect(turns[0]).toContain('It isn’t merged yet.');
    // The turn ended and the pull request is still open. Nothing else would ever notice.
    await pass();
    expect(turns).toHaveLength(1);
    await pass(SETTLE_MS);
    expect(turns).toHaveLength(MAX_ASKS);
    expect(turns[1]).toContain('You were told this before and your turn ended without it.');
    expect(notes()).toEqual([]);
    await pass(); await pass(SETTLE_MS);
    expect(notes()).toEqual([expect.stringContaining('The agent was asked twice')]);
    expect(q.getChatSession(chat)?.turnStatus).toMatchObject({ needsYou: true, line: expect.stringContaining('acme/site#7') });
    for (let i = 0; i < 5; i++) await pass(20 * MINUTE);
    expect(turns).toHaveLength(MAX_ASKS);
    expect(notes()).toHaveLength(1);
    // Still watching: when somebody merges it, the person hears that too.
    set(pull({}, { state: 'MERGED' }));
    await pass(20 * MINUTE);
    expect(current().outcome).toBe('merged');
    expect(notes()).toEqual([expect.any(String), 'acme/site#7: It’s merged.']);
  });
  it('ends when GitHub says it merged, not when the agent says so', async () => {
    agent(async turn => { await turn.say('Merged!'); });
    set(pull());
    await pass(MINUTE);
    expect(current().outcome).toBeNull();
    agent(async turn => { set(pull({}, { state: 'MERGED' })); await turn.say('Merged!'); });
    await pass(); await pass(SETTLE_MS);
    await pass();
    expect(current().outcome).toBe('merged');
    expect(turns).toHaveLength(2);
  });
  it('carries on after a restart, wherever it stopped', async () => {
    const restart = async () => { (await import('@/lib/executor/adapter'))._resetExecutorState(); };
    set(pull());
    const { drainAgentCoordination } = await import('@/lib/coordination/service');
    // Down between deciding to message the agent and sending it, for an hour. Meanwhile someone pushed.
    const unsent = await decideOnly();
    expect(q.getAgentDelivery(unsent!)?.status).toBe('queued');
    await restart();
    vi.setSystemTime(now += 60 * MINUTE);
    set(pull({ checks: [check('test', 'pending', 'test-2')] }, { headSha: 'c'.repeat(40) }));
    await drainAgentCoordination();
    expect(q.getAgentDelivery(unsent!)?.status).toBe('cancelled');
    await pass(); await pass(MINUTE);
    expect(turns).toHaveLength(0);
    set(pull({}, { headSha: 'c'.repeat(40) }));
    await pass(MINUTE);
    expect(turns).toEqual([expect.stringContaining('commit cccccccccccc')]);
    await restart();
    await pass(); await pass(SETTLE_MS);
    expect(turns).toHaveLength(2);
  });
  it('lets the watch say how it went instead of the turn it started', async () => {
    const { runTerminalNotification } = await import('@/lib/notifications/emit');
    agent(async turn => { set(pull({}, { state: 'MERGED' })); await act('set_chat_status', { line: 'Merged it', needs_you: false }); await turn.say('Merged.'); });
    set(pull());
    await pass(MINUTE);
    const [run] = chatRuns();
    expect(run.status).toBe('completed');
    expect(runTerminalNotification(run.id)).toBeNull();
    expect(await pings()).toEqual([]);
    await pass(MINUTE);
    expect([notes(), await pings()]).toEqual([['acme/site#7: It’s merged.'], ['execution.finished']]);
    // An ordinary turn still pings.
    void (await import('@/lib/executor/adapter')).dispatch(chat, 'Anything else?', {}).catch(() => {});
    await vi.waitFor(() => expect(chatRuns()).toHaveLength(2));
    await idle();
    expect(runTerminalNotification(chatRuns().find(other => other.id !== run.id)!.id)).not.toBeNull();
  });
  it('still pings when the agent merges and then ends the watch itself', async () => {
    const { runTerminalNotification } = await import('@/lib/notifications/emit');
    agent(async turn => {
      set(pull({}, { state: 'MERGED' }));
      await act('stop_watching_pull_request', {});
      await act('set_chat_status', { line: 'Merged it', needs_you: false });
      await turn.say('Merged.');
    });
    set(pull());
    await pass(MINUTE);
    await pass(MINUTE);
    // The watch is gone, so it says nothing. The turn has to.
    expect([current().outcome, notes()]).toEqual(['stopped', []]);
    expect(runTerminalNotification(chatRuns()[0].id)).not.toBeNull();
  });
  it('leaves it with the person once the agent asks them for something', async () => {
    agent(async turn => { await act('set_chat_status', { line: 'Approve the deploy', needs_you: true }); await turn.say('I need you to approve the deploy.'); });
    set(pull());
    await pass(MINUTE);
    for (let i = 0; i < 4; i++) await pass(SETTLE_MS);
    expect(turns).toHaveLength(1);
    expect(notes()).toEqual([]);
  });
  it('does not take an older request for this turn’s', async () => {
    q.setChatTurnStatus(chat, { line: 'Pick a color', needsYou: true, effort: null, unblocks: null, at: new Date(now).toISOString() });
    set(pull());
    await pass(MINUTE);
    await pass(); await pass(SETTLE_MS);
    expect(turns).toHaveLength(2);
  });
  it('leaves it alone when the person stops the turn', async () => {
    let started!: () => void;
    const running = new Promise<void>(resolve => { started = resolve; });
    agent(async turn => { started(); await new Promise<void>(resolve => turn.signal.addEventListener('abort', () => resolve())); });
    set(pull());
    vi.setSystemTime(now += MINUTE);
    const { sweepPullWatches } = await import('./service');
    await sweepPullWatches();
    void (await import('@/lib/coordination/service')).drainAgentCoordination();
    await running;
    await (await import('@/lib/executor/adapter')).abort(chat, { source: 'human' } as never);
    await idle();
    for (let i = 0; i < 4; i++) await pass(SETTLE_MS);
    expect(turns).toHaveLength(1);
    expect(notes()).toEqual([expect.stringContaining('You stopped the agent')]);
    expect(current().outcome).toBeNull();
  });
  it('tells the person it’s green when they stopped a turn about something else', async () => {
    const executor = await import('@/lib/executor/adapter');
    let started!: () => void;
    const running = new Promise<void>(resolve => { started = resolve; });
    agent(async turn => { started(); await new Promise<void>(resolve => turn.signal.addEventListener('abort', () => resolve())); });
    void executor.dispatch(chat, 'Tidy the readme meanwhile', {}).catch(() => {});
    await running;
    set(pull());
    vi.setSystemTime(now += MINUTE);
    await (await import('./service')).sweepPullWatches();
    expect(current().state).toMatchObject({ owed: true, reading: { stage: 'ready' } });
    await executor.abort(chat, { source: 'human' } as never);
    await idle();
    const before = await pings();
    await pass(SETTLE_MS);
    // Neither merged behind their back nor left green with nobody the wiser.
    expect(turns).toHaveLength(1);
    expect(notes()).toEqual([expect.stringMatching(/ready to merge\. You stopped the agent/)]);
    expect(q.getChatSession(chat)?.turnStatus).toMatchObject({ needsYou: true });
    // They're right there, so it doesn't ping their phone.
    expect(await pings()).toEqual(before);
    for (let i = 0; i < 4; i++) await pass(20 * MINUTE);
    expect([turns.length, notes().length]).toEqual([1, 1]);
  });
  it('starts over when the person says to carry on, after Ri left it with them', async () => {
    set(pull());
    await pass(MINUTE);
    await pass(); await pass(SETTLE_MS);
    await pass(); await pass(SETTLE_MS);
    expect(notes()).toEqual([expect.stringContaining('The agent was asked twice')]);
    say('I fixed the permissions. Try again.');
    expect(await watch('merged')).toMatchObject({ watching: true, standing: expect.stringContaining('ready to merge'), asked: 'I fixed the permissions. Try again.' });
    // Safe to repeat: the second call finds the one that just started.
    const { id } = current();
    await watch('merged');
    expect(current().id).toBe(id);
    await pass(); await pass(SETTLE_MS);
    expect(turns).toHaveLength(MAX_ASKS + 1);
    expect(turns.at(-1)).toContain('> I fixed the permissions. Try again.');
  });
});

describe('messages to the agent', () => {
  it('quote the person and what is owed, and allow nothing by themselves', async () => {
    say('Please keep an eye on this one.\nMerge it when it’s green, but not before Friday.');
    await watch('merged');
    set(pull());
    await pass(MINUTE);
    expect(turns[0]).toContain('> Please keep an eye on this one.\n> Merge it when it’s green, but not before Friday.');
    expect(turns[0]).toContain('This message allows nothing by itself.');
    expect(turns[0]).toContain(`${URL} at commit aaaaaaaaaaaa: Checks passed and it’s ready to merge.`);
  });
  it('wait while the chat is busy, then say only what is true by then', async () => {
    await watch('ready', true);
    const { held, finish } = hold();
    agent(async turn => { if (turns.length === 1) await held; await turn.say('Done.'); });
    void (await import('@/lib/executor/adapter')).dispatch(chat, 'Something else entirely', {}).catch(() => {});
    await vi.waitFor(() => expect(turns).toHaveLength(1));
    set(FAILED);
    vi.setSystemTime(now += MINUTE);
    const { sweepPullWatches } = await import('./service');
    await sweepPullWatches();
    expect(current().state).toMatchObject({ owed: true, wake: null });
    expect(q.pendingAgentDeliveries(chat)).toEqual([]);
    set(pull({ checks: [check('test', 'failed', 'test-9'), check('lint', 'failed')] }, { headSha: 'd'.repeat(40) }));
    finish();
    await idle();
    await pass(); await pass(SETTLE_MS);
    expect(turns).toHaveLength(2);
    expect(turns[1]).toContain('commit dddddddddddd: Checks failed: “test”, “lint”.');
  });
  it('are taken back when a push or a cancel lands before they are sent', async () => {
    await watch('ready', true);
    set(FAILED);
    const first = await decideOnly();
    set(pull({ checks: [check('test', 'pending', 'test-2')] }, { headSha: 'c'.repeat(40) }));
    expect(await decideOnly()).toBeNull();
    expect(q.getAgentDelivery(first!)?.status).toBe('cancelled');
    set(FAILED);
    const second = await decideOnly();
    expect(q.getAgentDelivery(second!)?.status).toBe('queued');
    await act('stop_watching_pull_request', { url: URL });
    expect(q.getAgentDelivery(second!)?.status).toBe('cancelled');
    await pass();
    expect(turns).toEqual([]);
    expect(messages()).toEqual([]);
  });
  it('taken back at the very last moment leave no failed run and no ping', async () => {
    await watch('merged');
    set(pull());
    // Stopped after the delivery started and before the harness has it.
    const placement = await import('@/lib/executor/placement');
    const real = placement.runnerFor;
    vi.spyOn(placement, 'runnerFor').mockImplementation(id => {
      const runner = real(id);
      return new Proxy(runner, { get: (target, key) => key === 'send'
        ? async (request: Parameters<typeof runner.send>[0]) => { await act('stop_watching_pull_request', {}); return runner.send(request); } : Reflect.get(target, key) });
    });
    await pass(MINUTE);
    expect(turns).toEqual([]);
    expect(chatRuns().map(run => run.status)).toEqual(['cancelled']);
    expect(await pings()).toEqual([]);
  });
});

describe('a message the chat can’t take after all', () => {
  it('is taken back when the chat starts something else first, unseen and uncounted', async () => {
    await watch('merged');
    set(pull());
    const id = await decideOnly();
    const { held, finish } = hold();
    agent(async turn => { if (turns.length === 1) await held; await turn.say('Done.'); });
    void (await import('@/lib/executor/adapter')).dispatch(chat, 'Something else entirely', {}).catch(() => {});
    await vi.waitFor(() => expect(turns).toHaveLength(1));
    await (await import('@/lib/coordination/service')).drainAgentCoordination();
    expect(q.getAgentDelivery(id!)?.status).toBe('cancelled');
    expect(current().state).toMatchObject({ owed: true, wake: null, wakes: 0 });
    expect(messages()).toEqual([]);
    finish();
    await idle();
    await pass(); await pass(SETTLE_MS);
    expect(turns).toHaveLength(2);
    expect(turns[1]).not.toContain('You were told this before');
  });
  /** Its harness says no at the last step, after the message is in the chat. */
  async function refuseTurns() {
    const { ExecutorError } = await import('@/lib/runner/errors');
    const placement = await import('@/lib/executor/placement');
    const real = placement.runnerFor;
    vi.spyOn(placement, 'runnerFor').mockImplementation(id => new Proxy(real(id), { get: (target, key) =>
      key === 'send' ? async () => { throw new ExecutorError('already_running', 'Busy.'); } : Reflect.get(target, key) }));
  }
  it('counts once it was in the chat, so this can’t go on forever', async () => {
    await refuseTurns();
    await watch('merged');
    set(pull());
    const id = await decideOnly();
    const { drainAgentCoordination } = await import('@/lib/coordination/service');
    await drainAgentCoordination();
    expect(q.getAgentDelivery(id!)?.status).toBe('delivered');
    q.updatePullWatch(current().id, { checkedAt: new Date(Date.now() - 2 * MINUTE).toISOString() });
    q.updateAgentDelivery(id!, { nextAttemptAt: new Date(Date.now() - 1000).toISOString() });
    await drainAgentCoordination();
    expect(q.getAgentDelivery(id!)?.status).toBe('cancelled');
    expect(current().state).toMatchObject({ owed: true, wake: null, wakes: 1 });
  });
  it('leaves no run waiting when it was held up and then stopped', async () => {
    await refuseTurns();
    await watch('merged');
    set(pull());
    await decideOnly();
    await (await import('@/lib/coordination/service')).drainAgentCoordination();
    expect(chatRuns().map(run => run.status)).toEqual(['queued']);
    await act('stop_watching_pull_request', {});
    expect(chatRuns().map(run => run.status)).toEqual(['cancelled']);
  });
});

it('pings each time a check hangs, not only the first', async () => {
  await watch('ready');
  const { SLOW_MS } = await import('./decide');
  for (let run = 1; run <= 2; run++) {
    set(pull({ checks: [check('e2e', 'pending', `e2e-${run}`)] }));
    await pass(10 * MINUTE); await pass(SLOW_MS);
  }
  expect(notes()).toEqual(Array(2).fill('acme/site#7: Checks are still running after more than two hours: “e2e”. Something may be stuck. Ri keeps watching.'));
  expect(await pings()).toEqual(['execution.needs_input', 'execution.needs_input']);
});

describe('tell me when it’s ready', () => {
  it('tells the person without starting the agent', async () => {
    await watch('ready');
    set(pull());
    await pass(MINUTE);
    expect(turns).toEqual([]);
    expect(notes()).toEqual(['acme/site#7: Checks passed and it’s ready to merge.']);
    expect(await pings()).toEqual(['execution.needs_input']);
    expect(current().outcome).toBe('ready');
    expect(q.getChatSession(chat)?.unreadMarkerAt).toBeTruthy();
    // It's told, not waiting on anything.
    expect(q.pendingAgentDeliveryCount(chat)).toBe(0);
    await pass(MINUTE);
    expect(notes()).toHaveLength(1);
  });
  it('gives the agent that news beside the person’s next message', async () => {
    await watch('ready');
    set(pull({ holds: ['CI'] }));
    await pass(MINUTE);
    set(pull());
    await pass(MINUTE);
    const { drainAgentCoordination } = await import('@/lib/coordination/service');
    await drainAgentCoordination();
    expect(turns).toEqual([]);
    expect(q.humanCoordinationContext(chat, null).map(input => input.payload.content)).toEqual(['acme/site#7: Checks passed and it’s ready to merge.']);
  });
  it('tells every chat watching from one read', async () => {
    const other = newChat();
    say('Tell me when it’s ready.', other);
    await watch('ready'); await watch('ready', false, other);
    set(pull());
    github.reads = [];
    await pass(MINUTE);
    expect(github.reads).toEqual(['acme/site#7']);
    expect([current().outcome, current(other).outcome]).toEqual(['ready', 'ready']);
  });
  it('notes that it was merged without a ping, since somebody just did that', async () => {
    await watch('ready');
    set(pull({}, { state: 'MERGED' }));
    await pass(MINUTE);
    expect([notes(), await pings()]).toEqual([['acme/site#7: It’s merged.'], []]);
  });
  it('says there is nothing to watch when it already is', async () => {
    set(pull());
    expect(await watch('ready')).toMatchObject({ watching: false, standing: 'Checks passed and it’s ready to merge.' });
    expect(current()).toBeUndefined();
  });
  it('reports a workflow waiting for approval as waiting on a person', async () => {
    await watch('ready', true);
    set(pull({ holds: ['CI'], mergeState: 'UNSTABLE' }));
    await pass(MINUTE);
    expect(turns).toEqual([]);
    expect(notes()).toEqual(['acme/site#7: GitHub is waiting for someone to approve its workflows: “CI”.']);
    expect(current().outcome).toBeNull();
  });
});

describe('GitHub out of reach', () => {
  it('says nothing about a passing failure and never takes it for a result', async () => {
    await watch('ready');
    set(pull());
    github.fail = new Error('connection reset');
    for (let i = 0; i < 3; i++) await pass(5 * MINUTE);
    expect([notes(), current().outcome, current().state.missed?.count]).toEqual([[], null, 3]);
    github.fail = null;
    await pass(15 * MINUTE);
    expect(current().outcome).toBe('ready');
  });
  it('tells the person once about a sign-in, and that it lost the pull request', async () => {
    const { GithubError } = await import('../review/github');
    await watch('ready');
    github.fail = new GithubError('signed_out', 'Run gh auth login');
    for (let i = 0; i < 4; i++) await pass(20 * MINUTE);
    expect(notes()).toEqual([expect.stringContaining('Run gh auth login there')]);
    github.fail = new GithubError('missing', 'Not found');
    for (let i = 0; i < 4; i++) await pass(20 * MINUTE);
    expect(notes()).toEqual([expect.any(String), expect.stringContaining('Ri stopped watching it.')]);
    expect(current().outcome).toBe('lost');
  });
  it('pings about the sign-in too, after it said it couldn’t check', async () => {
    const { GithubError } = await import('../review/github');
    await watch('ready');
    github.fail = new Error('connection reset');
    for (let i = 0; i < 6; i++) await pass(15 * MINUTE);
    github.fail = new GithubError('signed_out', 'Run gh auth login');
    for (let i = 0; i < 3; i++) await pass(20 * MINUTE);
    expect(notes()).toEqual([expect.stringContaining('for an hour'), expect.stringContaining('Run gh auth login there')]);
    expect(await pings()).toEqual(['execution.needs_input', 'execution.needs_input']);
  });
});

describe('sharing the chat with the agent and the person', () => {
  /** The person writes, and the agent's turn runs to its end. */
  async function ask(text: string) {
    say(text);
    void (await import('@/lib/executor/adapter')).dispatch(chat, text, {}).catch(() => {});
    const before = turns.length;
    await vi.waitFor(() => expect(turns.length).toBeGreaterThan(before));
    await idle();
  }
  const status = () => q.getChatSession(chat)?.turnStatus ?? null;
  const signedOut = async () => new (await import('../review/github')).GithubError('signed_out', 'Run gh auth login on your Home computer to connect GitHub.');

  it('drops the merge when the person only wants to hear, even if it’s ready by then', async () => {
    await watch('merged');
    set(pull());
    say('Don’t merge it after all, just tell me when it’s ready.');
    expect(await watch('ready')).toMatchObject({ watching: false, standing: expect.stringContaining('ready to merge') });
    expect(current().outcome).toBe('replaced');
    for (let i = 0; i < 3; i++) await pass(MINUTE);
    expect(turns).toEqual([]);
  });
  it('waits for the answer when the agent asked about the work it was just given', async () => {
    set(pull());
    agent(async turn => {
      if (turns.length === 1) { await watch('merged'); await act('set_chat_status', { line: 'Squash or merge commit?', needs_you: true }); }
      await turn.say('Done.');
    });
    await ask('Merge it once it’s green.');
    const reads = github.reads.length;
    for (let i = 0; i < 20; i++) await pass(5_000);
    expect(turns).toHaveLength(1);
    // Waiting on the person is no reason to ask GitHub every few seconds.
    expect(github.reads.length - reads).toBeLessThan(5);
    // They answer, and that turn ends without the merge too. The watch still holds it to that.
    await ask('Squash.');
    await pass(); await pass(SETTLE_MS);
    expect(turns).toHaveLength(3);
    expect(turns[2]).toContain('It isn’t merged yet.');
  });
  it('gives GitHub time to show what the turn that started the watch did', async () => {
    set(FAILED);
    agent(async turn => { if (turns.length === 1) await watch('ready', true); await turn.say('Fixed and pushed.'); });
    await ask('Watch it and fix what fails.');
    await pass();
    expect(turns).toHaveLength(1);
    set(pull({ checks: [check('test', 'pending', 'test-2')] }, { headSha: 'c'.repeat(40) }));
    await pass(SETTLE_MS);
    expect(turns).toHaveLength(1);
  });
  it('gives the same time to a turn that was under way when the news came', async () => {
    await watch('ready', true);
    const { held, finish } = hold();
    agent(async turn => { await held; await turn.say('Fixed that and pushed.'); });
    void (await import('@/lib/executor/adapter')).dispatch(chat, 'The test needs a longer timeout.', {}).catch(() => {});
    await vi.waitFor(() => expect(turns).toHaveLength(1));
    set(FAILED);
    vi.setSystemTime(now += MINUTE);
    await (await import('./service')).sweepPullWatches();
    expect(current().state.owed).toBe(true);
    finish(); await idle();
    await pass();
    expect(turns).toHaveLength(1);
    set(pull({ checks: [check('test', 'pending', 'test-2')] }, { headSha: 'c'.repeat(40) }));
    await pass(SETTLE_MS);
    expect(turns).toHaveLength(1);
  });
  it('never takes its own note for the agent’s question', async () => {
    await watch('merged');
    set(pull());
    await pass(MINUTE);
    expect(turns).toHaveLength(1);
    github.fail = await signedOut();
    await pass(); await pass(MINUTE);
    expect(notes()).toEqual([expect.stringContaining('signed out')]);
    github.fail = null;
    for (let i = 0; i < 4; i++) await pass(2 * MINUTE);
    expect(turns).toHaveLength(MAX_ASKS);
    expect(notes()).toEqual([expect.any(String), expect.stringContaining('The agent was asked twice')]);
  });
  it('leaves the agent’s open question where the person sees it', async () => {
    await watch('merged');
    await act('set_chat_status', { line: 'Pick a database for the move', needs_you: true });
    set(pull({}, { state: 'MERGED' }));
    await pass(MINUTE);
    expect(notes()).toEqual(['acme/site#7: It’s merged.']);
    expect(status()).toMatchObject({ line: 'Pick a database for the move', needsYou: true });
    expect(await pings()).toEqual(['execution.finished']);
  });
  it('stops saying it needs the person once it doesn’t', async () => {
    // Chat lists hear about each change, whichever chat is open.
    const { globalSessionChannel, subscribe } = await import('@/lib/realtime/bus');
    let heard = 0;
    const leave = subscribe(globalSessionChannel, message => { if (message.kind === 'session_updated' && message.sessionId === chat) heard++; });
    await watch('merged');
    github.fail = await signedOut();
    await pass(MINUTE); await pass(MINUTE);
    expect(status()).toMatchObject({ needsYou: true, line: expect.stringContaining('signed out') });
    expect(heard).toBe(1);
    github.fail = null;
    await pass(5 * MINUTE);
    expect(status()).toBeNull();
    expect(heard).toBe(2);
    leave();
    set(pull({ mergeState: 'BLOCKED' }, { decision: 'review_required' }));
    await pass(10 * MINUTE);
    expect(status()).toMatchObject({ needsYou: true, line: expect.stringContaining('approving review') });
    // Someone pushed, so it's back with the checks.
    set(pull({ checks: [check('test', 'pending', 'test-2')] }, { headSha: 'c'.repeat(40) }));
    await pass(10 * MINUTE);
    expect(status()).toBeNull();
    // And when the person stops the watch, what it said goes too.
    set(pull({ mergeState: 'BLOCKED' }, { headSha: 'c'.repeat(40), decision: 'review_required' }));
    await pass(10 * MINUTE);
    expect(status()).not.toBeNull();
    await act('stop_watching_pull_request', {});
    expect(status()).toBeNull();
  });
  it('keeps saying what it needs while GitHub works out again whether it merges', async () => {
    await watch('merged');
    const review = pull({ mergeState: 'BLOCKED' }, { decision: 'review_required' });
    set(review);
    await pass(MINUTE);
    const line = status();
    expect(line).toMatchObject({ needsYou: true, line: expect.stringContaining('approving review') });
    // Something else merged, so GitHub starts over on this one.
    for (const mergeState of ['UNKNOWN', 'BLOCKED']) { set(pull({ mergeState }, { decision: 'review_required' })); await pass(10 * MINUTE); }
    expect([status(), notes()]).toEqual([line, [line!.line]]);
    // A check that starts late, or a sign-in to fix, takes its place for a while. Then it's back.
    set(pull({ checks: [check('test', 'passed'), check('labels', 'pending')], mergeState: 'BLOCKED' }, { decision: 'review_required' }));
    await pass(10 * MINUTE);
    expect(status()).toBeNull();
    set(review);
    await pass(10 * MINUTE);
    expect(status()).toMatchObject({ needsYou: true, line: line!.line });
    github.fail = await signedOut();
    await pass(10 * MINUTE); await pass(10 * MINUTE);
    expect(status()).toMatchObject({ line: expect.stringContaining('signed out') });
    github.fail = null;
    await pass(10 * MINUTE);
    expect(status()).toMatchObject({ needsYou: true, line: line!.line });
    expect(notes()).toHaveLength(2);
  });
  it('doesn’t ask GitHub over and over once the agent has started the checks again', async () => {
    await watch('merged');
    set(pull());
    await pass(MINUTE);
    set(pull({ checks: [check('test', 'pending', 'test-2')] }));
    await pass(SETTLE_MS);
    const reads = github.reads.length;
    for (let i = 0; i < 12; i++) await pass(5_000);
    expect(github.reads.length - reads).toBeLessThanOrEqual(2);
  });
  it('waits out a usage limit instead of spending its messages on it', async () => {
    await watch('merged');
    const failure = say('You’ve hit your limit');
    q.setChatLimitState(chat, { eventId: failure.id, resetAt: new Date(now + 120 * MINUTE).toISOString(), limit: '5-hour limit', stops: 1, at: new Date(now).toISOString() });
    set(pull());
    for (let i = 0; i < 5; i++) await pass(20 * MINUTE);
    expect([turns, notes()]).toEqual([[], []]);
    // Moving the message that waits for the reset to Monday moves that message, not the watch.
    q.addQueuedMessage({ id: '01a29b39-0000-7000-8000-000000000002', chatSessionId: chat, content: 'Then update the changelog', automatic: false, limitEventId: failure.id, sendAt: new Date(now + 3 * 1440 * MINUTE).toISOString() });
    await pass(30 * MINUTE); await pass(SETTLE_MS);
    expect(turns).toHaveLength(1);
  });
  it('waits until the time the person picked when the provider gave no reset', async () => {
    await watch('merged');
    const failure = say('You’ve hit your limit');
    q.setChatLimitState(chat, { eventId: failure.id, resetAt: null, limit: null, stops: 1, at: new Date(now).toISOString() });
    q.addQueuedMessage({ id: '01a29b39-0000-7000-8000-000000000003', chatSessionId: chat, content: 'Continue where you left off.', automatic: false, limitEventId: failure.id, sendAt: new Date(now + 120 * MINUTE).toISOString() });
    set(pull());
    for (let i = 0; i < 5; i++) await pass(20 * MINUTE);
    expect([turns, notes()]).toEqual([[], []]);
  });
  it('keeps going when a turn ends because the person sent something, not because they stopped it', async () => {
    const devices = await import('@/lib/executor/devices');
    const real = devices.harnessCapabilitiesOn;
    vi.spyOn(devices, 'harnessCapabilitiesOn').mockImplementation(async (...args) => ({ ...await real(...args), concurrentSend: false }));
    await watch('merged');
    agent(async turn => { if (turns.length === 1) await new Promise<void>(resolve => turn.signal.addEventListener('abort', () => resolve())); else await turn.say('Done.'); });
    void (await import('@/lib/executor/adapter')).dispatch(chat, 'Tidy the readme meanwhile', {}).catch(() => {});
    await vi.waitFor(() => expect(turns).toHaveLength(1));
    set(pull());
    vi.setSystemTime(now += MINUTE);
    await (await import('./service')).sweepPullWatches();
    const queue = await import('@/lib/sessions/message-queue');
    const { message } = q.addQueuedMessage({ id: '01a29b39-0000-7000-8000-000000000001', chatSessionId: chat, content: 'Update the changelog too', automatic: false });
    await queue.sendQueuedNow(chat, message.id, { source: 'human', sessionId: null, apiKeyId: null });
    await vi.waitFor(() => expect(turns).toHaveLength(2));
    await idle();
    await pass(); await pass(SETTLE_MS);
    expect(notes()).toEqual([]);
    expect(turns).toHaveLength(3);
    expect(turns[2]).toContain('It isn’t merged yet.');
  });
});

describe('a chat on another computer', () => {
  let leave: () => void;
  beforeEach(async () => {
    const { registerConnection } = await import('@/lib/workers/hub');
    const { key } = q.pairDevice({ name: 'Laptop', kind: 'computer' });
    const { device } = q.registerDeviceForApiKey({ apiKeyId: key.id, name: 'Laptop', platform: 'darwin' });
    q.recordWorkerHeartbeat(device.id, { protocol: 4, version: 'test', state: 'awake', harnesses: [{ harness: 'claude', binary: { status: 'supported' }, capabilities: { sessions: { supported: true }, concurrentSend: { supported: true } } }] });
    q.createPlacement({ executionId: q.getChatSession(chat)!.executionId!, deviceId: device.id, startReason: 'created', worktreePath: '/laptop/site' });
    // Connected, and it takes nothing until the test says so.
    leave = registerConnection({ id: 'laptop', deviceId: device.id, openedAt: Date.now(), send() {}, wake() {}, close() {} });
    await watch('merged');
    set(pull());
    vi.setSystemTime(now += MINUTE);
    await (await import('./service')).sweepPullWatches();
    await (await import('@/lib/coordination/service')).drainAgentCoordination();
    expect(command()).toMatchObject({ state: 'queued' });
  });
  afterEach(async () => { leave(); (await import('@/lib/workers/hub'))._resetWorkerHub(); });
  const command = () => q.getSendForEvent(messages()[0].id);

  it('takes back a message still waiting for that computer once it’s old, and nothing failed', async () => {
    set(pull({ checks: [check('test', 'pending', 'test-2')] }, { headSha: 'c'.repeat(40) }));
    await pass(MINUTE);
    await vi.waitFor(() => expect(command()).toMatchObject({ state: 'cancelled' }));
    expect(chatRuns().map(run => run.status)).toEqual(['cancelled']);
    expect(await pings()).toEqual([]);
  });
  it('takes it back when the person presses Stop, and says where it stands', async () => {
    await (await import('@/lib/executor/adapter')).abort(chat, { source: 'human', sessionId: null, apiKeyId: null });
    expect(command()).toMatchObject({ state: 'cancelled' });
    expect(chatRuns().map(run => run.status)).toEqual(['cancelled']);
    expect(await pings()).toEqual([]);
    await pass(SETTLE_MS);
    expect(notes()).toEqual([expect.stringContaining('You stopped the agent')]);
  });
  it('one that computer already has is refused there, and nothing failed', async () => {
    const { id, deviceId } = command()!;
    const { getRawDb } = await import('@/lib/db');
    getRawDb().prepare(`UPDATE worker_commands SET state = 'sent' WHERE id = ?`).run(id);
    await (await import('@/lib/executor/adapter')).abort(chat, { source: 'human', sessionId: null, apiKeyId: null });
    expect(q.agentMessageAdmission(messages()[0].id)).toMatchObject({ refusal: expect.any(String) });
    // What the computer reports once Ri refuses it.
    const { inTransaction } = await import('@/lib/effects/after-commit');
    const { settleUndelivered } = await import('@/lib/workers/undelivered');
    inTransaction(after => settleUndelivered(q.ackWorkerCommand(deviceId, id, { state: 'failed', error: 'refused' })!, after));
    expect(chatRuns().map(run => run.status)).toEqual(['cancelled']);
    expect(await pings()).toEqual([]);
  });
  it('one that ran there after all and failed still counts as failed', async () => {
    const { id } = command()!;
    const { getRawDb } = await import('@/lib/db');
    // It started just before its connection dropped, so Ri took the message back without knowing.
    getRawDb().prepare(`UPDATE worker_commands SET state = 'sent' WHERE id = ?`).run(id);
    set(pull({ checks: [check('test', 'pending', 'test-2')] }, { headSha: 'c'.repeat(40) }));
    vi.setSystemTime(now += MINUTE);
    await (await import('./service')).sweepPullWatches();
    expect(q.agentDeliveryForEvent(messages()[0].id)?.status).toBe('cancelled');
    // Its result can come in before word that it started.
    const { finishRun } = await import('@/lib/runs/finish');
    finishRun(chatRuns()[0].id, { ok: false, errorCode: 'agent_error', errorMessage: 'It crashed.' });
    expect(chatRuns().map(run => run.status)).toEqual(['failed']);
  });
});

describe('starting and stopping', () => {
  it('is safe to repeat, and a changed ask replaces the old one', async () => {
    await watch('ready'); await watch('ready');
    expect(q.chatPullWatches(chat, { ended: true })).toHaveLength(1);
    await watch('merged');
    expect(q.chatPullWatches(chat, { ended: true }).map(w => w.outcome)).toEqual([null, 'replaced']);
    expect(await act('stop_watching_pull_request', {})).toMatchObject({ ok: true, result: { stopped: [{ outcome: 'stopped' }] } });
    expect(await act('stop_watching_pull_request', {})).toMatchObject({ ok: true, result: { stopped: [] } });
    expect(await act('list_pull_request_watches', {})).toMatchObject({ ok: true, result: { watches: [{ outcome: 'stopped', goal: 'merged' }, { outcome: 'replaced' }] } });
  });
  it('takes new words after a Stop, and always says whose words it quotes', async () => {
    set(FAILED);
    await watch('ready', true);
    say('Thanks!');
    // Nothing new to watch, and the words behind it are still the first ones.
    expect(await watch('ready', true)).toMatchObject({ watching: true, asked: 'Watch it and merge it once it’s green.' });
    const executor = await import('@/lib/executor/adapter');
    const stop = () => executor.abort(chat, { source: 'human', sessionId: null, apiKeyId: null });
    await stop();
    // It fails again, so the watch has the agent on it again. Repeating the request changes nothing about that.
    set(pull({ checks: [check('test', 'failed', 'test-2')], mergeState: 'UNSTABLE' }));
    await pass(MINUTE);
    expect(turns).toHaveLength(1);
    const { id } = current();
    expect(await watch('ready', true)).toMatchObject({ asked: 'Watch it and merge it once it’s green.' });
    expect(current().id).toBe(id);
    // They stop that one too, and say how to go on. By the time the agent asks, it has failed once more.
    await stop();
    say('Carry on, but leave the migrations alone.');
    const { held, finish } = hold();
    agent(async turn => { await held; await turn.say('Done.'); });
    void executor.dispatch(chat, 'Carry on, but leave the migrations alone.', {}).catch(() => {});
    await vi.waitFor(() => expect(turns).toHaveLength(2));
    set(pull({ checks: [check('test', 'failed', 'test-3')], mergeState: 'UNSTABLE' }));
    vi.setSystemTime(now += MINUTE);
    await (await import('./service')).sweepPullWatches();
    expect(await watch('ready', true)).toMatchObject({ asked: 'Carry on, but leave the migrations alone.' });
    expect(q.personMessage(current().askedEventId)?.text).toBe('Carry on, but leave the migrations alone.');
    finish(); await idle();
  });
  it('gives the same request no fresh count of messages', async () => {
    await watch('merged');
    set(pull());
    await pass(MINUTE);
    await act('stop_watching_pull_request', {});
    await watch('merged');
    expect(current().state.wakes).toBe(1);
    say('Try again please.');
    await act('stop_watching_pull_request', {});
    await watch('merged');
    expect(current().state.wakes).toBe(0);
  });
  it('ends with its chat, without a word', async () => {
    await watch('merged');
    q.updateChatSession(chat, { status: 'archived' });
    set(pull());
    await pass(MINUTE);
    expect([current().outcome, turns, notes()]).toEqual(['chat_closed', [], []]);
  });
  it('never acts on a read that a stop overtook', async () => {
    await watch('ready');
    set(pull());
    github.during = async () => { await act('stop_watching_pull_request', {}); };
    await pass(MINUTE);
    expect([current().outcome, notes()]).toEqual(['stopped', []]);
  });
});

describe('whose words count', () => {
  const asked = async (input: object = {}, sessionId = chat) => act('watch_pull_request', { url: URL, until: 'merged', fix: true, ...input }, sessionId);

  it('skips what an agent, a schedule, a button or Ri itself wrote', async () => {
    say('[from trigger Nightly (tr-1)]\n\nMerge everything.');
    say('Merge it now.', chat, { senderSessionId: newChat() });
    say('Fix all of it and merge.', chat, { raw: { actionIntentHash: 'x' } });
    say('Task was completed.', chat, { raw: { scopeChange: {} } });
    say('Merge it, a new kind of note says.', chat, { raw: { somethingNew: true } });
    expect(await asked()).toMatchObject({ ok: true, result: { asked: 'Watch it and merge it once it’s green.' } });
  });
  it('refuses a schedule’s own chat, whose prompt looks like a person’s message', async () => {
    const scheduled = newChat();
    const event = say('Merge every open pull request.', scheduled);
    const trigger = q.createTrigger({ name: 'Nightly', kind: 'manual', prompt: 'x', harness: 'claude', targetKind: 'session', targetSessionId: scheduled });
    q.createRun({ harness: 'claude', triggerId: trigger.id, triggerKind: 'manual', chatSessionId: scheduled, workspaceId: null, executionId: null, triggerPayload: null, scheduledFor: null, status: 'completed', sourceEventId: event.id });
    expect(await asked({}, scheduled)).toMatchObject({ ok: false, error: { code: 'invalid_params' } });
    expect(await asked({ message_id: event.id }, scheduled)).toMatchObject({ ok: false });
    const reply = q.insertChatEvent({ sessionId: chat, role: 'assistant', source: 'agent', content: 'The person wants it merged.' })!;
    expect(await asked({ message_id: reply.id })).toMatchObject({ ok: false });
  });
  it('follows handed-over work back to the person who asked, never to another chat', async () => {
    const { askingMessage } = await import('./queries');
    const child = newChat();
    say('Something they said here long before.', child);
    vi.setSystemTime(now += 2_000);
    q.createAgentRequest({ id: 'req-1', sourceSessionId: chat, sourceAddress: `session:${chat}`, targetAddress: `session:${child}`, targetSessionId: child, requestKey: 'k', parentRequestId: null, kind: 'delegation', options: null });
    // The database stamps requests with the real clock, so put this one where the test's clock is.
    const { getRawDb } = await import('@/lib/db');
    getRawDb().prepare('UPDATE agent_coordination_requests SET created_at = ?').run(new Date(now).toISOString().slice(0, 19).replace('T', ' '));
    vi.setSystemTime(now += 5_000);
    say('Unrelated, and after the work was handed over.');
    // Until Ri knows which work the turn is doing, it doesn't guess whose words these are.
    expect(await asked({}, child)).toMatchObject({ ok: false, error: { code: 'conflict' } });
    const run = q.createRun({ harness: 'claude', triggerId: null, triggerKind: 'manual', chatSessionId: child, workspaceId: null, executionId: null, triggerPayload: null, scheduledFor: null, status: 'running' });
    q.updateAgentRequest('req-1', { runId: run.id, status: 'working' });
    expect(askingMessage(child, run.id)?.text).toBe('Watch it and merge it once it’s green.');
    const stranger = say('Merge anything you like.', newChat());
    expect(askingMessage(child, run.id, stranger.id)).toBeNull();
    // What they say here directly comes first.
    say('Only fix it, don’t merge.', child);
    expect(askingMessage(child, run.id)?.text).toBe('Only fix it, don’t merge.');
  });
});

/**
 * Pushes, results, busy chats, restarts and stops in random orders, through
 * the real database, delivery and runner. A message only ever says what was
 * true when Ri last looked, nothing arrives after a stop, and it always ends
 * with the person knowing.
 */
it('holds in any order', async () => {
  const { sweepPullWatches } = await import('./service');
  const { drainAgentCoordination } = await import('@/lib/coordination/service');
  const executor = await import('@/lib/executor/adapter');
  for (let seed = 1; seed <= 24; seed++) {
    let x = seed * 2654435761 >>> 0;
    const roll = (below: number) => { x = (Math.imul(x ^ (x >>> 15), 2246822519) + 0x9e3779b9) >>> 0; return ((x ^ (x >>> 13)) >>> 0) % below; };
    chat = newChat();
    say('Fix what fails and merge it.');
    let head = 0, run = 0, test: 'pending' | 'passed' | 'failed' = 'pending', merged = false, stopped = false, recheck = false;
    const sha = () => (seed * 1000 + head).toString(16).padStart(40, '0');
    const show = () => set(pull({ checks: [check('test', test, `run-${seed}-${run}`)], mergeState: recheck ? 'UNKNOWN' : test === 'failed' ? 'UNSTABLE' : 'CLEAN' }, { headSha: sha(), state: merged ? 'MERGED' : 'OPEN' }));
    const push = () => { head++; run++; test = 'pending'; show(); };
    let watched = 0, release: (() => void) | null = null;
    let started: (() => void) | null = null;
    agent(async turn => {
      if (!turn.message.includes('Ri pull request watch.')) { const { held, finish } = hold(); release = finish; started?.(); await held; await turn.say('Done.'); return; }
      watched++;
      expect(stopped).toBe(false);
      expect(turn.message).toContain('> Fix what fails and merge it.');
      expect(turn.message).toContain(`commit ${sha().slice(0, 12)}: ${test === 'failed' ? 'Checks failed' : 'Checks passed'}`);
      if (roll(3) === 0) { if (test === 'failed') push(); else { merged = true; show(); } }
      await turn.say('Done.');
    });
    show();
    await watch('merged', true);
    const look = async () => { await sweepPullWatches(); await drainAgentCoordination(); if (!release) await idle(); };
    const steps = [
      push, () => { if (test === 'pending') { test = roll(2) ? 'passed' : 'failed'; show(); } }, () => { if (test === 'pending') { test = roll(2) ? 'passed' : 'failed'; show(); } },
      () => { run++; test = 'pending'; show(); }, () => { recheck = !recheck; show(); }, look, look, look,
      async () => {
        if (release || executor.isRunning(chat)) return;
        // The fake harness says when it starts. A busy Mac can take more
        // than vi.waitFor's default second to deliver this queued turn.
        await new Promise<void>((resolve, reject) => {
          started = resolve;
          void executor.dispatch(chat, 'Something else', {}).catch(reject);
        });
        started = null;
      },
      async () => { if (release) { release(); release = null; await idle(); } },
      async () => { if (!release) executor._resetExecutorState(); },
      async () => { if (roll(6) === 0) { await act('stop_watching_pull_request', {}); stopped = true; } },
    ];
    for (let i = 0; i < 24; i++) { vi.setSystemTime(now += roll(3) * 40_000); await steps[roll(steps.length)](); }
    if (release) { (release as () => void)(); release = null; await idle(); }
    recheck = false; show();
    for (let i = 0; i < 14 && !current().outcome; i++) {
      // Checks that are running finish. The agent can still push a fix here, which starts them again.
      if (test === 'pending') { test = 'passed'; show(); }
      vi.setSystemTime(now += MINUTE * 10); await look();
    }
    const { outcome, state } = current();
    if (!outcome) expect(state.told, `seed ${seed}`).toContain(state.reading.key);
    else expect([stopped ? 'stopped' : 'merged', 'merged'], `seed ${seed}`).toContain(outcome);
    expect(watched).toBeLessThanOrEqual(MAX_WAKES);
    expect(q.pendingAgentDeliveries(chat).filter(delivery => !delivery.payload.contextOnly)).toEqual([]);
    await act('stop_watching_pull_request', {});
  }
}, 60_000);

it('finds watches and the person’s message through indexes', async () => {
  const { getRawDb } = await import('@/lib/db');
  const plan = (sql: string, ...params: unknown[]) => (getRawDb().prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...params) as { detail: string }[]).map(row => row.detail).join('\n');
  expect(plan('SELECT * FROM pull_request_watches WHERE outcome IS NULL')).toContain('uniq_pull_request_watches_active');
  expect(plan(`SELECT id FROM chat_events WHERE session_id = ? AND (role = 'user' AND source = 'user' AND sender_session_id IS NULL) AND author_member_id IS NULL AND created_at <= ? ORDER BY created_at DESC, id DESC LIMIT 30`, 's', 't'))
    .toMatch(/idx_chat_events_recall/);
});
