import { describe, expect, it } from 'vitest';
import {
  blockedGoalLine, editGoalMessage, goalActiveMs, goalAfterReport, goalChangedSince, hasGoals, parseGoalCommand, worksForHours,
  type ChatGoal, type GoalReport,
} from './goal';

const T0 = '2026-12-25T10:00:00.000Z';
const later = (minutes: number) => new Date(Date.parse(T0) + minutes * 60_000).toISOString();
const goal = (more: Partial<ChatGoal> = {}): ChatGoal => ({
  objective: 'Ship it', typed: '/goal words', status: 'active', reason: null, blockedReason: null, startedAt: T0, statusAt: T0, activeMs: 0, ...more,
});
const report = (status: GoalReport['status'], more: Partial<GoalReport> = {}): GoalReport => ({ objective: 'Ship it', status, reason: null, blockedReason: null, ...more });

describe('parseGoalCommand', () => {
  it('reads a goal typed or picked from the / menu', () => {
    expect(parseGoalCommand('/goal every page loads\nin a second')).toEqual({ kind: 'set', objective: 'every page loads\nin a second' });
    expect(parseGoalCommand('  [[skill:goal]] fix [[file:a.png]]')).toEqual({ kind: 'set', objective: 'fix [[file:a.png]]' });
  });

  it('reads the words that act on a goal, alone only', () => {
    for (const word of ['clear', 'stop', 'off', 'reset', 'none', 'cancel', 'Clear']) expect(parseGoalCommand(`/goal ${word}`)).toEqual({ kind: 'clear' });
    expect(parseGoalCommand('/goal pause')).toEqual({ kind: 'pause' });
    expect(parseGoalCommand('/goal resume')).toEqual({ kind: 'resume' });
    expect(parseGoalCommand('/goal')).toEqual({ kind: 'show' });
    expect(parseGoalCommand('/goal clear the backlog')).toEqual({ kind: 'set', objective: 'clear the backlog' });
  });

  it('leaves other messages alone', () => {
    for (const content of ['Our /goal is speed', '/goals', '/goalpost up', 'goal ship it', '[[skill:goals]] x']) expect(parseGoalCommand(content)).toBeNull();
  });
});

describe('goalAfterReport', () => {
  it('starts a goal with the words the person typed', () => {
    expect(goalAfterReport(null, report('active'), { typed: 'Ship @it', set: true, now: T0 }))
      .toEqual(goal({ typed: 'Ship @it' }));
  });

  it('adds up the time worked, without the time paused', () => {
    const paused = goalAfterReport(goal(), report('paused'), { now: later(10) })!;
    expect(paused).toMatchObject({ status: 'paused', activeMs: 10 * 60_000, typed: '/goal words' });
    expect(goalActiveMs(paused, later(60))).toBe(10 * 60_000);
    const resumed = goalAfterReport(paused, report('active'), { set: true, now: later(60) })!;
    expect(resumed).toMatchObject({ status: 'active', startedAt: T0, statusAt: later(60), typed: '/goal words' });
    expect(goalActiveMs(resumed, later(65))).toBe(15 * 60_000);
  });

  it('keeps the same object when a check says nothing new', () => {
    const current = goal({ reason: 'Two pages left' });
    expect(goalAfterReport(current, report('active', { reason: 'Two pages left' }), { now: later(1) })).toBe(current);
    expect(goalAfterReport(current, report('active', { reason: 'One page left' }), { now: later(1) })).toEqual({ ...current, reason: 'One page left' });
  });

  it('says why a blocked goal stopped, and forgets it on resume', () => {
    const blocked = goalAfterReport(goal(), report('blocked', { blockedReason: 'usage_limit' }), { now: later(1) })!;
    expect(blocked.blockedReason).toBe('usage_limit');
    expect(goalAfterReport(blocked, report('active'), { now: later(2) })!.blockedReason).toBeNull();
  });

  it('ignores news of a goal the chat no longer has', () => {
    expect(goalAfterReport(null, report('met'))).toBeNull();
    const current = goal({ objective: 'Something else' });
    expect(goalAfterReport(current, report('paused'))).toBe(current);
    expect(goalAfterReport(current, report('cleared'))).toBe(current);
  });

  it('keeps a goal the person cleared gone until its harness agrees', () => {
    const cleared = goal({ status: 'cleared' });
    expect(goalAfterReport(cleared, report('active'))).toBe(cleared);
    expect(goalAfterReport(cleared, report('met'))).toBe(cleared);
    expect(goalAfterReport(cleared, report('cleared'))).toBeNull();
    // Set again on purpose, it starts over.
    expect(goalAfterReport(cleared, report('active'), { set: true, now: later(5) })).toMatchObject({ status: 'active', startedAt: later(5), activeMs: 0 });
  });

  it('keeps a met goal met, until it is set again', () => {
    const met = goal({ status: 'met' });
    // The harness lets go of a goal it has met.
    expect(goalAfterReport(met, report('cleared'))).toBe(met);
    expect(goalAfterReport(met, report('active'))).toBe(met);
    expect(goalAfterReport(met, report('active'), { set: true, now: later(9) })).toMatchObject({ status: 'active', startedAt: later(9) });
  });

  it('takes a new goal in place of the old one, whoever set it', () => {
    expect(goalAfterReport(goal(), report('active', { objective: 'Then rest' }), { now: later(3) }))
      .toEqual(goal({ objective: 'Then rest', typed: null, startedAt: later(3), statusAt: later(3) }));
  });
});

describe('the rest', () => {
  it('knows which harnesses have goals', () => {
    expect(['codex', 'claude', 'cursor', 'opencode', 'antigravity', 'gone', null].filter(hasGoals)).toEqual(['codex', 'claude']);
  });

  it('counts Persistent and a goal being worked on as work that takes hours', () => {
    expect(worksForHours({ effort: 'persistent' })).toBe(true);
    expect(worksForHours({ effort: 'high', goal: goal() })).toBe(true);
    expect(worksForHours({ effort: 'high', goal: goal({ status: 'paused' }) })).toBe(false);
    expect(worksForHours(undefined)).toBe(false);
  });

  it('dates a change against a clock that may be another device’s', () => {
    expect(goalChangedSince(goal({ statusAt: later(1) }), T0)).toBe(true);
    expect(goalChangedSince(goal(), new Date(Date.parse(T0) + 1_500).toISOString())).toBe(true);
    expect(goalChangedSince(goal(), later(1))).toBe(false);
    expect(goalChangedSince(null, T0)).toBe(false);
    // The home timed both, so a turn that starts right after isn't the one it stopped in.
    expect(goalChangedSince(goal(), new Date(Date.parse(T0) + 1_500).toISOString(), { onHomeClock: true })).toBe(false);
    expect(goalChangedSince(goal(), T0, { onHomeClock: true })).toBe(true);
    // Whichever way the time is stored.
    expect(goalChangedSince(goal(), T0.replace('T', ' ').slice(0, 19), { onHomeClock: true })).toBe(true);
  });

  it('edits what the person typed, unless it named a file', () => {
    expect(editGoalMessage(goal({ typed: 'finish [[task:t1]]' }))).toBe('/goal finish [[task:t1]]');
    expect(editGoalMessage(goal({ typed: 'match [[file:a.png]]', objective: 'match /files/a.png' }))).toBe('/goal match /files/a.png');
    expect(editGoalMessage(goal({ typed: null }))).toBe('/goal Ship it');
  });

  it('has words for a reason it has never heard of', () => {
    expect(blockedGoalLine({ blockedReason: 'needs_input' })).toBe('Needs you to go on');
    expect(blockedGoalLine({ blockedReason: 'something_new' })).toBe('Stopped before it was met');
  });
});
