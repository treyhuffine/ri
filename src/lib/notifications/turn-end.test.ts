/**
 * The rule for whether the end of a turn pings, case by case. The cases come
 * from a real day of pings: answers to other chats and schedules that pinged
 * with nothing needed, and turns Claude started itself that asked for
 * something and sent nothing.
 */
import { describe, expect, it } from 'vitest';
import { turnEndPing, type TurnEndFacts } from './turn-end';

const facts = (over: Partial<TurnEndFacts> = {}): TurnEndFacts => ({
  failed: false,
  starter: 'you',
  status: null,
  workRunning: false,
  ...over,
});
const needsYou = { needsYou: true };
const nothingNeeded = { needsYou: false };

describe('turnEndPing', () => {
  it('pings when your own work is done', () => {
    expect(turnEndPing(facts({ status: nothingNeeded }))).toBe('done');
  });

  it('pings when the agent says it needs you, whoever started the turn', () => {
    for (const starter of ['you', 'another_chat', 'schedule'] as const) {
      expect(turnEndPing(facts({ starter, status: needsYou }))).toBe('needs_you');
    }
  });

  it('pings a question even while a subagent is still running, since you can answer it now', () => {
    expect(turnEndPing(facts({ status: needsYou, workRunning: true }))).toBe('needs_you');
  });

  it('holds the ping while a subagent runs, for the turn that reports on it', () => {
    expect(turnEndPing(facts({ workRunning: true }))).toBeNull();
    expect(turnEndPing(facts({ status: nothingNeeded, workRunning: true }))).toBeNull();
  });

  it('stays quiet when an answer to another chat or a schedule needs nothing', () => {
    expect(turnEndPing(facts({ starter: 'another_chat', status: nothingNeeded }))).toBeNull();
    expect(turnEndPing(facts({ starter: 'schedule', status: nothingNeeded }))).toBeNull();
  });

  it('pings as before when the agent set no status: silence never holds a ping back', () => {
    expect(turnEndPing(facts({ starter: 'another_chat' }))).toBe('done');
    expect(turnEndPing(facts({ starter: 'schedule' }))).toBe('done');
    expect(turnEndPing(facts())).toBe('done');
  });

  it('says nothing when the person paused the goal, which stopped the turn', () => {
    expect(turnEndPing(facts({ goalPaused: true }))).toBeNull();
    expect(turnEndPing(facts({ goalPaused: true, status: needsYou }))).toBeNull();
    expect(turnEndPing(facts({ goalPaused: true, failed: true }))).toBe('failed');
  });

  it('always pings a failure', () => {
    expect(turnEndPing(facts({ failed: true, workRunning: true }))).toBe('failed');
    expect(turnEndPing(facts({ failed: true, starter: 'schedule', status: nothingNeeded }))).toBe('failed');
  });
});
