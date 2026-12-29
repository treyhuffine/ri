import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AGENT_ACTIVE_MS, agentIsRunning, askPerson, assertAgentMayRead, beforeAgentUses, dismissRequest, endAgentTurns, forgetChat, forgetTab, handBackTab, HOLD_IDLE_MS,
  personHolds, personInput, PERSON_QUIET_MS, setBrowserHandBack, STEP_LIMIT_MS, tabControl, tabIsNow, TAKE_OVER_MS, takeAlong, takeTab, TURN_WAIT_MS, untilTaken, watchTabControl, withAgentTurn,
  type AgentTurn, type BrowserCaller, type TabRef,
} from './control';

vi.mock('./config', async (original) => ({ ...await original<typeof import('./config')>(), isBrowserEnabled: () => true }));

const planning: BrowserCaller = { chat: 'chat-1', name: 'Planning' };
const research: BrowserCaller = { chat: 'chat-2', name: 'Research' };
const told = vi.fn();
/** Which tab each of those was about. */
const where: string[] = [];
let profile = '';
/** The tab everyone is at, and another beside it. */
let tab: TabRef;
let beside: TabRef;
let count = 0;

const step = <T>(caller: BrowserCaller, work: (turn: AgentTurn) => Promise<T>, where = tab) => withAgentTurn(profile, caller, async () => ({ tab: where }), work);

/** A step that's still running, and how to finish it. */
function longStep(caller = planning, where = tab) {
  let finish!: (value: string) => void;
  let turn!: AgentTurn;
  const work = new Promise<string>(resolve => { finish = resolve; });
  const result = step(caller, (t) => { turn = t; return work; }, where);
  return { result, finish, turn: () => turn };
}
const settle = () => vi.advanceTimersByTimeAsync(0);

beforeEach(() => {
  vi.useFakeTimers({ now: new Date('2026-12-21T09:00:00Z') });
  profile = `test-${++count}`;
  tab = { profile, id: 'tab-1' };
  beside = { profile, id: 'tab-2' };
  told.mockClear();
  where.length = 0;
  setBrowserHandBack((chat, how, request, { id }) => { told(chat, how, request); where.push(id); });
});
afterEach(() => { vi.useRealTimers(); });

describe('sharing a page', () => {
  it('lets the person click and type while no agent is using it', () => {
    expect(tabControl(tab)).toEqual({ state: 'free', name: null, reason: null, requestId: null, waiting: false });
    expect(personInput(tab)).toBe(true);
    expect(tabControl(tab).state).toBe('free');
  });

  it('makes the person a watcher while an agent works, between its steps too', async () => {
    const running = longStep();
    await settle();
    expect(tabControl(tab)).toMatchObject({ state: 'agent', name: 'Planning' });
    expect(personInput(tab)).toBe(false);
    running.finish('done');
    await expect(running.result).resolves.toBe('done');
    // It's thinking about its next step.
    expect(tabControl(tab).state).toBe('agent');
    expect(personInput(tab)).toBe(false);
    await vi.advanceTimersByTimeAsync(AGENT_ACTIVE_MS + 10);
    expect(tabControl(tab).state).toBe('free');
    expect(personInput(tab)).toBe(true);
  });

  it('runs agent calls one at a time, in order', async () => {
    const order: string[] = [];
    const first = longStep();
    const second = step(research, async () => { order.push('second'); });
    await settle();
    expect(order).toEqual([]);
    order.push('first');
    first.finish('');
    await Promise.all([first.result, second]);
    expect(order).toEqual(['first', 'second']);
  });

  it('waits for someone clicking around to pause', async () => {
    personInput(tab);
    const ran = vi.fn(async () => 'ok');
    const result = step(planning, ran);
    await vi.advanceTimersByTimeAsync(PERSON_QUIET_MS - 1_000);
    expect(ran).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1_500);
    await expect(result).resolves.toBe('ok');
  });

  it('leaves the page to someone who keeps going, and comes back when they stop', async () => {
    personInput(tab);
    const result = step(planning, async () => 'ok');
    const refused = expect(result).rejects.toMatchObject({ code: 'conflict', message: expect.stringContaining('A person is using') });
    for (let passed = 0; passed < TURN_WAIT_MS; passed += 2_000) { personInput(tab); await vi.advanceTimersByTimeAsync(2_000); }
    await refused;
    expect(tabControl(tab)).toMatchObject({ state: 'person', name: 'Planning', waiting: true });
    await vi.advanceTimersByTimeAsync(HOLD_IDLE_MS + 10);
    expect(tabControl(tab).state).toBe('free');
    expect(told).toHaveBeenCalledExactlyOnceWith('chat-1', 'idle', null);
  });
});

describe('taking over', () => {
  it('stops the running step at its next safe point and says how far it got', async () => {
    const running = longStep();
    await settle();
    const waited = step(research, async () => 'never');
    const refused = expect(waited).rejects.toMatchObject({ code: 'conflict' });
    takeTab(tab);
    expect(tabControl(tab).state).toBe('taking');
    expect(running.turn().signal.aborted).toBe(true);
    const race = untilTaken(running.turn(), new Promise(() => {}), '2 of 5 steps ran first.');
    await expect(race).rejects.toMatchObject({ code: 'conflict', message: 'A person took over this tab. 2 of 5 steps ran first.' });
    running.finish('stopped');
    await running.result;
    await refused;
    expect(tabControl(tab)).toMatchObject({ state: 'person', waiting: true });
  });

  it('keeps agents from reading or acting until it is handed back, then tells the ones that tried', async () => {
    takeTab(tab);
    expect(tabControl(tab)).toMatchObject({ state: 'person', waiting: false });
    expect(() => assertAgentMayRead(tab, planning)).toThrow('A person is using this tab');
    await expect(step(research, async () => 'no')).rejects.toMatchObject({ code: 'conflict' });
    handBackTab(tab, null);
    expect(told.mock.calls).toEqual([['chat-1', 'done', null], ['chat-2', 'done', null]]);
    expect(tabControl(tab).state).toBe('free');
    expect(() => assertAgentMayRead(tab, planning)).not.toThrow();
    await expect(step(planning, async () => 'yes')).resolves.toBe('yes');
  });

  it('ends by itself when they walk away, and not while they carry on', async () => {
    takeTab(tab);
    await vi.advanceTimersByTimeAsync(HOLD_IDLE_MS - 1_000);
    personInput(tab);
    await vi.advanceTimersByTimeAsync(HOLD_IDLE_MS - 1_000);
    expect(tabControl(tab).state).toBe('person');
    await vi.advanceTimersByTimeAsync(2_000);
    expect(tabControl(tab).state).toBe('free');
  });

  it('gives it back after the computer slept through the whole wait', async () => {
    takeTab(tab);
    await expect(step(planning, async () => 'no')).rejects.toMatchObject({ code: 'conflict' });
    // Clocks move on while it sleeps. Timers don't.
    vi.setSystemTime(Date.now() + 3 * HOLD_IDLE_MS);
    await expect(step(research, async () => 'no')).rejects.toMatchObject({ code: 'conflict' });
    await vi.advanceTimersByTimeAsync(10);
    expect(tabControl(tab).state).toBe('free');
    expect(told.mock.calls.map(([chat, how]) => [chat, how])).toEqual([['chat-1', 'idle'], ['chat-2', 'idle']]);
  });

  it('doesn\'t wait forever for a step that never ends', async () => {
    const stuck = longStep();
    const refused = expect(stuck.result).rejects.toMatchObject({ message: expect.stringContaining('A person took over this tab. A step was still running') });
    await settle();
    takeTab(tab);
    await vi.advanceTimersByTimeAsync(TAKE_OVER_MS - 100);
    expect(tabControl(tab).state).toBe('taking');
    expect(stuck.turn().over.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(200);
    await refused;
    // The page is theirs now, so what's left of the step can't type into it.
    expect(stuck.turn().over.aborted).toBe(true);
    expect(tabControl(tab)).toMatchObject({ state: 'person', waiting: true });
    handBackTab(tab, null);
    expect(told.mock.calls).toEqual([['chat-1', 'done', null]]);
  });

  it('goes to the agent they write to', async () => {
    takeTab(tab);
    const before = Date.now() - 1;
    await expect(step({ ...planning, lastMessageAt: () => before }, async () => 'no')).rejects.toMatchObject({ code: 'conflict' });
    await expect(step(research, async () => 'no')).rejects.toMatchObject({ code: 'conflict' });
    await vi.advanceTimersByTimeAsync(1_000);
    const written = Date.now();
    await expect(step({ ...planning, lastMessageAt: () => written }, async () => 'yes')).resolves.toBe('yes');
    // It's already back at work, so only the other one needs telling.
    expect(told.mock.calls).toEqual([['chat-2', 'done', null]]);
  });
});

describe('asking the person in', () => {
  const request = { id: 'event-1', chat: 'chat-1', name: 'Planning', reason: 'Sign in to Northwind' };

  it('waits for them, keeps what they do private, and tells the chat when they hand it back', async () => {
    askPerson(tab, request);
    expect(tabControl(tab)).toEqual({ state: 'asked', name: 'Planning', reason: 'Sign in to Northwind', requestId: 'event-1', waiting: true });
    expect(personInput(tab)).toBe(true);
    expect(tabControl(tab)).toMatchObject({ state: 'person', name: 'Planning', waiting: true });
    expect(() => assertAgentMayRead(tab, research)).toThrow();
    handBackTab(tab, request.id);
    expect(told.mock.calls).toEqual([['chat-2', 'done', null], ['chat-1', 'done', request]]);
    expect(tabControl(tab).state).toBe('free');
  });

  it('stays open when they wander off, since stopping isn\'t finishing', async () => {
    askPerson(tab, request);
    personInput(tab);
    await vi.advanceTimersByTimeAsync(HOLD_IDLE_MS + 10);
    expect(tabControl(tab)).toMatchObject({ state: 'asked', reason: 'Sign in to Northwind' });
    expect(told).not.toHaveBeenCalled();
  });

  it('comes back to what another chat asked for once this one is done, and wakes only the one that is', async () => {
    const other = { id: 'event-2', chat: 'chat-2', name: 'Planning', reason: 'Approve the invoice' };
    askPerson(tab, request);
    askPerson(tab, other);
    expect(tabControl(tab)).toMatchObject({ state: 'asked', reason: 'Approve the invoice', requestId: 'event-2' });
    personInput(tab);
    handBackTab(tab, 'event-2');
    expect(told.mock.calls).toEqual([['chat-2', 'done', other]]);
    expect(tabControl(tab)).toMatchObject({ state: 'asked', reason: 'Sign in to Northwind', requestId: 'event-1' });
    // Pressed again before the view caught up. That was about the one before.
    handBackTab(tab, 'event-2');
    dismissRequest('event-2');
    // The other chat goes on meanwhile, and this one still waits for them.
    await step(research, async () => {});
    await vi.advanceTimersByTimeAsync(AGENT_ACTIVE_MS + 10);
    expect(tabControl(tab)).toMatchObject({ state: 'asked', requestId: 'event-1' });
    askPerson(tab, { ...request, id: 'event-3', reason: 'Sign in to Northwind again' });
    dismissRequest('event-3');
    expect(tabControl(tab).state).toBe('free');
    expect(told).toHaveBeenCalledOnce();
  });

  it('stays theirs when they write to a chat that has nothing to do with it', async () => {
    const wrote = { ...research, lastMessageAt: () => Date.now() };
    const look = () => assertAgentMayRead(tab, wrote);
    // Halfway through a sign-in one chat asked for.
    askPerson(tab, request);
    personInput(tab);
    await vi.advanceTimersByTimeAsync(10);
    expect(look).toThrow('A person is using this tab');
    await expect(step(wrote, async () => {})).rejects.toThrow('A person is using this tab');
    expect(tabControl(tab)).toMatchObject({ state: 'person', requestId: 'event-1' });
    // It heard it has to wait, so writing to it now is about this tab. What the other one asked for is still to do.
    await vi.advanceTimersByTimeAsync(10);
    expect(look).not.toThrow();
    expect(tabControl(tab)).toMatchObject({ state: 'asked', requestId: 'event-1' });
    dismissRequest(request.id);

    // The same for a tab they took over from a chat.
    await step(planning, async () => {}, beside);
    takeTab(beside);
    await vi.advanceTimersByTimeAsync(10);
    expect(() => assertAgentMayRead(beside, wrote)).toThrow('A person is using this tab');
    expect(() => assertAgentMayRead(beside, { ...planning, lastMessageAt: () => Date.now() })).not.toThrow();
    expect(personHolds(beside)).toBe(false);
  });

  it('still knows whose it was when the tab they took it in is closed', async () => {
    await step(planning, async () => {});
    takeTab(tab);
    takeAlong(tab, beside);
    forgetTab(tab);
    await vi.advanceTimersByTimeAsync(10);
    const wrote = { lastMessageAt: () => Date.now() };
    expect(() => assertAgentMayRead(beside, { ...research, ...wrote })).toThrow('A person is using this tab');
    expect(() => assertAgentMayRead(beside, { ...planning, ...wrote })).not.toThrow();
  });

  it('forgets what a chat asked for once it\'s archived', async () => {
    askPerson(tab, { ...request, id: 'event-2', chat: 'chat-2' });
    askPerson(tab, request);
    forgetChat('chat-1');
    expect(tabControl(tab)).toMatchObject({ state: 'asked', requestId: 'event-2' });
    forgetChat('chat-2');
    expect(tabControl(tab).state).toBe('free');
    expect(told).not.toHaveBeenCalled();
  });

  it('is over once the asking chat is back at work, or they say no', async () => {
    askPerson(tab, request);
    await step(planning, async () => {});
    expect(tabControl(tab).state).toBe('agent');
    await vi.advanceTimersByTimeAsync(AGENT_ACTIVE_MS + 10);
    expect(tabControl(tab).state).toBe('free');
    askPerson(tab, request);
    dismissRequest(request.id);
    expect(tabControl(tab).state).toBe('free');
    expect(told).not.toHaveBeenCalled();
  });
});

describe('keeping it moving', () => {
  it('gives up on a step stuck ahead of it without letting others past', async () => {
    const stuck = longStep();
    const waiting = step(research, async () => 'no');
    const refused = expect(waiting).rejects.toMatchObject({ message: expect.stringContaining('still busy') });
    await vi.advanceTimersByTimeAsync(TURN_WAIT_MS + 10);
    await refused;
    const third = vi.fn(async () => 'yes');
    const next = step(research, third);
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
    await expect(step(research, async () => 'yes')).resolves.toBe('yes');
    // Nobody took it, so nobody hands it back, and no chat is left waiting for that.
    expect(tabControl(tab).waiting).toBe(false);
    expect(told).not.toHaveBeenCalled();
  });

  it('doesn\'t open the browser again for a call that was waiting when it was closed', async () => {
    const stuck = longStep();
    const pick = vi.fn(async () => ({ tab }));
    const waiting = expect(withAgentTurn(profile, planning, pick, async () => {})).rejects.toMatchObject({ code: 'conflict', message: 'The browser was closed.' });
    const ended = expect(stuck.result).rejects.toThrow('The browser was closed.');
    await settle();
    endAgentTurns(profile);
    await Promise.all([ended, waiting]);
    expect(pick).not.toHaveBeenCalled();
  });

  it('doesn\'t either for one that was waiting behind another chat in the same tab', async () => {
    const stuck = longStep();
    const work = vi.fn(async () => {});
    const refused = [expect(stuck.result).rejects.toThrow('The browser was closed.'), expect(step(research, work)).rejects.toThrow('The browser was closed.')];
    await settle();
    endAgentTurns(profile);
    await Promise.all(refused);
    expect(work).not.toHaveBeenCalled();
    await expect(step(research, async () => 'yes')).resolves.toBe('yes');
  });

  it('leaves a step on a frozen page behind, so everyone else can go on', async () => {
    const frozen = longStep();
    const left = expect(frozen.result).rejects.toMatchObject({ message: expect.stringContaining('didn\'t finish in 10 minutes') });
    await vi.advanceTimersByTimeAsync(STEP_LIMIT_MS + 10);
    await left;
    // If it ever comes back to life, it stops there.
    expect(frozen.turn().over.aborted).toBe(true);
    await expect(step(research, async () => 'yes')).resolves.toBe('yes');
  });

  it('lets go of a step whose call was cancelled, and never starts one cancelled while it waited', async () => {
    const [stopped, waiting] = [new AbortController(), new AbortController()];
    const running = longStep({ ...planning, signal: stopped.signal });
    const work = vi.fn(async () => 'no');
    const queued = expect(step({ ...research, signal: waiting.signal }, work)).rejects.toMatchObject({ message: 'The call was cancelled.' });
    const left = expect(running.result).rejects.toMatchObject({ message: 'The call was cancelled.' });
    await settle();
    waiting.abort();
    stopped.abort();
    await Promise.all([left, queued]);
    expect(running.turn().over.aborted).toBe(true);
    expect(work).not.toHaveBeenCalled();
    await expect(step(research, async () => 'yes')).resolves.toBe('yes');
  });

  it('gets the page ready before a step, and says when anything changes', async () => {
    const order: string[] = [];
    const changed = vi.fn();
    const stop = watchTabControl(profile, changed);
    const leave = beforeAgentUses(tab, async () => { order.push('ready'); });
    await step(planning, async () => { order.push('step'); });
    expect(order).toEqual(['ready', 'step']);
    changed.mockClear();
    await vi.advanceTimersByTimeAsync(AGENT_ACTIVE_MS + 10);
    expect(changed).toHaveBeenCalled();
    stop();
    leave();
    changed.mockClear();
    takeTab(tab);
    expect(changed).not.toHaveBeenCalled();
  });
});

describe('more than one tab', () => {
  const request = { id: 'event-1', chat: 'chat-1', name: 'Planning', reason: 'Sign in to Northwind' };

  it('lets chats work at once in tabs of their own, while the person uses a third', async () => {
    const [first, second] = [longStep(planning), longStep(research, beside)];
    await settle();
    expect([agentIsRunning(tab), agentIsRunning(beside)]).toEqual([true, true]);
    const third = { profile, id: 'tab-3' };
    expect(personInput(third)).toBe(true);
    expect(personInput(tab)).toBe(false);
    second.finish('second');
    await expect(second.result).resolves.toBe('second');
    expect(agentIsRunning(tab)).toBe(true);
    first.finish('first');
    await first.result;
  });

  it('takes over one, and leaves an agent to its others', async () => {
    const other = longStep(research, beside);
    await settle();
    takeTab(tab);
    expect(tabControl(beside).state).toBe('agent');
    expect(other.turn().signal.aborted).toBe(false);
    other.finish('');
    await other.result;
    await expect(step(planning, async () => 'no')).rejects.toMatchObject({ suggestion: expect.stringContaining('browser_tabs, action=new') });
    await expect(step(planning, async () => 'yes', beside)).resolves.toBe('yes');
  });

  it('runs one chat\'s calls in order, each in the tab the one before ended in', async () => {
    let on = tab;
    const seen: string[] = [];
    const call = (then: TabRef) => withAgentTurn(profile, planning, async () => ({ tab: on }), async (_, picked) => { seen.push(picked.tab.id); await Promise.resolve(); on = then; });
    await Promise.all([call(beside), call(beside), call(tab)]);
    expect(seen).toEqual(['tab-1', 'tab-2', 'tab-2']);
  });

  it('keeps what they open from it theirs, and gives it all back together', async () => {
    askPerson(tab, request);
    personInput(tab);
    takeAlong(tab, beside);
    expect(tabControl(beside)).toMatchObject({ state: 'person', reason: 'Sign in to Northwind', requestId: 'event-1' });
    expect(() => assertAgentMayRead(beside, research)).toThrow('A person is using this tab');
    // Typing in one keeps the other.
    await vi.advanceTimersByTimeAsync(HOLD_IDLE_MS - 1_000);
    personInput(beside);
    await vi.advanceTimersByTimeAsync(HOLD_IDLE_MS - 1_000);
    expect(personHolds(tab)).toBe(true);
    handBackTab(beside, 'event-1');
    expect([personHolds(tab), personHolds(beside)]).toEqual([false, false]);
    expect(told.mock.calls).toEqual([['chat-2', 'done', null], ['chat-1', 'done', request]]);
    expect(where).toEqual([beside.id, tab.id]);
  });

  it('goes on in the tab they came from when a sign-in\'s own window closes', async () => {
    askPerson(tab, request);
    personInput(tab);
    takeAlong(tab, beside);
    forgetTab(beside);
    expect(tabControl(tab)).toMatchObject({ state: 'person', requestId: 'event-1' });
    expect(told).not.toHaveBeenCalled();
    // Closing the one they were asked about is being done with it.
    forgetTab(tab);
    expect(told.mock.calls).toEqual([['chat-1', 'done', request]]);
  });

  it('keeps what was asked with a tab that opens again under another id', async () => {
    askPerson(tab, request);
    tabIsNow(tab, 'tab-9');
    expect(tabControl(tab).state).toBe('free');
    expect(tabControl({ profile, id: 'tab-9' })).toMatchObject({ state: 'asked', requestId: 'event-1' });
  });

  it('tells a chat whose step ended just after they gave the tab back', async () => {
    const running = longStep();
    const refused = expect(running.result).rejects.toMatchObject({ message: expect.stringContaining('A person took over this tab.') });
    await settle();
    takeTab(tab);
    handBackTab(tab, null);
    await vi.advanceTimersByTimeAsync(TAKE_OVER_MS + 10);
    await refused;
    await settle();
    expect(told.mock.calls).toEqual([['chat-1', 'done', null]]);
  });
});
