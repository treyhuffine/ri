import { describe, expect, it } from 'vitest';
import { workingSince } from './working-since';

const chatStartedAt = '2026-12-10T20:30:35.000Z';
const at = (source: string, createdAt: string) => ({ source, createdAt });

describe('workingSince', () => {
  it('counts from the message you sent', () => {
    const events = [at('user', '2026-12-10T23:00:00.000Z'), at('tool_call', '2026-12-10T23:00:05.000Z')];
    expect(workingSince({ events, runningSince: '2026-12-10T23:00:00.000Z', chatStartedAt })).toBe('2026-12-10T23:00:00.000Z');
    // The Home hasn't said yet, or the chat runs on a connected device.
    expect(workingSince({ events, runningSince: null, chatStartedAt })).toBe('2026-12-10T23:00:00.000Z');
  });

  it('counts from a message sent while it works', () => {
    const events = [at('user', '2026-12-10T23:00:00.000Z'), at('tool_call', '2026-12-10T23:00:05.000Z'), at('user', '2026-12-10T23:04:00.000Z')];
    expect(workingSince({ events, runningSince: '2026-12-10T23:00:00.000Z', chatStartedAt })).toBe('2026-12-10T23:04:00.000Z');
  });

  it('counts from when the agent carried on by itself, not from what you last said', () => {
    const events = [at('user', '2026-12-10T22:19:43.000Z'), at('agent', '2026-12-10T23:02:49.000Z'), at('result', '2026-12-10T23:02:49.100Z'), at('background_task', '2026-12-10T23:06:54.000Z'), at('tool_call', '2026-12-10T23:07:00.000Z')];
    expect(workingSince({ events, runningSince: '2026-12-10T23:06:55.000Z', chatStartedAt })).toBe('2026-12-10T23:06:55.000Z');
    expect(workingSince({ events, runningSince: null, chatStartedAt })).toBeNull();
  });

  it('never counts from the start of the chat when a long turn has pushed your message off the page', () => {
    const events = [at('tool_call', '2026-12-10T23:07:00.000Z'), at('thinking', '2026-12-10T23:08:00.000Z')];
    expect(workingSince({ events, runningSince: '2026-12-10T23:06:55.000Z', chatStartedAt })).toBe('2026-12-10T23:06:55.000Z');
    expect(workingSince({ events, runningSince: null, chatStartedAt })).toBeNull();
  });

  it('counts from the start of a chat too new to have any events', () => {
    expect(workingSince({ events: [], runningSince: null, chatStartedAt })).toBe(chatStartedAt);
  });
});
