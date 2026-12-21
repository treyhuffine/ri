import { describe, expect, it } from 'vitest';
import { deriveExecutionHeaderStatus, describeChatStatus } from './execution-header-status';

const base = {
  isArchived: false,
  isSetupFailed: false,
  isSettingUp: false,
  isPending: false,
  isRunning: false,
  hasBackgroundTasks: false,
  lastOutcomeEventAt: null,
  lastViewedAt: null,
};

describe('deriveExecutionHeaderStatus', () => {
  it('uses the direct runtime state even when persisted outcome data looks idle', () => {
    expect(deriveExecutionHeaderStatus({
      ...base,
      isRunning: true,
      lastOutcomeEventAt: '2026-07-15T20:00:00.000Z',
      lastViewedAt: '2026-07-15T20:01:00.000Z',
    })).toBe('working');
  });

  it('returns to idle after the direct runtime state stops', () => {
    expect(deriveExecutionHeaderStatus({
      ...base,
      lastOutcomeEventAt: '2026-07-15T20:00:00.000Z',
      lastViewedAt: '2026-07-15T20:01:00.000Z',
    })).toBe('idle');
  });

  it('distinguishes child work that outlives the root turn', () => {
    expect(deriveExecutionHeaderStatus({
      ...base,
      hasBackgroundTasks: true,
      lastOutcomeEventAt: '2026-07-15T20:00:00.000Z',
      lastViewedAt: '2026-07-15T20:01:00.000Z',
    })).toBe('background');
  });

  it('keeps foreground working ahead of background work', () => {
    expect(deriveExecutionHeaderStatus({
      ...base,
      isRunning: true,
      hasBackgroundTasks: true,
    })).toBe('working');
  });

  it('keeps pending input ahead of a running process', () => {
    expect(deriveExecutionHeaderStatus({
      ...base,
      isPending: true,
      isRunning: true,
    })).toBe('pending');
  });
});

describe('describeChatStatus', () => {
  const ago = (value: string) => () => value;

  it('says when a turn finished instead of a vague "ready"', () => {
    expect(describeChatStatus('idle', '2026-07-15T20:00:00.000Z', ago('5m')).label).toBe('Finished 5m ago');
    expect(describeChatStatus('respond', '2026-07-15T20:00:00.000Z', ago('now')).label).toBe('Finished just now');
    expect(describeChatStatus('idle', '2026-07-15T20:00:00.000Z', ago('Mar 12')).label).toBe('Finished Mar 12');
  });

  it('keeps background work visible after the turn ends', () => {
    const s = describeChatStatus('background', '2026-07-15T20:00:00.000Z', ago('3m'));
    expect(s).toMatchObject({ label: 'Background task running', tone: 'sky', pulse: false });
    expect(s.detail).toBeUndefined();
  });

  it('says what the chat is waiting on when the agent left subagents working', () => {
    expect(describeChatStatus('background', '2026-07-15T20:00:00.000Z', ago('3m'), null, 2)).toMatchObject({
      label: 'Waiting on 2 subagents', tone: 'sky', pulse: false,
    });
    expect(describeChatStatus('background', '2026-07-15T20:00:00.000Z', ago('3m'), null, 1).label).toBe('Waiting on 1 subagent');
    expect(describeChatStatus('background', '2026-07-15T20:00:00.000Z', ago('3m'), null, 0).label).toBe('Background task running');
  });

  it('says no reply is needed only when the agent said so', () => {
    const said = describeChatStatus('background', '2026-07-15T20:00:00.000Z', ago('3m'), null, 2, true);
    expect(said.title).toMatch(/^No reply needed\./);
    const silent = describeChatStatus('background', '2026-07-15T20:00:00.000Z', ago('3m'), null, 2);
    expect(silent.label).toBe('Waiting on 2 subagents');
    expect(silent.title).not.toMatch(/no reply/i);
  });

  it('background work never looks like the agent working', () => {
    const working = describeChatStatus('working', null, ago(''));
    const background = describeChatStatus('background', '2026-07-15T20:00:00.000Z', ago('3m'));
    expect(background.tone).not.toBe(working.tone);
    expect(background.pulse).toBe(false);
    expect(background.label).not.toMatch(/working/i);
  });

  it('names the states that need the user', () => {
    expect(describeChatStatus('pending', null, ago('')).label).toBe('Needs input');
    expect(describeChatStatus('setup-failed', null, ago('')).tone).toBe('rose');
  });

  it('a chat with no turns yet is not "finished"', () => {
    expect(describeChatStatus('ready', null, ago('')).label).toBe('Not started');
  });

  it('is quiet only when nothing is happening and nothing is wrong', () => {
    for (const k of ['respond', 'idle', 'ready'] as const) expect(describeChatStatus(k, null, ago('1m')).quiet).toBe(true);
    for (const k of ['archived', 'setup-failed', 'setting-up', 'pending', 'waiting', 'disconnected', 'asleep', 'working', 'background'] as const) {
      expect(describeChatStatus(k, null, ago('1m')).quiet).toBeUndefined();
    }
  });

  it('marks what one tab is doing, which the tab says instead of the bar beside the chat\u2019s title', () => {
    for (const k of ['pending', 'working', 'background'] as const) expect(describeChatStatus(k, null, ago('1m')).tabOnly).toBe(true);
    expect(describeChatStatus('background', null, ago('1m'), null, 2).tabOnly).toBe(true);
    for (const k of ['archived', 'setup-failed', 'setting-up', 'waiting', 'disconnected', 'asleep'] as const) {
      expect(describeChatStatus(k, null, ago('1m')).tabOnly).toBeUndefined();
    }
  });

  it('never says "Ready"', () => {
    const kinds = ['archived', 'setup-failed', 'setting-up', 'pending', 'working', 'background', 'respond', 'idle', 'ready'] as const;
    for (const k of kinds) expect(describeChatStatus(k, '2026-07-15T20:00:00.000Z', ago('1m')).label).not.toMatch(/ready/i);
  });
});

describe('an execution on another device (P3.2)', () => {
  const base = {
    isArchived: false, isSetupFailed: false, isSettingUp: false, isPending: false,
    hasBackgroundTasks: false, lastOutcomeEventAt: null, lastViewedAt: null,
  };
  it('waits for its device, rather than working, while a message waits', () => {
    expect(deriveExecutionHeaderStatus({ ...base, isRunning: false, elsewhere: { connected: false, asleep: false, waiting: true } })).toBe('waiting');
  });
  it('says its device disconnected mid-turn, never that it stopped', () => {
    expect(deriveExecutionHeaderStatus({ ...base, isRunning: true, elsewhere: { connected: false, asleep: false, waiting: false } })).toBe('disconnected');
  });
  it('says asleep only when the device said so', () => {
    expect(deriveExecutionHeaderStatus({ ...base, isRunning: true, elsewhere: { connected: false, asleep: true, waiting: false } })).toBe('asleep');
    expect(deriveExecutionHeaderStatus({ ...base, isRunning: false, elsewhere: { connected: false, asleep: true, waiting: true } })).toBe('asleep');
  });
  it('works as usual while its device is connected', () => {
    expect(deriveExecutionHeaderStatus({ ...base, isRunning: true, elsewhere: { connected: true, asleep: false, waiting: false } })).toBe('working');
  });
  it('names the device and when it was last heard from', () => {
    const ago = () => '4m';
    expect(describeChatStatus('waiting', null, ago, { name: 'MacBook', lastSeenAt: 'x' })).toMatchObject({ label: 'Waiting for MacBook', detail: 'your message is saved' });
    expect(describeChatStatus('disconnected', null, ago, { name: 'MacBook', lastSeenAt: 'x' })).toMatchObject({ label: 'MacBook disconnected', detail: 'last heard from 4m ago' });
  });
});
