import { describe, expect, it } from 'vitest';
import { decodeBackgroundTaskEvent, isLeftRunning, readableTaskName } from './background-task-event';

describe('decodeBackgroundTaskEvent: parent and background', () => {
  it('reads both from agentex 0.0.57+', () => {
    expect(decodeBackgroundTaskEvent({ type: 'background_task', phase: 'started', taskId: 't', parentTaskId: 'p', backgrounded: false, raw: {} }))
      .toMatchObject({ parentTaskId: 'p', backgrounded: false });
  });

  it('falls back to Claude\'s raw record, and to a patch that moves a task to the background', () => {
    expect(decodeBackgroundTaskEvent({ type: 'background_task', phase: 'started', taskId: 't', parentTaskId: null, raw: { parent_task_id: 'p', is_backgrounded: true } }))
      .toMatchObject({ parentTaskId: 'p', backgrounded: true });
    expect(decodeBackgroundTaskEvent({ type: 'background_task', phase: 'progress', taskId: 't', raw: { subtype: 'task_updated', patch: { is_backgrounded: true } } }))
      .toMatchObject({ backgrounded: true });
  });

  it('says nothing when nothing does', () => {
    expect(decodeBackgroundTaskEvent({ type: 'background_task', phase: 'started', taskId: 't', raw: {} }))
      .toMatchObject({ parentTaskId: null, backgrounded: null });
  });
});

describe('isLeftRunning', () => {
  it('counts the agent\'s own background work only', () => {
    expect(isLeftRunning({ parentTaskId: null, backgrounded: true })).toBe(true);
    expect(isLeftRunning({ parentTaskId: null, backgrounded: null })).toBe(true);
    expect(isLeftRunning({ parentTaskId: null, backgrounded: false })).toBe(false);
    expect(isLeftRunning({ parentTaskId: 'research', backgrounded: true })).toBe(false);
  });
});

describe('a Codex subagent\'s name', () => {
  it('is the last part of its path, in words', () => {
    expect(readableTaskName('/root/review_1513_repair')).toBe('Review 1513 repair');
    expect(readableTaskName('/root/review/fetch-docs')).toBe('Fetch docs');
    expect(readableTaskName('review_1449')).toBe('Review 1449');
    const event = { type: 'background_task', phase: 'started', taskId: 't', taskType: 'subagent', description: '/root/review_1449', raw: {} };
    expect(decodeBackgroundTaskEvent({ ...event, providerType: 'codex' })?.description).toBe('Review 1449');
    expect(decodeBackgroundTaskEvent({ ...event, providerType: 'codex', description: 'run_checks' })?.description).toBe('Run checks');
    expect(decodeBackgroundTaskEvent({ ...event, providerType: 'claude', description: 'run_checks' })?.description).toBe('run_checks');
  });

  it('leaves every other name as it is', () => {
    for (const name of ['Review the diff for bugs', '/Users/me/notes.md', '/root', '/root/a b']) expect(readableTaskName(name)).toBe(name);
    const event = { type: 'background_task', phase: 'started', taskId: 't', taskType: 'process', description: 'run_tests', raw: {} };
    // A literal command can look just like a subagent's name.
    for (const providerType of ['claude', 'codex']) expect(decodeBackgroundTaskEvent({ ...event, providerType })?.description).toBe('run_tests');
  });
});
