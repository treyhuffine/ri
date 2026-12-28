/**
 * Which chats read as Working with no turn running: a subagent the agent
 * started is still going, and the agent didn't end its turn needing you.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestHome, type TestHome } from '@/test/fixtures/home';
import * as q from '@/lib/db/queries';
import type { ChatSessionRecord } from '@/db/types';
import { runnerState } from '@/lib/runner/live-state';
import { _recordBackgroundTaskEvent } from '@/lib/runner/local-runner';
import { listContinuingSessions, subagentsRunning } from './continuing';

vi.mock('@agentex/agent', () => ({}));
vi.mock('@/lib/runner/sink', async (original) => ({ ...await original<object>(), runnerSink: () => ({ signal() {} }) }));

let home: TestHome;
let chats: ChatSessionRecord[];

beforeEach(async () => {
  home = await createTestHome({ prefix: 'ri-continuing-' });
  const workspace = q.createWorkspace({ name: 'App', cwd: home.root, isGit: false, filesToCopy: [] });
  chats = ['A', 'B', 'C', 'D'].map((label) => q.createExecutionWithChat({ workspaceId: workspace.id, harness: 'claude', label }).session);
});

afterEach(async () => {
  for (const chat of chats) {
    runnerState.backgroundTasks.delete(chat.id);
    runnerState.backgroundTaskFacts.delete(chat.id);
  }
  await home.cleanup();
});

/** A task the agent started, still running. */
function running(chat: ChatSessionRecord, taskType: string): void {
  const taskId = `task-${chat.id}`;
  _recordBackgroundTaskEvent(chat.id, {
    type: 'background_task', phase: 'started', taskId, taskType, description: 'Work', status: 'running',
    providerType: 'claude', sessionId: 'native', messageId: null, eventId: null, parentToolCallId: null, timestamp: '2026-12-03T10:00:00.000Z', raw: {},
  });
}

/** A helper a subagent started (agentex 0.0.57+ names the parent; older Claude events carry it on raw). */
function helper(chat: ChatSessionRecord, parentOnEvent: boolean): void {
  const taskId = `helper-${chat.id}`;
  _recordBackgroundTaskEvent(chat.id, {
    type: 'background_task', phase: 'started', taskId, taskType: 'subagent', description: 'Fetch a page', status: 'running',
    parentTaskId: parentOnEvent ? 'research' : null,
    providerType: 'claude', sessionId: 'native', messageId: null, eventId: null, parentToolCallId: null, timestamp: '2026-12-03T10:00:00.000Z',
    raw: parentOnEvent ? {} : { type: 'system', subtype: 'task_started', task_id: taskId, parent_task_id: 'research', spawn_depth: 2 },
  });
  _recordBackgroundTaskEvent(chat.id, {
    type: 'background_task', phase: 'progress', taskId, taskType: 'subagent', description: 'Fetching', status: 'running', parentTaskId: null,
    providerType: 'claude', sessionId: 'native', messageId: null, eventId: null, parentToolCallId: null, timestamp: '2026-12-03T10:00:01.000Z', raw: {},
  });
}

describe('a subagent\'s helpers', () => {
  it('do not keep a chat working once the agent\'s own subagent finished', () => {
    const [named, legacy] = chats;
    helper(named, true);
    helper(legacy, false);
    expect(subagentsRunning(named.id)).toBe(false);
    expect(subagentsRunning(legacy.id)).toBe(false);
  });
});

describe('listContinuingSessions', () => {
  it('lists a chat whose subagent runs, but not one with only a command running', () => {
    const [subagent, command] = chats;
    running(subagent, 'subagent');
    running(command, 'process');
    expect(subagentsRunning(subagent.id)).toBe(true);
    expect(subagentsRunning(command.id)).toBe(false);
    expect(listContinuingSessions(new Set())).toEqual([subagent.id]);
  });

  it('leaves out a chat that said it needs you, and one already running a turn', () => {
    const [needsYou, turnRunning, legacy] = chats;
    running(needsYou, 'subagent');
    q.setChatTurnStatus(needsYou.id, { line: 'Pick a branch', needsYou: true, effort: 'quick', unblocks: null, at: '2026-12-03T10:00:01.000Z' });
    running(turnRunning, 'subagent');
    // Claude's spelling on events from agentex 0.0.32 and earlier.
    running(legacy, 'local_agent');
    expect(listContinuingSessions(new Set([turnRunning.id]))).toEqual([legacy.id]);
  });
});
