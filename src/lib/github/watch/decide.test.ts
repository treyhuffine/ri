import { describe, expect, it } from 'vitest';
import type { Pull, PullGate } from '../review/types';
import { decide, given, leftWithPerson, missRead, nextRead, stopped, withdraw, FAILURE_WAIT_MS, FRESH_MS, LEFT_RUNNING_MS, MAX_ASKS, MAX_WAKES, OVERDUE_MS, SETTLE_MS, SLOW_MS, type Decision, type Facts, type WatchGoal, type WatchState } from './decide';

type CheckState = PullGate['checks'][number]['state'];
const T0 = Date.parse('2026-01-05T09:00:00Z');
const check = (name: string, state: CheckState, extra: Partial<PullGate['checks'][number]> = {}) => ({ id: `${name}-1`, name, state, required: false, url: null, ...extra });

function pull(gate: Partial<PullGate> | null = {}, extra: Partial<Pull> = {}): Pull {
  return {
    url: 'https://github.com/acme/site/pull/7', repo: 'acme/site', number: 7, title: 'Add search', author: 'sam', updatedAt: '', state: 'OPEN', draft: false,
    head: 'search', base: 'main', headSha: 'a'.repeat(40), baseSha: 'b'.repeat(40), additions: 1, deletions: 1, decision: null, checks: null,
    nodeId: 'n', body: '', createdAt: '', labels: [], reviewers: [], runs: [], mergeable: 'MERGEABLE', mergeMethods: ['squash'], canUpdate: true, changedFiles: 1,
    ...(gate ? { gate: { checks: [check('test', 'passed')], holds: [], running: false, unlisted: false, mergeState: 'CLEAN', autoMerge: false, ...gate } } : {}),
    ...extra,
  };
}

/** Plays a watch forward, one read at a time. */
function play(goal: WatchGoal, fix: boolean) {
  let state: WatchState | null = null;
  let now = T0, sent = 0;
  return {
    get state() { return state!; },
    set state(next) { state = next; },
    later(ms: number) { now += ms; return this; },
    see(p: Pull, facts: Partial<Facts> = {}): Decision {
      const decision = decide({ goal, fix }, state, { pull: p, chat: 'idle', wake: 'taken', now, id: `message-${++sent}`, ...facts });
      state = decision.state;
      return decision;
    },
  };
}
const PUSHED = { headSha: 'c'.repeat(40) };
const FAILING = pull({ checks: [check('test', 'failed'), check('lint', 'passed')], mergeState: 'UNSTABLE' });

describe('where a pull request stands', () => {
  const stage = (p: Pull, wait = 0) => {
    const watch = play('ready', false);
    watch.see(p);
    return watch.later(wait).see(p).state.reading.stage;
  };
  it.each<[string, Pull, string]>([
    ['everything passed', pull(), 'ready'],
    ['a check still running', pull({ checks: [check('test', 'passed'), check('lint', 'pending')] }), 'waiting'],
    ['a workflow that has not made its next job yet', pull({ running: true }), 'waiting'],
    ['no checks yet', pull({ checks: [] }), 'waiting'],
    ['checks that belong to another commit', pull(null), 'waiting'],
    ['more checks than were read', pull({ unlisted: true }), 'waiting'],
    ['mergeability still being worked out', pull({ mergeState: 'UNKNOWN' }), 'waiting'],
    ['auto-merge on', pull({ autoMerge: true }), 'waiting'],
    ['a merge conflict, which stops workflows from running at all', pull({ checks: [], mergeState: 'DIRTY' }), 'conflict'],
    ['a workflow waiting for approval beside a passed check', pull({ holds: ['CI'] }), 'approval'],
    ['a draft', pull({}, { draft: true }), 'draft'],
    ['a review still needed', pull({ mergeState: 'BLOCKED' }, { decision: 'review_required' }), 'review'],
    ['changes requested, even where GitHub would merge it', pull({}, { decision: 'changes_requested' }), 'changes'],
    ['a branch that must be updated first', pull({ mergeState: 'BEHIND' }), 'behind'],
    ['merged', pull({}, { state: 'MERGED' }), 'merged'],
    ['closed', pull({}, { state: 'CLOSED' }), 'closed'],
  ])('%s', (_name, p, expected) => { expect(stage(p)).toBe(expected); });

  it('lets required checks decide, whatever the others do', () => {
    const required = check('test', 'passed', { required: true });
    expect(stage(pull({ checks: [required, check('preview', 'failed')], mergeState: 'UNSTABLE' }))).toBe('ready');
    expect(stage(pull({ checks: [required, check('preview', 'pending')], running: true, mergeState: 'UNSTABLE' }))).toBe('ready');
    expect(stage(pull({ checks: [required], holds: ['Docs'], mergeState: 'CLEAN' }))).toBe('ready');
    expect(stage(pull({ checks: [check('preview', 'passed'), { ...required, state: 'failed' }], mergeState: 'BLOCKED' }))).toBe('failed');
  });
  it('waits for a required check that has not reported, then says GitHub blocks it', () => {
    const p = pull({ checks: [check('test', 'passed', { required: true })], mergeState: 'BLOCKED' });
    expect(stage(p)).toBe('waiting');
    expect(stage(p, OVERDUE_MS)).toBe('blocked');
    expect(stage(pull({ ...p.gate, running: true }), OVERDUE_MS)).toBe('waiting');
  });
  it('says no checks ran only after a while, and never counts it as a pass', () => {
    expect(stage(pull({ checks: [] }), OVERDUE_MS - 1)).toBe('waiting');
    expect(stage(pull({ checks: [] }), OVERDUE_MS)).toBe('no_checks');
  });
});

describe('while GitHub works out again whether it merges', () => {
  const recheck = (p: Pull) => ({ ...p, mergeable: 'UNKNOWN', gate: { ...p.gate!, mergeState: 'UNKNOWN' } }) as Pull;
  const REVIEW = pull({ mergeState: 'BLOCKED' }, { decision: 'review_required' });
  it.each<[string, Pull]>([
    ['ready', pull()], ['behind', pull({ mergeState: 'BEHIND' })], ['review', REVIEW], ['conflict', pull({ mergeState: 'DIRTY' })],
    ['conflict', pull({ checks: [], mergeState: 'DIRTY' })],
    ['approval', pull({ checks: [check('test', 'passed', { required: true })], holds: ['Docs'], mergeState: 'BLOCKED' })],
  ])('what it last said stands: %s', (stage, p) => {
    const watch = play('merged', true);
    const { state } = watch.see(p);
    expect(watch.later(OVERDUE_MS).see(recheck(p))).toMatchObject({ act: null, drop: null, state: { reading: state.reading, wake: state.wake } });
    expect(state.reading.stage).toBe(stage);
  });
  it('so does that no checks have run, which needs a real answer the first time', () => {
    const none = pull({ checks: [] });
    const watch = play('ready', false);
    watch.see(none);
    expect(watch.later(OVERDUE_MS).see(recheck(none)).act).toBeNull();
    expect(watch.see(none).act).toEqual({ do: 'tell', why: 'person' });
    expect(watch.see(recheck(none)).state.reading.stage).toBe('no_checks');
  });
  it('never takes that for a pass on its own, or once something else changed', () => {
    const stage = (first: Pull | null, then: Pull) => { const watch = play('merged', false); if (first) watch.see(first); return watch.later(OVERDUE_MS).see(recheck(then)).state.reading.stage; };
    expect(stage(null, pull())).toBe('waiting');
    expect(stage(FAILING, pull())).toBe('waiting');
    expect(stage(pull(), pull({}, PUSHED))).toBe('waiting');
    expect(stage(pull(), pull({ checks: [check('test', 'pending')] }))).toBe('waiting');
    expect(stage(REVIEW, pull({}, { decision: 'approved' }))).toBe('waiting');
    expect(stage(pull(), FAILING)).toBe('failed');
  });
  it('the agent’s question still waits for its answer', () => {
    const watch = play('merged', false);
    expect(watch.see(pull()).act).toEqual({ do: 'wake', again: false });
    watch.later(SETTLE_MS).see(pull(), { chat: 'asked_person' });
    watch.later(SETTLE_MS).see(recheck(pull()), { chat: 'asked_person' });
    for (let i = 0; i < 3; i++) expect(watch.later(SETTLE_MS).see(pull(), { chat: 'asked_person' }).act).toBeNull();
  });
  it('a Stop still counts', () => {
    const watch = play('merged', false);
    watch.see(pull());
    watch.later(SETTLE_MS).see(recheck(pull()), { chat: 'busy' });
    watch.state = stopped(watch.state);
    expect(watch.later(SETTLE_MS).see(pull()).act).toEqual({ do: 'tell', why: 'stopped' });
  });
  it('the agent isn’t started until GitHub has answered, and the wait before that counts', () => {
    const watch = play('merged', false);
    watch.see(pull());
    watch.later(SETTLE_MS).see(recheck(pull()));
    for (let i = 0; i < 3; i++) expect(watch.later(SETTLE_MS).see(recheck(pull())).act).toBeNull();
    expect(watch.see(pull()).act).toEqual({ do: 'wake', again: true });
  });
  it('says so when that answer never comes, and still has the agent do it when it does', () => {
    const watch = play('merged', false);
    watch.see(pull());
    const acts = Array.from({ length: 600 }, () => watch.later(SETTLE_MS).see(recheck(pull())).act).filter(Boolean);
    expect(acts).toEqual([{ do: 'tell', why: 'slow', names: [] }]);
    expect(watch.see(pull()).act).toEqual({ do: 'wake', again: true });
    // It can happen again on the same commit.
    watch.see(recheck(pull()));
    expect(watch.later(SLOW_MS).see(recheck(pull())).act).toEqual({ do: 'tell', why: 'slow', names: [] });
  });
  it('and what the agent was still due stays due through that', () => {
    const due = () => { const watch = play('merged', false); watch.see(pull(), { chat: 'busy' }); watch.see(recheck(pull())); expect(watch.later(SLOW_MS).see(recheck(pull())).act).toMatchObject({ why: 'slow' }); return watch; };
    const watch = due();
    for (let i = 0; i < 3; i++) expect(watch.later(SETTLE_MS).see(recheck(pull())).act).toBeNull();
    expect(watch.see(pull()).act).toEqual({ do: 'wake', again: false });
    const halted = due();
    halted.state = stopped(halted.state);
    expect(halted.see(pull()).act).toEqual({ do: 'tell', why: 'stopped' });
  });
});

it('says once that checks are still unfinished after a long time, and keeps watching', () => {
  const watch = play('ready', true);
  const slow = pull({ checks: [check('test', 'passed'), check('e2e', 'pending')] });
  watch.see(slow);
  expect(watch.later(SLOW_MS - 1).see(slow).act).toBeNull();
  expect(watch.later(1).see(slow)).toMatchObject({ act: { do: 'tell', why: 'slow', names: ['e2e'] }, state: { reading: { stage: 'waiting' } } });
  expect(watch.later(86_400_000).see(slow).act).toBeNull();
  // It runs again on the same commit, and hangs again.
  expect(watch.see(pull({ checks: [check('test', 'passed'), check('e2e', 'failed')] })).act).toEqual({ do: 'wake', again: false });
  const rerun = pull({ checks: [check('test', 'passed'), check('e2e', 'pending', { id: 'e2e-2' })] });
  expect(watch.see(rerun).act).toBeNull();
  expect(watch.later(SLOW_MS).see(rerun).act).toEqual({ do: 'tell', why: 'slow', names: ['e2e'] });
  expect(watch.see(pull()).act).toEqual({ do: 'end', outcome: 'ready' });
});
it('times each check on its own', () => {
  const watch = play('ready', false);
  const running = (...checks: [string, string][]) => pull({ checks: checks.map(([name, id]) => check(name, 'pending', { id })) });
  watch.see(running(['e2e', 'e2e-1'], ['lint', 'lint-1']));
  // Others coming and going don't hide the one that hangs.
  expect(watch.later(SLOW_MS / 2).see(running(['e2e', 'e2e-1'], ['labels', 'labels-1'])).act).toBeNull();
  expect(watch.later(SLOW_MS / 2).see(running(['e2e', 'e2e-1'], ['labels', 'labels-2'])).act).toEqual({ do: 'tell', why: 'slow', names: ['e2e'] });
  // And they don't make it news again.
  expect(watch.later(SLOW_MS / 2).see(running(['e2e', 'e2e-1'], ['labels', 'labels-3'])).act).toBeNull();
  expect(watch.later(SLOW_MS / 2).see(running(['e2e', 'e2e-1'])).act).toBeNull();
  // Started again between two reads, it's a new run.
  expect(watch.see(running(['e2e', 'e2e-2'])).act).toBeNull();
  expect(watch.later(SLOW_MS - 1).see(running(['e2e', 'e2e-2'])).act).toBeNull();
  expect(watch.later(1).see(running(['e2e', 'e2e-2'])).act).toEqual({ do: 'tell', why: 'slow', names: ['e2e'] });
});
it('says nothing about a long pipeline that keeps moving', () => {
  const watch = play('ready', false);
  for (const running of ['build', 'integration', 'e2e', 'deploy preview']) {
    const p = pull({ checks: [check('lint', 'passed'), check(running, 'pending')] });
    watch.see(p);
    expect(watch.later(SLOW_MS - 1).see(p).act).toBeNull();
  }
});

it('gives a new commit its own time to report checks', () => {
  const watch = play('ready', false);
  watch.see(pull({ checks: [] }));
  const pushed = pull({ checks: [] }, PUSHED);
  expect(watch.later(OVERDUE_MS).see(pushed).act).toBeNull();
  expect(watch.later(OVERDUE_MS).see(pushed).act).toEqual({ do: 'tell', why: 'person' });
});

describe('telling the person when it is ready', () => {
  it('tells them once it is, without waking the agent', () => {
    const watch = play('ready', false);
    expect(watch.see(pull({ checks: [check('test', 'pending')] })).act).toBeNull();
    expect(watch.see(pull()).act).toEqual({ do: 'end', outcome: 'ready' });
  });
  it('says once that a review is needed, then that it is ready', () => {
    const watch = play('ready', true);
    const waiting = pull({ mergeState: 'BLOCKED' }, { decision: 'review_required' });
    expect(watch.see(waiting).act).toEqual({ do: 'tell', why: 'person' });
    expect(watch.later(3600_000).see(waiting).act).toBeNull();
    expect(watch.see(pull({}, { decision: 'approved' })).act).toEqual({ do: 'end', outcome: 'ready' });
  });
  it('tells them about a failure they did not ask to have fixed', () => {
    expect(play('ready', false).see(FAILING).act).toEqual({ do: 'tell', why: 'person' });
    // Asking for a merge isn't asking for fixes.
    expect(play('merged', false).see(FAILING).act).toEqual({ do: 'tell', why: 'person' });
  });
  it('never asks the agent to approve a held workflow', () => {
    const watch = play('merged', true);
    expect(watch.see(pull({ holds: ['CI'] })).act).toEqual({ do: 'tell', why: 'person' });
    expect(watch.see(pull({ holds: ['CI', 'Docs'] })).act).toBeNull();
  });
});

describe('giving the agent work', () => {
  it('gives it the failures together', () => {
    const watch = play('ready', true);
    const partly = pull({ checks: [check('lint', 'failed'), check('test', 'pending')] });
    expect(watch.see(partly).act).toBeNull();
    expect(watch.later(60_000).see(pull({ checks: [check('lint', 'failed'), check('test', 'failed')] })).act).toEqual({ do: 'wake', again: false });
    expect(watch.state.reading.names).toEqual(['lint', 'test']);
  });
  it('does not wait forever for a check that never finishes', () => {
    const watch = play('ready', true);
    const partly = pull({ checks: [check('lint', 'failed'), check('slow', 'pending')] });
    watch.see(partly);
    expect(watch.later(FAILURE_WAIT_MS).see(partly).act).toEqual({ do: 'wake', again: false });
  });
  it('drops a queued message once a push makes it old', () => {
    const watch = play('ready', true);
    watch.see(FAILING);
    const after = watch.see(pull({ checks: [check('test', 'pending', { id: 'test-2' })] }, PUSHED), { wake: 'queued' });
    expect(after).toMatchObject({ drop: 'message-1', act: null, state: { wake: null, wakes: 0, head: PUSHED.headSha, told: [], asked: {} } });
  });
  it('replaces a queued message when more checks fail', () => {
    const watch = play('ready', true);
    watch.see(FAILING);
    const after = watch.see(pull({ checks: [check('test', 'failed'), check('lint', 'failed')] }), { wake: 'queued' });
    expect(after).toMatchObject({ drop: 'message-1', act: { do: 'wake', again: false }, state: { wakes: 1, wake: { deliveryId: 'message-2' } } });
  });
  it('does not count a message the agent never got', () => {
    const watch = play('merged', true);
    expect(watch.see(pull()).act).toEqual({ do: 'wake', again: false });
    watch.see(pull({ checks: [check('test', 'pending', { id: 'test-2' })] }), { wake: 'queued' });
    expect(watch.see(pull()).act).toEqual({ do: 'wake', again: false });
    expect(watch.state.wakes).toBe(1);
  });
  it('holds a message until the chat is free, then looks again', () => {
    const watch = play('ready', true);
    expect(watch.see(FAILING, { chat: 'busy' })).toMatchObject({ act: null, state: { owed: true, wake: null, wakes: 0 } });
    // The agent fixed it in the turn it was already in, so there's nothing left to say.
    expect(watch.see(pull({ checks: [check('test', 'pending')] }, PUSHED))).toMatchObject({ act: null, state: { owed: false } });
    watch.see(FAILING, { chat: 'busy' });
    // That turn may have fixed it, so GitHub gets a moment to show it.
    expect(watch.see(FAILING)).toMatchObject({ act: null, state: { owed: true } });
    expect(watch.later(SETTLE_MS).see(FAILING)).toMatchObject({ act: { do: 'wake', again: false }, state: { owed: false } });
  });
  it('tells the person at once, even while the chat is busy', () => {
    expect(play('ready', false).see(FAILING, { chat: 'busy' }).act).toEqual({ do: 'tell', why: 'person' });
    expect(play('ready', false).see(pull(), { chat: 'busy' }).act).toEqual({ do: 'end', outcome: 'ready' });
  });
  it('takes back a message the chat could not take, and never forever', () => {
    const watch = play('ready', true);
    watch.see(FAILING);
    watch.state = withdraw(watch.state, false);
    expect(watch.state).toMatchObject({ owed: true, wake: null, wakes: 0 });
    // From here each one was already in the chat when it couldn't be taken.
    const acts = Array.from({ length: MAX_ASKS + 2 }, () => {
      expect(watch.see(FAILING).act).toBeNull();
      const { act } = watch.later(SETTLE_MS).see(FAILING);
      if (act?.do === 'wake') watch.state = withdraw(watch.state, true);
      return act;
    });
    expect(acts).toEqual([{ do: 'wake', again: false }, { do: 'wake', again: true }, { do: 'tell', why: 'stuck' }, null]);
  });
  it('leaves the agent alone when a person stops the turn, and says where it stands, until something changes', () => {
    const watch = play('ready', true);
    watch.see(FAILING);
    watch.state = stopped(watch.state);
    expect(watch.later(SETTLE_MS).see(FAILING).act).toEqual({ do: 'tell', why: 'stopped' });
    expect(watch.later(86_400_000).see(FAILING).act).toBeNull();
    expect(watch.see(pull(FAILING.gate, PUSHED)).act).toEqual({ do: 'wake', again: false });
    // Stopping a turn the watch has no part in changes nothing.
    const quiet = play('ready', true).see(pull({ checks: [check('test', 'pending')] })).state;
    expect(stopped(quiet)).toBe(quiet);
  });
  it('never goes quiet when the turn a person stopped was about something else', () => {
    const watch = play('merged', false);
    watch.see(pull({ checks: [check('test', 'pending')] }));
    // It turns green while the agent is busy, so nobody has heard yet.
    expect(watch.see(pull(), { chat: 'busy' })).toMatchObject({ act: null, state: { owed: true } });
    watch.state = stopped(watch.state);
    expect(watch.see(pull()).act).toEqual({ do: 'tell', why: 'stopped' });
    expect(watch.see(pull()).act).toBeNull();
    // They merged it themselves before the next read: that's the only news.
    watch.state = { ...watch.state, told: [] };
    expect(watch.see(pull({}, { state: 'MERGED' })).act).toEqual({ do: 'end', outcome: 'merged' });
  });
  it('leaves alone a failure that was already there when a person pressed Stop, though other checks were still running', () => {
    const running = pull({ checks: [check('test', 'failed'), check('e2e', 'pending')] });
    const watch = play('merged', true);
    expect(watch.see(running, { chat: 'busy' }).state.reading.stage).toBe('waiting');
    watch.state = stopped(watch.state);
    // So asking again before those finish is a new watch, not this quiet one.
    expect(leftWithPerson(watch.state)).toBe(true);
    const done = pull({ checks: [check('test', 'failed'), check('e2e', 'passed')] });
    expect(watch.later(SETTLE_MS).see(done).act).toEqual({ do: 'tell', why: 'stopped' });
    expect(watch.later(86_400_000).see(done).act).toBeNull();
    // It runs again and fails again after they heard: the agent's.
    expect(watch.see(pull({ checks: [check('test', 'failed', { id: 'test-2' }), check('e2e', 'passed')] })).act).toEqual({ do: 'wake', again: false });
  });
  it('has the agent fix a failure that came after a Stop while checks ran', () => {
    const watch = play('merged', true);
    watch.see(pull({ checks: [check('test', 'failed'), check('e2e', 'pending')] }), { chat: 'busy' });
    watch.state = stopped(watch.state);
    // Someone runs the failed check again, and it isn't failing any more.
    watch.see(pull({ checks: [check('test', 'pending', { id: 'test-2' }), check('e2e', 'pending')] }));
    expect(watch.later(SETTLE_MS).see(pull({ checks: [check('test', 'passed', { id: 'test-2' }), check('e2e', 'failed')] })).act).toEqual({ do: 'wake', again: false });
  });
  it('is watching again once a new failure came after a Stop', () => {
    const watch = play('ready', true);
    watch.see(FAILING);
    watch.state = stopped(watch.state);
    expect(leftWithPerson(watch.state)).toBe(true);
    expect(watch.see(pull({ checks: [check('test', 'failed', { id: 'test-2' })] })).act).toEqual({ do: 'wake', again: false });
    // So the agent repeating its request finds this watch, not a new one.
    expect(leftWithPerson(watch.state)).toBe(false);
  });
  it('counts a check that ran again and failed again as news', () => {
    const watch = play('ready', true);
    watch.see(FAILING);
    const rerun = pull({ checks: [check('test', 'failed', { id: 'test-2' }), check('lint', 'passed')] });
    expect(watch.see(rerun).act).toEqual({ do: 'wake', again: false });
  });
});

describe('when the turn ends and it is still not done', () => {
  /** Checks pass, the agent is told to merge, and its turn ends with the pull request open. */
  function unmerged() {
    const watch = play('merged', false);
    watch.see(pull({ checks: [check('test', 'pending')] }));
    expect(watch.see(pull()).act).toEqual({ do: 'wake', again: false });
    // Still on its way, however quiet the chat is.
    for (let i = 0; i < 3; i++) expect(watch.later(SETTLE_MS).see(pull(), { wake: 'queued' }).act).toBeNull();
    // However long its turn takes, it's the agent's until the turn ends.
    for (let i = 0; i < 3; i++) expect(watch.later(600_000).see(pull(), { chat: 'busy' }).act).toBeNull();
    return watch;
  }
  it('asks once more, then tells the person, then stays quiet', () => {
    const watch = unmerged();
    for (const act of [{ do: 'wake', again: true }, { do: 'tell', why: 'stuck' }, null]) {
      expect(watch.see(pull()).act).toBeNull();
      expect(watch.later(SETTLE_MS - 1).see(pull()).act).toBeNull();
      expect(watch.later(1).see(pull()).act).toEqual(act);
    }
    expect(watch.later(86_400_000).see(pull()).act).toBeNull();
    expect(watch.see(pull({}, { state: 'MERGED' })).act).toEqual({ do: 'end', outcome: 'merged' });
  });
  it('waits for the person when the agent asked them, and holds it to the job once they answered', () => {
    const watch = unmerged();
    for (let i = 0; i < 3; i++) expect(watch.later(86_400_000).see(pull(), { chat: 'asked_person' }).act).toBeNull();
    expect(watch.see(pull(), { chat: 'busy' }).act).toBeNull();
    expect(watch.see(pull()).act).toBeNull();
    expect(watch.later(SETTLE_MS).see(pull()).act).toEqual({ do: 'wake', again: true });
  });
  it('counts the answer that started the watch as the first time the agent heard', () => {
    const start = (p: Pull) => { const watch = play('merged', true); watch.see(p, { chat: 'busy' }); watch.state = given(watch.state, T0); return watch; };
    const watch = start(pull());
    expect(watch.state).toMatchObject({ owed: false, wake: { deliveryId: null }, wakes: 0 });
    for (const act of [{ do: 'wake', again: true }, { do: 'tell', why: 'stuck' }]) {
      expect(watch.see(pull()).act).toBeNull();
      expect(watch.later(SETTLE_MS).see(pull()).act).toEqual(act);
    }
    // Its tests can still be running when that turn ends.
    const testing = start(FAILING);
    testing.see(FAILING, { chat: 'left_running' });
    expect(testing.later(LEFT_RUNNING_MS - 1).see(FAILING, { chat: 'left_running' }).act).toBeNull();
    // With nothing owed yet, there's nothing to have.
    const { state } = play('merged', true).see(pull({ checks: [check('test', 'pending')] }), { chat: 'busy' });
    expect(given(state, T0)).toBe(state);
  });
  it('lets work in progress finish first', () => {
    const watch = unmerged();
    watch.see(pull());
    const again = pull({ checks: [check('test', 'pending', { id: 'test-2' })] });
    expect(watch.later(SETTLE_MS).see(again).act).toBeNull();
    // It ran the checks again instead of merging. That was its first go at it.
    expect(watch.later(SETTLE_MS).see(pull()).act).toBeNull();
    expect(watch.later(SETTLE_MS).see(pull()).act).toEqual({ do: 'wake', again: true });
  });
  it('still has it when a check starts late on the same commit', () => {
    const late = pull({ checks: [check('test', 'passed'), check('labels', 'pending')] });
    // The person still owes it an answer.
    const asked = unmerged();
    asked.see(pull(), { chat: 'asked_person' });
    expect(asked.later(SETTLE_MS).see(late, { chat: 'asked_person' }).act).toBeNull();
    for (let i = 0; i < 3; i++) expect(asked.later(SETTLE_MS).see(pull(), { chat: 'asked_person' }).act).toBeNull();
    // They pressed Stop meanwhile.
    const halted = unmerged();
    halted.see(late, { chat: 'busy' });
    halted.state = stopped(halted.state);
    expect(leftWithPerson(halted.state)).toBe(true);
    expect(halted.later(SETTLE_MS).see(pull()).act).toEqual({ do: 'tell', why: 'stopped' });
  });
  it('never says the agent is stuck, or has had enough, while it’s still at it', () => {
    const watch = unmerged();
    watch.see(pull());
    expect(watch.later(SETTLE_MS).see(pull()).act).toEqual({ do: 'wake', again: true });
    watch.state = { ...watch.state, wake: null, wakes: MAX_WAKES };
    expect(watch.see(pull(), { chat: 'busy' })).toMatchObject({ act: null, state: { owed: true } });
    watch.see(pull());
    expect(watch.later(SETTLE_MS).see(pull()).act).toEqual({ do: 'tell', why: 'stuck' });
  });
  it('gives a command it left running time to finish, but not forever', () => {
    const watch = unmerged();
    watch.see(pull(), { chat: 'left_running' });
    expect(watch.later(LEFT_RUNNING_MS - 1).see(pull(), { chat: 'left_running' }).act).toBeNull();
    expect(watch.later(1).see(pull(), { chat: 'left_running' }).act).toEqual({ do: 'wake', again: true });
  });
  it('treats auto-merge as under way', () => {
    const watch = unmerged();
    expect(watch.later(SETTLE_MS).see(pull({ autoMerge: true })).act).toBeNull();
    // It normally merges within moments. When it doesn't, that's for the person to look at.
    expect(watch.later(86_400_000).see(pull({ autoMerge: true })).act).toEqual({ do: 'tell', why: 'slow', names: [] });
    expect(watch.later(86_400_000).see(pull({ autoMerge: true })).act).toBeNull();
  });
});

it('stops asking after enough messages and tells the person', () => {
  const watch = play('ready', true);
  const acts = Array.from({ length: MAX_WAKES + 2 }, (_, push) => watch.later(60_000).see(pull(FAILING.gate, { headSha: String(push).repeat(40) })).act);
  expect(acts.slice(0, MAX_WAKES)).toEqual(Array(MAX_WAKES).fill({ do: 'wake', again: false }));
  expect(acts.slice(MAX_WAKES)).toEqual(Array(2).fill({ do: 'tell', why: 'limit' }));
  // It still watches, so the person hears when it's ready.
  expect(watch.see(pull({}, PUSHED)).act).toEqual({ do: 'end', outcome: 'ready' });
});

describe('reads that fail', () => {
  const start = () => play('ready', true).see(FAILING).state;
  const fail = (state: WatchState, kind: 'signed_out' | 'missing' | 'rate_limit' | 'other', times: number, every: number) =>
    Array.from({ length: times }, (_, i) => { const result = missRead(state, kind, T0 + i * every); state = result.state; return result.act; });
  it('still says GitHub is signed out after it said it couldn’t be reached', () => {
    let state = start();
    for (let i = 0; i <= 5; i++) state = missRead(state, 'other', T0 + i * 15 * 60_000).state;
    expect(state.missed?.told).toEqual(['other']);
    expect(fail(state, 'signed_out', 3, 60_000)).toEqual([null, 'tell', null]);
  });
  it('changes nothing it knew', () => {
    const before = start();
    const { state } = missRead(before, 'other', T0);
    expect({ ...state, missed: null }).toEqual(before);
  });
  it('waits out a passing failure for an hour before saying so, once', () => {
    expect(fail(start(), 'other', 5, 20 * 60_000)).toEqual([null, null, null, 'tell', null]);
  });
  it('asks for a sign-in at once and keeps trying', () => {
    expect(fail(start(), 'signed_out', 4, 60_000)).toEqual([null, 'tell', null, null]);
  });
  it('gives up on a pull request it can no longer find, but not over one bad answer', () => {
    expect(fail(start(), 'missing', 3, 60_000)).toEqual([null, null, 'lost']);
    const { state } = missRead(missRead(start(), 'other', T0).state, 'other', T0);
    expect(fail(state, 'missing', 2, 60_000)).toEqual([null, null]);
  });
  it('backs off, and further for a rate limit', () => {
    const waits = (kind: 'other' | 'rate_limit') => {
      let state = start();
      return Array.from({ length: 7 }, () => { state = missRead(state, kind, T0).state; return (Date.parse(nextRead(state, T0)) - T0) / 60_000; });
    };
    expect(waits('other')).toEqual([1, 2, 4, 8, 15, 15, 15]);
    expect(waits('rate_limit')).toEqual([10, 10, 10, 10, 15, 15, 15]);
  });
});

it('looks less often the longer nothing changes', () => {
  const watch = play('ready', false);
  const wait = (after: number) => (Date.parse(nextRead(watch.later(after).see(pull({ checks: [check('test', 'pending')] })).state, T0 + after)) - T0 - after) / 1000;
  expect(wait(0)).toBe(30);
  const late = play('ready', false);
  late.see(pull({ checks: [check('test', 'pending')] }));
  const day = 86_400_000;
  expect((Date.parse(nextRead(late.later(day).see(pull({ checks: [check('test', 'pending')] })).state, T0 + day)) - T0 - day) / 60_000).toBe(10);
});
it('looks often again when the next check starts', () => {
  const watch = play('ready', false);
  const wait = (name: string, after: number) => { const { state } = watch.later(after).see(pull({ checks: [check(name, 'pending')] })); at += after; return Date.parse(nextRead(state, at)) - at; };
  let at = T0;
  wait('build', 0);
  expect(wait('build', 90 * 60_000)).toBe(9 * 60_000);
  expect(wait('e2e', 60_000)).toBe(30_000);
});
it('looks again right after a turn, however long nothing changed before it', () => {
  const watch = play('merged', false);
  watch.see(pull());
  const turn = 5 * 3_600_000;
  const { state } = watch.later(turn).see(pull());
  expect(Date.parse(nextRead(state, T0 + turn)) - T0 - turn).toBe(SETTLE_MS);
});

/**
 * Random orders of pushes, check results, approvals, busy chats and agents
 * that do the work, half of it or none of it. Whatever happens, what is said
 * is true when it's said, nothing loops, and nobody is left waiting.
 */
describe('in any order', () => {
  function random(seed: number) {
    let x = seed * 2654435761 >>> 0;
    return (below: number) => { x = (Math.imul(x ^ (x >>> 15), 2246822519) + 0x9e3779b9) >>> 0; return ((x ^ (x >>> 13)) >>> 0) % below; };
  }
  it.each(Array.from({ length: 400 }, (_, seed) => seed))('seed %i', seed => {
    const roll = random(seed + 1);
    const goal: WatchGoal = roll(2) ? 'merged' : 'ready';
    const fix = !!roll(2);
    let head = 0, run = 0, now = T0;
    let world = { test: 'pending' as CheckState, lint: 'pending' as CheckState, ids: { test: 0, lint: 0 }, state: 'OPEN' as Pull['state'], held: false, review: !!roll(3), recheck: false };
    const push = () => { head++; world = { ...world, test: 'pending', lint: 'pending', ids: { test: ++run, lint: ++run }, held: !roll(6) }; };
    const see = (): Pull => {
      const red = world.test === 'failed' || world.lint === 'failed';
      return pull({ checks: [check('test', world.test, { id: `t${world.ids.test}` }), check('lint', world.lint, { id: `l${world.ids.lint}` })], holds: world.held ? ['CI'] : [],
        mergeState: world.recheck ? 'UNKNOWN' : world.review ? 'BLOCKED' : red ? 'UNSTABLE' : 'CLEAN' }, { headSha: String(head).padStart(40, '0'), state: world.state, decision: world.review ? 'review_required' : null });
    };
    const green = () => world.test === 'passed' && world.lint === 'passed' && !world.held && !world.review && world.state === 'OPEN';
    let state: WatchState | null = null;
    let ended: string | null = null;
    interface Mail { head: number; key: string; at: number }
    let mail = null as Mail | null;
    let working = null as Mail | null;
    let chat = 'idle' as Facts['chat'];
    const heard = new Map<string, number>();
    const informed = new Set<string>();
    /** The commit Ri saw when it last looked. */
    let seen = -1;
    const failing = () => [world.test === 'failed' && `t${world.ids.test}`, world.lint === 'failed' && `l${world.ids.lint}`].filter(Boolean).join();
    /** The failures it showed then, and the ones there when a person pressed Stop, sent to the agent or not. */
    let shown = '', stoppedOn = '';
    let messages = 0, sent = 0, halted: string | null = null;
    /** Readings the agent asked the person about. */
    const asks = new Set<string>();
    let askedAt = 0;

    const look = () => {
      if (ended) return;
      seen = head;
      shown = failing();
      const decision = decide({ goal, fix }, state, { pull: see(), chat: chat === 'asked_person' && !(state?.wake && askedAt >= Date.parse(state.wake.at)) ? 'idle' : chat, wake: mail ? 'queued' : 'taken', now, id: `m${++sent}` });
      // A restart keeps only what was written down.
      state = JSON.parse(JSON.stringify(decision.state)) as WatchState;
      if (decision.drop) mail = null;
      if (state.owed) expect(chat === 'busy' || !!state.idleAt).toBe(true);
      const key = state.reading.key;
      // They've heard. A check that runs again after that is something new.
      if (decision.act?.do === 'tell' && decision.act.why === 'stopped') stoppedOn = '';
      if (decision.act?.do === 'end') {
        ended = decision.act.outcome;
        if (ended === 'ready') expect(green() && !world.recheck).toBe(true);
        if (ended === 'merged') expect(world.state).toBe('MERGED');
        mail = null;
      } else if (decision.act?.do === 'tell' && decision.act.why === 'slow') {
        // Only while GitHub really isn't done.
        expect(world.recheck || world.test === 'pending' || world.lint === 'pending').toBe(true);
      } else if (decision.act?.do === 'tell') {
        expect(informed.has(key)).toBe(false);
        informed.add(key);
      } else if (decision.act?.do === 'wake') {
        expect(mail).toBeNull();
        if (state.reading.stage === 'ready') { expect(green() && !world.recheck).toBe(true); expect(goal).toBe('merged'); }
        else expect(fix).toBe(true);
        // Nobody is started again on what a person stopped.
        expect(key).not.toBe(halted);
        if (state.reading.stage === 'failed') expect(`${head} ${failing()}`).not.toBe(stoppedOn);
        mail = { head, key, at: now };
      }
    };
    const deliver = () => {
      if (!mail) return;
      // It goes now or not at all, so what it says was read moments ago.
      if (chat === 'busy' || now - mail.at > FRESH_MS) { state = withdraw(state!, false); mail = null; return; }
      expect(mail.head).toBe(seen);
      expect(mail.key).toBe(state!.reading.key);
      heard.set(mail.key, (heard.get(mail.key) ?? 0) + 1);
      messages++;
      working = mail; mail = null; chat = 'busy';
    };
    const finishTurn = () => {
      if (chat !== 'busy') { chat = 'busy'; return; }
      if (working && roll(3) === 0) { if (working.key.startsWith('ready')) { if (green()) world.state = 'MERGED'; } else push(); }
      // A message still on its way isn't the watch's any more, so the delivery takes it back.
      if (state && !roll(6)) { if (shown) stoppedOn = `${seen} ${shown}`; state = stopped(state); halted = state.stopped ?? halted; if (!state.wake) mail = null; }
      chat = working && !roll(6) ? 'asked_person' : roll(6) ? 'idle' : 'left_running';
      if (working && chat === 'asked_person') { asks.add(working.key); askedAt = now; }
      working = null;
    };
    const steps = [
      () => push(),
      () => { if (world.test === 'pending' && !world.held) world.test = roll(3) ? 'passed' : 'failed'; },
      () => { if (world.lint === 'pending' && !world.held) world.lint = roll(3) ? 'passed' : 'failed'; },
      () => { world.test = 'pending'; world.ids.test = ++run; },
      () => { world.held = false; },
      () => { world.review = !roll(4); },
      // The base branch moves, and GitHub takes a moment to say whether this still merges.
      () => { world.recheck = !world.recheck; },
      look, look, deliver, deliver, finishTurn, finishTurn,
    ];
    for (let i = 0; i < 80 && !ended; i++) { now += roll(12) ? roll(4) * 45_000 : SLOW_MS; steps[roll(steps.length)](); }

    // Then the world stands still, and the watch has to come to rest.
    world.recheck = false;
    if (world.test === 'pending') world.test = 'passed';
    if (world.lint === 'pending') world.lint = roll(2) ? 'passed' : 'failed';
    for (let i = 0; i < 12 * MAX_WAKES && !ended; i++) { now += SETTLE_MS; look(); deliver(); if (chat === 'busy') { chat = 'idle'; working = null; } }
    const settled = state as WatchState | null;
    if (!ended) {
      expect(mail).toBeNull();
      // Nobody is left waiting: Ri or the agent really told the person where it stands, whatever the watch wrote down.
      expect([...informed, ...asks]).toContain(settled!.reading.key);
    }
    expect(Math.max(0, ...heard.values())).toBeLessThanOrEqual(MAX_ASKS);
    expect(messages).toBeLessThanOrEqual(MAX_WAKES);
  });
});
