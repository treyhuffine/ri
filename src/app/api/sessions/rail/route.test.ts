import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * The rail feed's `mainChats` (docs/rail-agents-first.md): each agent's
 * current main chat, what it last said, and, while it's blocked on you, what
 * it's waiting on. The live runtime is stubbed so a pending prompt can be
 * staged; the database is real.
 */

const TEST_DB = path.join(os.tmpdir(), `ri-rail-route-${process.pid}.db`);
const pending = new Map<string, unknown[]>();
const background = new Map<string, Map<string, { taskType: string }>>();

vi.mock('@/lib/executor/live-state', () => ({
  listRunningSessions: () => [],
  listBackgroundTaskSessions: () => [...background.keys()],
  listBackgroundTaskIds: (id: string) => [...(background.get(id)?.keys() ?? [])],
  backgroundTaskFacts: (id: string) => background.get(id) ?? new Map(),
  listSessionsWithPending: () => [...pending.keys()],
  listForSession: (id: string) => pending.get(id) ?? [],
}));

beforeEach(async () => {
  pending.clear();
  background.clear();
  for (const suffix of ['', '-wal', '-shm']) fs.rmSync(TEST_DB + suffix, { force: true });
  process.env.RI_DB_PATH = TEST_DB;
  const { getDb, resetDb } = await import('@/lib/db');
  resetDb();
  getDb();
});

afterAll(() => {
  for (const suffix of ['', '-wal', '-shm']) fs.rmSync(TEST_DB + suffix, { force: true });
});

async function seed() {
  const q = await import('@/lib/db/queries');
  const ws = q.createWorkspace({ name: 'demo', cwd: os.tmpdir(), isGit: false, filesToCopy: [], status: 'active' });
  const chat = q.createChatSession({ type: 'coordinator', workspaceId: ws.id, harness: 'claude', status: 'active' });
  q.insertChatEvent({ sessionId: chat.id, role: 'assistant', source: 'agent', content: '**Done.** The login page is in.', createdAt: new Date().toISOString() });
  return { ws, chat };
}

async function fetchRail() {
  const { GET } = await import('./route');
  const res = await GET(new Request('http://127.0.0.1/api/sessions/rail'));
  return (await res.json()) as {
    pendingSessionIds: string[];
    continuingSessionIds: string[];
    sessions: Array<{ id: string; waitingOn?: string }>;
    mainChats: Array<{ id: string; workspaceId: string; preview: string | null; waitingOn: string | null }>;
  };
}

describe('GET /api/sessions/rail mainChats', () => {
  it("carries each agent's main chat with a plain preview of what it last said", async () => {
    const { ws, chat } = await seed();
    const body = await fetchRail();
    expect(body.mainChats).toEqual([
      expect.objectContaining({ id: chat.id, workspaceId: ws.id, preview: 'Done. The login page is in.', waitingOn: null }),
    ]);
  });

  it("says what a blocked main chat is waiting on, the question it asked", async () => {
    const { chat } = await seed();
    pending.set(chat.id, [
      {
        kind: 'question',
        requestId: 'r1',
        sessionId: chat.id,
        toolUseId: 't1',
        originalInput: {},
        createdAt: new Date().toISOString(),
        questions: [{ question: 'Email links or passwords?', header: 'Login', options: [] }],
      },
    ]);
    const body = await fetchRail();
    expect(body.pendingSessionIds).toContain(chat.id);
    expect(body.mainChats[0].waitingOn).toBe('Email links or passwords?');
  });
});

describe('GET /api/sessions/rail continuingSessionIds', () => {
  /** An execution chat with a task it started still running. */
  async function chatRunning(taskType: string, label: string) {
    const q = await import('@/lib/db/queries');
    const ws = q.createWorkspace({ name: label, cwd: os.tmpdir(), isGit: false, filesToCopy: [], status: 'active' });
    const chat = q.createExecutionWithChat({ workspaceId: ws.id, harness: 'claude', label }).session;
    background.set(chat.id, new Map([[`task-${label}`, { taskType }]]));
    return chat;
  }

  it('lists a chat whose subagent still works and that needs nothing from you, so the list shows it Working', async () => {
    const q = await import('@/lib/db/queries');
    const working = await chatRunning('subagent', 'Review');
    await chatRunning('process', 'Dev server');
    const asked = await chatRunning('subagent', 'Asked');
    q.setChatTurnStatus(asked.id, { line: 'Pick a branch', needsYou: true, effort: 'quick', unblocks: null, at: new Date().toISOString() });
    const body = await fetchRail();
    expect(body.continuingSessionIds).toEqual([working.id]);
  });
});

describe('GET /api/sessions/rail for a chat whose work is under review', () => {
  /** An execution chat with a review of its handoff running in the reviewer's own session. */
  async function underReview(options: Parameters<typeof import('@/test/fixtures/chat-under-review').putUnderReview>[1] = {}) {
    const q = await import('@/lib/db/queries');
    const { putUnderReview } = await import('@/test/fixtures/chat-under-review');
    const ws = q.createWorkspace({ name: 'demo', cwd: os.tmpdir(), isGit: false, filesToCopy: [], status: 'active' });
    const chat = q.createExecutionWithChat({ workspaceId: ws.id, harness: 'claude', label: 'Build it' }).session;
    const { review, reviewer } = putUnderReview(chat, options);
    return { q, chat, review, reviewer };
  }

  it('shows the chat Working while the reviewer reads, and never lists the reviewer', async () => {
    const { q, chat, review, reviewer } = await underReview();
    const body = await fetchRail();
    expect(body.continuingSessionIds).toEqual([chat.id]);
    expect(body.sessions.map((row) => row.id)).toEqual([chat.id]);
    expect(body.sessions.map((row) => row.id)).not.toContain(reviewer.id);
    q.transitionWorkResultAiReview(review.id, ['queued'], 'cancelled', { statusReason: 'user_cancelled' });
    expect((await fetchRail()).continuingSessionIds).toEqual([]);
  });

  it("puts what the reviewer asks on the chat, which then waits on you", async () => {
    const { chat, reviewer } = await underReview();
    pending.set(reviewer.id, [{ kind: 'permission', requestId: 'r1', sessionId: reviewer.id, toolUseId: 't1', toolName: 'Bash', title: 'Run the tests', createdAt: new Date().toISOString() }]);
    const body = await fetchRail();
    expect(body.pendingSessionIds).toContain(chat.id);
    expect(body.sessions[0].waitingOn).toBe('Run the tests');
  });

  it('keeps an ask you have not seen in Unread, and shows Working once you have', async () => {
    const { q, chat } = await underReview();
    q.setChatTurnStatus(chat.id, { line: 'Merge PR 12', needsYou: true, effort: 'quick', unblocks: null, at: new Date().toISOString() });
    q.bumpSessionOutcome(chat.id);
    expect((await fetchRail()).continuingSessionIds).toEqual([]);
    q.markSessionRead(chat.id);
    expect((await fetchRail()).continuingSessionIds).toEqual([chat.id]);
  });

  it('keeps a decision its handoff asks for in Unread too, with status lines off', async () => {
    const { q, chat } = await underReview({ decision: { question: 'Merge now?', options: [{ label: 'Merge', message: 'Merge.' }, { label: 'Wait', message: 'Wait.' }] } });
    q.bumpSessionOutcome(chat.id);
    expect(q.getChatSession(chat.id)?.turnStatus).toBeNull();
    expect((await fetchRail()).continuingSessionIds).toEqual([]);
    q.markSessionRead(chat.id);
    expect((await fetchRail()).continuingSessionIds).toEqual([chat.id]);
  });
});
