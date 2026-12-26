import { describe, expect, it } from 'vitest';
import { appendDraft, composerSendRoute, doneByRi, limitPlaceholder, PERSISTENT_PLACEHOLDER, queuePlaceholder } from './composer-send-route';

describe('composerSendRoute', () => {
  const chat = (working: boolean, takesMessagesMidTurn = true, queueAvailable = true) => ({ working, takesMessagesMidTurn, queueAvailable });

  it('sends as before when the chat is idle, whatever the key', () => {
    for (const mode of ['auto', 'queue', 'now'] as const) expect(composerSendRoute(chat(false), mode)).toBe('send');
  });

  it('queues on the send key and the button while the chat works', () => {
    expect(composerSendRoute(chat(true), 'auto')).toBe('queue');
    expect(composerSendRoute(chat(true), 'queue')).toBe('queue');
  });

  it('sends now straight into the turn where the harness takes messages mid-turn', () => {
    expect(composerSendRoute(chat(true, true), 'now')).toBe('send');
  });

  it('sends now through the queue, which stops the turn first, where it can not', () => {
    expect(composerSendRoute(chat(true, false), 'now')).toBe('queue-and-send-now');
  });

  it('sends straight into a Persistent turn, and still queues when asked to', () => {
    const persistent = { ...chat(true), persistent: true };
    expect(composerSendRoute(persistent, 'auto')).toBe('send');
    expect(composerSendRoute(persistent, 'now')).toBe('send');
    expect(composerSendRoute(persistent, 'queue')).toBe('queue');
  });

  it('sends what Ri does itself at once, past a turn or a usage limit, and still queues it when asked to', () => {
    for (const state of [chat(true), chat(true, false), { ...chat(false), limited: true }]) {
      expect(composerSendRoute({ ...state, byRi: true }, 'auto')).toBe('send');
      expect(composerSendRoute({ ...state, byRi: true }, 'now')).toBe('send');
      expect(composerSendRoute({ ...state, byRi: true }, 'queue')).toBe('queue');
    }
  });

  it('keeps the ordinary send in a chat without a queue (a team\'s shared chat)', () => {
    expect(composerSendRoute(chat(true, true, false), 'auto')).toBe('send');
    expect(composerSendRoute(chat(true, false, false), 'now')).toBe('send');
  });
});

describe('doneByRi', () => {
  it('is clearing, pausing and asking about a goal, where the harness has them', () => {
    for (const text of ['/goal clear', '/goal stop', '/goal pause', '/goal', '[[skill:goal]] clear']) expect(doneByRi(text, 'codex')).toBe(true);
    // These go to the agent.
    for (const text of ['/goal resume', '/goal every page has a title', 'clear the goal']) expect(doneByRi(text, 'claude')).toBe(false);
    expect(doneByRi('/goal clear', 'cursor')).toBe(false);
    expect(doneByRi('/goal clear', null)).toBe(false);
  });
});

describe('queuePlaceholder', () => {
  it('names the key for Send now on a computer, and leaves it out on a phone', () => {
    expect(queuePlaceholder(false)).toBe('Queue a follow-up, ⌘↩ to send now');
    expect(queuePlaceholder(true)).toBe('Queue a follow-up');
    // Website voice: no long dashes or semicolons in copy.
    expect(queuePlaceholder(false)).not.toMatch(/[—;]/);
  });
});

describe('PERSISTENT_PLACEHOLDER', () => {
  it('says a message goes in while the agent works', () => {
    expect(PERSISTENT_PLACEHOLDER).toBe('Send a message while it works');
    expect(PERSISTENT_PLACEHOLDER).not.toMatch(/[—;]/);
  });
});

describe('appendDraft', () => {
  const paragraph = (text: string) => ({ type: 'paragraph', content: [{ type: 'text', text }] });

  it('puts a queued message after what is already in the box', () => {
    expect(appendDraft({ type: 'doc', content: [paragraph('typed')] }, { type: 'doc', content: [paragraph('queued')] }))
      .toEqual({ type: 'doc', content: [paragraph('typed'), paragraph('queued')] });
  });

  it('copes with an empty or missing document on either side', () => {
    expect(appendDraft(null, { type: 'doc', content: [paragraph('queued')] })).toEqual({ type: 'doc', content: [paragraph('queued')] });
    expect(appendDraft({ type: 'doc' }, undefined)).toEqual({ type: 'doc', content: [] });
  });
});

describe('a chat waiting out a usage limit', () => {
  const route = (mode: 'auto' | 'queue' | 'now', limited = true, working = false) =>
    composerSendRoute({ working, limited, queueAvailable: true, takesMessagesMidTurn: false }, mode);

  it('queues on the send key and sends on ⌘↩, with no turn to stop', () => {
    expect(route('auto')).toBe('queue');
    expect(route('queue')).toBe('queue');
    expect(route('now')).toBe('send');
  });

  it('works as before once the limit has passed, or while a turn runs', () => {
    expect(route('auto', false)).toBe('send');
    expect(route('now', true, true)).toBe('queue-and-send-now');
  });

  it('says when the engine resets and that a message will wait', () => {
    const now = new Date(2026, 10, 27, 20, 0);
    expect(limitPlaceholder('Claude', new Date(2026, 10, 27, 23, 40).toISOString(), now)).toBe('Claude resets at 11:40 PM. Your message will wait.');
    expect(limitPlaceholder('Codex', new Date(2026, 10, 28, 9, 0).toISOString(), now)).toBe('Codex resets tomorrow at 9:00 AM. Your message will wait.');
    expect(limitPlaceholder('Claude', new Date(2026, 10, 27, 23, 40).toISOString(), now)).not.toMatch(/[—;]/);
  });
});
