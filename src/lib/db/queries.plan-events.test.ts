/**
 * A chat's checklist for Progress: `getLatestPlanEvent` reads the newest plan
 * row through its own partial index, never a session walk, and
 * `getVisiblePlan` takes away what finished work closed (`closeChatPlan`).
 * Rows go through `parseStreamEvent`, as in the app.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { APP_SHORT_ID } from '@/constants/app';

describe('getLatestPlanEvent', () => {
  let tmpDir: string;
  const appRootEnv = `${APP_SHORT_ID.toUpperCase()}_ROOT`;
  const dbPathEnv = `${APP_SHORT_ID.toUpperCase()}_DB_PATH`;
  const mirrorDisabledEnv = `${APP_SHORT_ID.toUpperCase()}_MIRROR_DISABLED`;
  const saveEnv: Record<string, string | undefined> = {};

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ri-queries-plan-'));
    for (const k of [appRootEnv, dbPathEnv, mirrorDisabledEnv]) saveEnv[k] = process.env[k];
    process.env[appRootEnv] = tmpDir;
    process.env[dbPathEnv] = path.join(tmpDir, 'data.db');
    process.env[mirrorDisabledEnv] = '1';
    vi.resetModules();
  });

  afterEach(() => {
    for (const k of [appRootEnv, dbPathEnv, mirrorDisabledEnv]) {
      if (saveEnv[k] === undefined) delete process.env[k];
      else process.env[k] = saveEnv[k];
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  const step = (title: string, status: string) => ({ id: title, title, activeTitle: null, status });

  async function seed() {
    const q = await import('@/lib/db/queries');
    const { parseStreamEvent } = await import('@/lib/runner/parse');
    const session = q.createChatSession({ harness: 'claude', type: 'execution', userId: 'local' });
    const other = q.createChatSession({ harness: 'claude', type: 'execution', userId: 'local' });
    let n = 0;
    const at = () => `2026-12-08T10:00:${String(++n).padStart(2, '0')}.000Z`;
    const emit = (sessionId: string, event: Record<string, unknown>) => {
      const input = parseStreamEvent(sessionId, {
        providerType: 'claude', sessionId: 'native', messageId: null, eventId: null, turnId: null, parentToolCallId: null, raw: {},
        timestamp: at(), ...event,
      } as never);
      expect(input).not.toBeNull();
      return q.insertChatEvent(input!)!;
    };
    emit(session.id, { type: 'plan', steps: [step('Find it', 'in_progress'), step('Fix it', 'pending')], explanation: null });
    emit(session.id, { type: 'assistant', text: 'Found it.' });
    emit(session.id, { type: 'plan', steps: [step('Find it', 'completed'), step('Fix it', 'in_progress')], explanation: 'Found the cause' });
    emit(other.id, { type: 'plan', steps: [step('Elsewhere', 'pending')], explanation: null });
    return { q, sessionId: session.id, emit };
  }

  it('is this chat\'s newest plan, stored as a system row the transcript skips', async () => {
    const { q, sessionId } = await seed();
    const row = q.getLatestPlanEvent(sessionId)!;
    expect([row.source, row.content]).toEqual(['system', 'plan']);
    expect(q.getVisiblePlan(sessionId)).toMatchObject({ explanation: 'Found the cause', steps: [{ title: 'Find it', status: 'completed' }, { title: 'Fix it', status: 'in_progress' }] });
  });

  it('is null for a chat that never wrote one', async () => {
    const { q } = await seed();
    const quiet = q.createChatSession({ harness: 'claude', type: 'execution', userId: 'local' });
    expect(q.getLatestPlanEvent(quiet.id)).toBeNull();
    expect(q.getVisiblePlan(quiet.id)).toBeNull();
    expect(q.closeChatPlan(quiet.id)).toBe(false);
  });

  it('ships only the plan to the browser', async () => {
    const { q, sessionId } = await seed();
    const { toChatEventDTOs } = await import('@/lib/api/dto/chat-event');
    const [only] = toChatEventDTOs([q.getLatestPlanEvent(sessionId)!]);
    expect(only!.raw).toEqual({ steps: [step('Find it', 'completed'), step('Fix it', 'in_progress')], explanation: 'Found the cause' });
  });

  it('closes the latest checklist once, and shows new work only what it adds or changes', async () => {
    const { q, sessionId, emit } = await seed();
    expect(q.closeChatPlan(sessionId)).toBe(true);
    expect(q.closeChatPlan(sessionId)).toBe(false);
    expect(q.getVisiblePlan(sessionId)).toBeNull();
    expect(q.getChatSession(sessionId)?.planClosedId).toBe(q.getLatestPlanEvent(sessionId)!.id);

    // Claude's list lasts the session: the new work's first step arrives with the old ones.
    emit(sessionId, { type: 'plan', steps: [step('Find it', 'completed'), step('Fix it', 'in_progress'), step('Update the docs', 'pending')], explanation: null });
    expect(q.getVisiblePlan(sessionId)?.steps).toEqual([step('Update the docs', 'pending')]);
    emit(sessionId, { type: 'plan', steps: [step('Find it', 'completed'), step('Fix it', 'completed'), step('Update the docs', 'in_progress')], explanation: null });
    expect(q.getVisiblePlan(sessionId)?.steps).toEqual([step('Fix it', 'completed'), step('Update the docs', 'in_progress')]);
  });

  it("shows a Codex chat's next checklist as written, even when it repeats the same steps", async () => {
    const { q, emit } = await seed();
    const codex = q.createChatSession({ harness: 'codex', type: 'execution', userId: 'local' }).id;
    const list = (done: number) => ['Run the tests', 'Fix the failures', 'Commit'].map((title, i) =>
      ({ id: String(i + 1), title, activeTitle: null, status: i < done ? 'completed' : i === done ? 'in_progress' : 'pending' }));
    emit(codex, { type: 'plan', steps: list(3), explanation: null });
    expect(q.closeChatPlan(codex)).toBe(true);
    expect(q.getVisiblePlan(codex)).toBeNull();
    for (const done of [0, 1, 2]) {
      emit(codex, { type: 'plan', steps: list(done), explanation: null });
      expect(q.getVisiblePlan(codex)?.steps).toEqual(list(done));
    }
  });

  it('reads a closed checklist by its event id, and only for a list that lasts the session', async () => {
    const { q, sessionId, emit } = await seed();
    const { getRawDb } = await import('@/lib/db');
    const db = getRawDb();
    q.closeChatPlan(sessionId);
    emit(sessionId, { type: 'plan', steps: [step('Find it', 'completed'), step('Fix it', 'in_progress'), step('Ship it', 'pending')], explanation: null });
    const codex = q.createChatSession({ harness: 'codex', type: 'execution', userId: 'local' }).id;
    emit(codex, { type: 'plan', steps: [step('Run it', 'completed')], explanation: null });
    q.closeChatPlan(codex);
    emit(codex, { type: 'plan', steps: [step('Run it', 'in_progress')], explanation: null });

    const reads = (chat: string) => {
      const prepare = vi.spyOn(db, 'prepare');
      expect(q.getVisiblePlan(chat)).not.toBeNull();
      const statements = prepare.mock.calls.map(([s]) => s).filter((s) => s.includes('chat_events'));
      prepare.mockRestore();
      return statements;
    };
    const claude = reads(sessionId);
    expect(claude).toHaveLength(2);
    const lookup = claude.find((s) => !s.includes('INDEXED BY'))!;
    const plan = (db.prepare(`EXPLAIN QUERY PLAN ${lookup}`).all('x') as { detail: string }[]).map((r) => r.detail);
    expect(plan).toEqual(['SEARCH chat_events USING INDEX sqlite_autoindex_chat_events_1 (id=?)']);
    expect(reads(codex)).toHaveLength(1);
  });

  it('reads the latest plan through the plan index, never a walk of the session', async () => {
    const { q, sessionId } = await seed();
    const { getRawDb } = await import('@/lib/db');
    const db = getRawDb();
    const prepare = vi.spyOn(db, 'prepare');
    q.getVisiblePlan(sessionId);
    const statements = prepare.mock.calls.map(([s]) => s);
    prepare.mockRestore();
    const sql = statements.find((s) => s.includes('"chat_events"') && s.includes('INDEXED BY'));
    expect(sql).toBeDefined();
    expect(statements.filter((s) => s.includes('chat_events'))).toHaveLength(1);
    const params = Array((sql!.match(/\?/g) ?? []).length).fill('x');
    const plan = (db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...params) as { detail: string }[]).map((r) => r.detail);
    expect(plan.some((line) => /^SEARCH chat_events USING (COVERING )?INDEX idx_chat_events_plan \(session_id=\?\)$/.test(line))).toBe(true);
    expect(plan).toContain('SEARCH chat_events USING INTEGER PRIMARY KEY (rowid=?)');
    expect(plan.some((line) => /SCAN chat_events|idx_chat_events_session/.test(line))).toBe(false);
  });
});
