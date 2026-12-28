import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AGENT_ACTIVE_MS, askPerson, assertAgentMayRead, browserControl, dismissBrowserRequest, endAgentTurns, forgetChat, handBackBrowser, HOLD_IDLE_MS,
  personInput, PERSON_QUIET_MS, setBrowserHandBack, STEP_LIMIT_MS, TAKE_OVER_MS, takeBrowser, TURN_WAIT_MS, untilTaken, watchBrowserControl, withAgentTurn,
  type AgentTurn, type BrowserCaller,
} from './control';

vi.mock('./config', async (original) => ({ ...await original<typeof import('./config')>(), isBrowserEnabled: () => true }));

const planning: BrowserCaller = { chat: 'chat-1', name: 'Planning' };
const research: BrowserCaller = { chat: 'chat-2', name: 'Research' };
const told = vi.fn();
let profile = '';
let count = 0;

/** A step that's still running, and how to finish it. */
function longStep(caller = planning) {
  let finish!: (value: string) => void;
  let turn!: AgentTurn;
  const work = new Promise<string>(resolve => { finish = resolve; });
  const result = withAgentTurn(profile, caller, (t) => { turn = t; return work; });
  return { result, finish, turn: () => turn };
}
const settle = () => vi.advanceTimersByTimeAsync(0);

beforeEach(() => {
  vi.useFakeTimers({ now: new Date('2026-12-21T09:00:00Z') });
  profile = `test-${++count}`;
  told.mockClear();
  setBrowserHandBack(told);
});
afterEach(() => { vi.useRealTimers(); });

describe('sharing a page', () => {
  it('lets the person click and type while no agent is using it', () => {
    expect(browserControl(profile)).toEqual({ state: 'free', name: null, reason: null, requestId: null, waiting: false });
    expect(personInput(profile)).toBe(true);
    expect(browserControl(profile).state).toBe('free');
  });

  it('makes the person a watcher while an agent works, between its steps too', async () => {
    const step = longStep();
    await settle();
    expect(browserControl(profile)).toMatchObject({ state: 'agent', name: 'Planning' });
    expect(personInput(profile)).toBe(false);
    step.finish('done');
    await expect(step.result).resolves.toBe('done');
    // It's thinking about its next step.
    expect(browserControl(profile).state).toBe('agent');
    expect(personInput(profile)).toBe(false);
    await vi.advanceTimersByTimeAsync(AGENT_ACTIVE_MS + 10);
    expect(browserControl(profile).state).toBe('free');
    expect(personInput(profile)).toBe(true);
  });

  it('runs agent calls one at a time, in order', async () => {
    const order: string[] = [];
    const first = longStep();
    const second = withAgentTurn(profile, research, async () => { order.push('second'); });
    await settle();
    expect(order).toEqual([]);
    order.push('first');
    first.finish('');
    await Promise.all([first.result, second]);
    expect(order).toEqual(['first', 'second']);
  });

  it('waits for someone clicking around to pause', async () => {
    personInput(profile);
    const ran = vi.fn(async () => 'ok');
    const result = withAgentTurn(profile, planning, ran);
    await vi.advanceTimersByTimeAsync(PERSON_QUIET_MS - 1_000);
    expect(ran).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1_500);
    await expect(result).resolves.toBe('ok');
  });

  it('leaves the page to someone who keeps going, and comes back when they stop', async () => {
    personInput(profile);
    const result = withAgentTurn(profile, planning, async () => 'ok');
    const refused = expect(result).rejects.toMatchObject({ code: 'conflict', message: expect.stringContaining('A person is using') });
    for (let passed = 0; passed < TURN_WAIT_MS; passed += 2_000) { personInput(profile); await vi.advanceTimersByTimeAsync(2_000); }
    await refused;
    expect(browserControl(profile)).toMatchObject({ state: 'person', name: 'Planning', waiting: true });
    await vi.advanceTimersByTimeAsync(HOLD_IDLE_MS + 10);
    expect(browserControl(profile).state).toBe('free');
    expect(told).toHaveBeenCalledExactlyOnceWith('chat-1', 'idle', null);
  });
});

describe('taking over', () => {
  it('stops the running step at its next safe point and says how far it got', async () => {
    const step = longStep();
    await settle();
    const waited = withAgentTurn(profile, research, async () => 'never');
    const refused = expect(waited).rejects.toMatchObject({ code: 'conflict' });
    takeBrowser(profile);
    expect(browserControl(profile).state).toBe('taking');
    expect(step.turn().signal.aborted).toBe(true);
    const race = untilTaken(step.turn(), new Promise(() => {}), '2 of 5 steps ran first.');
    await expect(race).rejects.toMatchObject({ code: 'conflict', message: 'A person took over the browser. 2 of 5 steps ran first.' });
    step.finish('stopped');
    await step.result;
    await refused;
    expect(browserControl(profile)).toMatchObject({ state: 'person', waiting: true });
  });

  it('keeps agents from reading or acting until it is handed back, then tells the ones that tried', async () => {
    takeBrowser(profile);
    expect(browserControl(profile)).toMatchObject({ state: 'person', waiting: false });
    expect(() => assertAgentMayRead(profile, planning)).toThrow('A person is using this browser');
    await expect(withAgentTurn(profile, research, async () => 'no')).rejects.toMatchObject({ code: 'conflict' });
    handBackBrowser(profile, null);
    expect(told.mock.calls).toEqual([['chat-1', 'done', null], ['chat-2', 'done', null]]);
    expect(browserControl(profile).state).toBe('free');
    expect(() => assertAgentMayRead(profile, planning)).not.toThrow();
    await expect(withAgentTurn(profile, planning, async () => 'yes')).resolves.toBe('yes');
  });

  it('ends by itself when they walk away, and not while they carry on', async () => {
    takeBrowser(profile);
    await vi.advanceTimersByTimeAsync(HOLD_IDLE_MS - 1_000);
    personInput(profile);
    await vi.advanceTimersByTimeAsync(HOLD_IDLE_MS - 1_000);
    expect(browserControl(profile).state).toBe('person');
    await vi.advanceTimersByTimeAsync(2_000);
    expect(browserControl(profile).state).toBe('free');
  });

  it('gives it back after the computer slept through the whole wait', async () => {
    takeBrowser(profile);
    await expect(withAgentTurn(profile, planning, async () => 'no')).rejects.toMatchObject({ code: 'conflict' });
    // Clocks move on while it sleeps. Timers don't.
    vi.setSystemTime(Date.now() + 3 * HOLD_IDLE_MS);
    await expect(withAgentTurn(profile, research, async () => 'no')).rejects.toMatchObject({ code: 'conflict' });
    await vi.advanceTimersByTimeAsync(10);
    expect(browserControl(profile).state).toBe('free');
    expect(told.mock.calls.map(([chat, how]) => [chat, how])).toEqual([['chat-1', 'idle'], ['chat-2', 'idle']]);
  });

  it('doesn\'t wait forever for a step that never ends', async () => {
    const stuck = longStep();
    const refused = expect(stuck.result).rejects.toMatchObject({ message: expect.stringContaining('A person took over the browser. A step was still running') });
    await settle();
    takeBrowser(profile);
    await vi.advanceTimersByTimeAsync(TAKE_OVER_MS - 100);
    expect(browserControl(profile).state).toBe('taking');
    expect(stuck.turn().over.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(200);
    await refused;
    // The page is theirs now, so what's left of the step can't type into it.
    expect(stuck.turn().over.aborted).toBe(true);
    expect(browserControl(profile)).toMatchObject({ state: 'person', waiting: true });
    handBackBrowser(profile, null);
    expect(told.mock.calls).toEqual([['chat-1', 'done', null]]);
  });

  it('goes to the agent they write to', async () => {
    takeBrowser(profile);
    const before = Date.now() - 1;
    await expect(withAgentTurn(profile, { ...planning, lastMessageAt: () => before }, async () => 'no')).rejects.toMatchObject({ code: 'conflict' });
    await expect(withAgentTurn(profile, research, async () => 'no')).rejects.toMatchObject({ code: 'conflict' });
    await vi.advanceTimersByTimeAsync(1_000);
    const written = Date.now();
    await expect(withAgentTurn(profile, { ...planning, lastMessageAt: () => written }, async () => 'yes')).resolves.toBe('yes');
    // It's already back at work, so only the other one needs telling.
    expect(told.mock.calls).toEqual([['chat-2', 'done', null]]);
  });
});

describe('asking the person in', () => {
  const request = { id: 'event-1', chat: 'chat-1', name: 'Planning', reason: 'Sign in to Northwind' };

  it('waits for them, keeps what they do private, and tells the chat when they hand it back', async () => {
    askPerson(profile, request);
    expect(browserControl(profile)).toEqual({ state: 'asked', name: 'Planning', reason: 'Sign in to Northwind', requestId: 'event-1', waiting: true });
    expect(personInput(profile)).toBe(true);
    expect(browserControl(profile)).toMatchObject({ state: 'person', name: 'Planning', waiting: true });
    expect(() => assertAgentMayRead(profile, research)).toThrow();
    handBackBrowser(profile, request.id);
    expect(told.mock.calls).toEqual([['chat-2', 'done', null], ['chat-1', 'done', request]]);
    expect(browserControl(profile).state).toBe('free');
  });

  it('stays open when they wander off, since stopping isn\'t finishing', async () => {
    askPerson(profile, request);
    personInput(profile);
    await vi.advanceTimersByTimeAsync(HOLD_IDLE_MS + 10);
    expect(browserControl(profile)).toMatchObject({ state: 'asked', reason: 'Sign in to Northwind' });
    expect(told).not.toHaveBeenCalled();
  });

  it('comes back to what another chat asked for once this one is done, and wakes only the one that is', async () => {
    const other = { id: 'event-2', chat: 'chat-2', name: 'Planning', reason: 'Approve the invoice' };
    askPerson(profile, request);
    askPerson(profile, other);
    expect(browserControl(profile)).toMatchObject({ state: 'asked', reason: 'Approve the invoice', requestId: 'event-2' });
    personInput(profile);
    handBackBrowser(profile, 'event-2');
    expect(told.mock.calls).toEqual([['chat-2', 'done', other]]);
    expect(browserControl(profile)).toMatchObject({ state: 'asked', reason: 'Sign in to Northwind', requestId: 'event-1' });
    // Pressed again before the view caught up. That was about the one before.
    handBackBrowser(profile, 'event-2');
    dismissBrowserRequest(profile, 'event-2');
    // The other chat goes on meanwhile, and this one still waits for them.
    await withAgentTurn(profile, research, async () => {});
    await vi.advanceTimersByTimeAsync(AGENT_ACTIVE_MS + 10);
    expect(browserControl(profile)).toMatchObject({ state: 'asked', requestId: 'event-1' });
    askPerson(profile, { ...request, id: 'event-3', reason: 'Sign in to Northwind again' });
    dismissBrowserRequest(profile, 'event-3');
    expect(browserControl(profile).state).toBe('free');
    expect(told).toHaveBeenCalledOnce();
  });

  it('keeps what one chat asked for when they write to another', async () => {
    askPerson(profile, request);
    personInput(profile);
    await vi.advanceTimersByTimeAsync(10);
    await withAgentTurn(profile, { ...research, lastMessageAt: () => Date.now() }, async () => {});
    expect(told).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(AGENT_ACTIVE_MS + 10);
    expect(browserControl(profile)).toMatchObject({ state: 'asked', requestId: 'event-1' });
  });

  it('forgets what a chat asked for once it\'s archived', async () => {
    askPerson(profile, { ...request, id: 'event-2', chat: 'chat-2' });
    askPerson(profile, request);
    forgetChat('chat-1');
    expect(browserControl(profile)).toMatchObject({ state: 'asked', requestId: 'event-2' });
    forgetChat('chat-2');
    expect(browserControl(profile).state).toBe('free');
    expect(told).not.toHaveBeenCalled();
  });

  it('is over once the asking chat is back at work, or they say no', async () => {
    askPerson(profile, request);
    await withAgentTurn(profile, planning, async () => {});
    expect(browserControl(profile).state).toBe('agent');
    await vi.advanceTimersByTimeAsync(AGENT_ACTIVE_MS + 10);
    expect(browserControl(profile).state).toBe('free');
    askPerson(profile, request);
    dismissBrowserRequest(profile, request.id);
    expect(browserControl(profile).state).toBe('free');
    expect(told).not.toHaveBeenCalled();
  });
});

describe('keeping it moving', () => {
  it('gives up on a step stuck ahead of it without letting others past', async () => {
    const stuck = longStep();
    const waiting = withAgentTurn(profile, research, async () => 'no');
    const refused = expect(waiting).rejects.toMatchObject({ message: expect.stringContaining('still busy') });
    await vi.advanceTimersByTimeAsync(TURN_WAIT_MS + 10);
    await refused;
    const third = vi.fn(async () => 'yes');
    const next = withAgentTurn(profile, research, third);
    await settle();
    expect(third).not.toHaveBeenCalled();
    stuck.finish('');
    await stuck.result;
    await expect(next).resolves.toBe('yes');
  });

  it('starts clean after the browser is closed, and tells a running step that\'s why', async () => {
    const stuck = longStep();
    const ended = expect(stuck.result).rejects.toMatchObject({ code: 'conflict', message: 'The browser was closed.' });
    await settle();
    endAgentTurns(profile);
    expect(stuck.turn().signal.aborted).toBe(true);
    await ended;
    await expect(withAgentTurn(profile, research, async () => 'yes')).resolves.toBe('yes');
    // Nobody took it, so nobody hands it back, and no chat is left waiting for that.
    expect(browserControl(profile).waiting).toBe(false);
    expect(told).not.toHaveBeenCalled();
  });

  it('leaves a step on a frozen page behind, so everyone else can go on', async () => {
    const frozen = longStep();
    const left = expect(frozen.result).rejects.toMatchObject({ message: expect.stringContaining('didn\'t finish in 10 minutes') });
    await vi.advanceTimersByTimeAsync(STEP_LIMIT_MS + 10);
    await left;
    // If it ever comes back to life, it stops there.
    expect(frozen.turn().over.aborted).toBe(true);
    await expect(withAgentTurn(profile, research, async () => 'yes')).resolves.toBe('yes');
  });

  it('lets go of a step whose call was cancelled, and never starts one cancelled while it waited', async () => {
    const [stopped, waiting] = [new AbortController(), new AbortController()];
    const step = longStep({ ...planning, signal: stopped.signal });
    const work = vi.fn(async () => 'no');
    const queued = expect(withAgentTurn(profile, { ...research, signal: waiting.signal }, work)).rejects.toMatchObject({ message: 'The call was cancelled.' });
    const left = expect(step.result).rejects.toMatchObject({ message: 'The call was cancelled.' });
    await settle();
    waiting.abort();
    stopped.abort();
    await Promise.all([left, queued]);
    expect(step.turn().over.aborted).toBe(true);
    expect(work).not.toHaveBeenCalled();
    await expect(withAgentTurn(profile, research, async () => 'yes')).resolves.toBe('yes');
  });

  it('gets the page ready before a step, and says when anything changes', async () => {
    const order: string[] = [];
    const changed = vi.fn();
    const stop = watchBrowserControl(profile, { changed, prepare: async () => { order.push('ready'); } });
    await withAgentTurn(profile, planning, async () => { order.push('step'); });
    expect(order).toEqual(['ready', 'step']);
    changed.mockClear();
    await vi.advanceTimersByTimeAsync(AGENT_ACTIVE_MS + 10);
    expect(changed).toHaveBeenCalled();
    stop();
    changed.mockClear();
    takeBrowser(profile);
    expect(changed).not.toHaveBeenCalled();
  });
});
