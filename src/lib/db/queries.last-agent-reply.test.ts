/**
 * `lastAgentReply`: the start of what a chat's agent said last, on Board's
 * cards. Covers whose words count, and that it reads a few rows off the
 * message index, since every card on screen asks and `chat_events` is the big
 * table.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { getDb, getRawDb, resetDb } from '@/lib/db';
import { createChatSession, insertChatEvent, lastAgentReply } from '@/lib/db/queries';

let root: string;
beforeEach(() => {
  resetDb();
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'ri-last-reply-'));
  vi.stubEnv('RI_ROOT', root);
  vi.stubEnv('RI_DB_PATH', path.join(root, 'data.db'));
  vi.stubEnv('RI_MIRROR_DISABLED', '1');
  getDb();
});
afterEach(() => {
  resetDb();
  vi.unstubAllEnvs();
  fs.rmSync(root, { recursive: true, force: true });
});

function chat() {
  const { id: sessionId } = createChatSession({ type: 'coordinator', harness: 'claude', label: 'Work', status: 'active' });
  let minute = 0;
  const at = () => new Date(Date.UTC(2026, 11, 1, 10, minute++)).toISOString();
  return {
    sessionId,
    says: (content: string, extra: object = {}) => insertChatEvent({ sessionId, role: 'assistant', source: 'agent', content, createdAt: at(), ...extra }),
    writes: (content: string) => insertChatEvent({ sessionId, role: 'user', source: 'user', content, createdAt: at() }),
    uses: (toolName: string) => insertChatEvent({ sessionId, role: 'assistant', source: 'tool_call', content: '', toolName, toolInput: {}, createdAt: at() }),
  };
}

it("is the agent's newest words, not the person's, a tool's or a subagent's", () => {
  const c = chat();
  expect(lastAgentReply(c.sessionId)).toBeNull();
  c.says('Looking into it.');
  c.says('Fixed. Want me to open a PR?');
  c.uses('Bash');
  c.says('I read 14 files.', { externalParentToolCallId: 'task-1' });
  c.says('   ');
  c.says('No response requested.');
  c.writes('Yes please');
  expect(lastAgentReply(c.sessionId)).toBe('Fixed. Want me to open a PR?');
});

it('reads a few rows off the message index', () => {
  const c = chat();
  c.says('Done.');
  const db = getRawDb();
  const prepare = vi.spyOn(db, 'prepare');
  lastAgentReply(c.sessionId);
  const statement = prepare.mock.calls.map(([sql]) => sql).find((sql) => sql.includes('chat_events'))!;
  prepare.mockRestore();
  const params = Array.from({ length: statement.match(/\?/g)?.length ?? 0 }, () => null);
  const plan = (db.prepare(`EXPLAIN QUERY PLAN ${statement}`).all(...params) as { detail: string }[]).map((row) => row.detail);
  expect(plan).toEqual(['SEARCH chat_events USING INDEX idx_chat_events_artifact_message (session_id=?)']);
  expect(statement).toMatch(/limit \?/i);
});
