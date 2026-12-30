import { describe, expect, it } from 'vitest';
import { closing, setupSummary } from './setup-done';
import type { ImportRun } from './import-runner';

const projects = ['shop', 'site'].map((name) => ({ folder: `/code/${name}`, name }));
const run = (more: Partial<ImportRun>): ImportRun => ({ status: 'running', projects, ...more });
const summary = (more: Partial<Parameters<typeof setupSummary>[0]> = {}) =>
  setupSummary({ run: null, voiceReady: false, downloading: null, phone: false, ...more });

describe('the folded setup line', () => {
  it('says how the projects are coming in', () => {
    expect(summary({ run: run({ status: 'looking', projects: [] }) })).toBe('Looking for your projects');
    expect(summary({ run: run({}) })).toBe('2 projects coming in');
    expect(summary({ run: run({ progress: { done: 0, total: 1200 } }) })).toBe('2 projects coming in');
    expect(summary({ run: run({ progress: { done: 140, total: 1200 } }) })).toBe('2 projects, 140 of 1,200 chats in');
    expect(summary({ run: run({ status: 'done' }) })).toBe('2 projects brought in');
    expect(summary({ run: run({ status: 'done', missed: 3 }) })).toBe('2 projects brought in, 3 chats couldn’t come in');
    expect(summary({ run: run({ status: 'failed' }) })).toBe('Not all your projects came in');
    expect(summary({ run: run({ status: 'failed', projects: [] }) })).toBe('Couldn’t look for your projects');
  });

  it('adds voice and the phone once there’s something to say', () => {
    expect(summary()).toBe('');
    expect(summary({ voiceReady: true, phone: true })).toBe('Voice ready, phone paired');
    expect(summary({ run: run({ status: 'done' }), voiceReady: true, downloading: '40%' })).toBe('2 projects brought in, voice downloading, 40%');
  });
});

describe('what Ri says after Start', () => {
  it('asks for a first task, by voice only when voice works', () => {
    expect(closing({ name: 'Sam', freshHome: true, voiceReady: true })).toBe('You’re set, Sam. What’s one thing you need to get done? Type it, or tap the microphone and say it.');
    expect(closing({ freshHome: true, voiceReady: false })).toBe('You’re set. What’s one thing you need to get done? Type it below.');
  });

  it('doesn’t ask someone who already has tasks for their first', () => {
    expect(closing({ name: 'Sam', freshHome: false, voiceReady: true })).toBe('You’re set, Sam. Ask me anything below, or start with one of these.');
  });
});
