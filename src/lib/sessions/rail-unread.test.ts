import { afterEach, beforeEach, expect, it } from 'vitest';
import { createTestHome, type TestHome } from '@/test/fixtures/home';
import { getRawDb } from '@/lib/db';
import * as q from '@/lib/db/queries';
import { GET } from '@/lib/server/operations/sessions/rail';
import { operationContext, unwrapOperation } from '@/lib/server/operation';
import { railActivityBuckets } from './activity-buckets';
import { railCounts, unreadTabId } from './rail-unread';

let home: TestHome;
beforeEach(async () => { home = await createTestHome(); });
afterEach(async () => { await home.cleanup(); });

const at = (minute: number) => `2026-11-06T10:0${minute}:00.000Z`;
const empty = new Set<string>();
async function rail() {
  const request = new Request('http://localhost/api/sessions/rail');
  return unwrapOperation(await GET({}, operationContext(request, {}, '/sessions/rail'))).sessions;
}

it('keeps one row while unread replies and explicit marks each open their own tab', async () => {
  const workspaceId = q.createWorkspace({ name: 'Launch', cwd: home.root, isGit: false }).id;
  const { execution, session } = q.createExecutionWithChat({ workspaceId, harness: 'codex', label: 'Launch' });
  const tab = { workspaceId, executionId: execution.id, type: 'execution', harness: 'codex', userId: 'local' } as const;
  const reply = q.createChatSession({ ...tab, label: 'Review', startedAt: at(1), lastOutcomeEventAt: at(1) });
  const marked = q.createChatSession({ ...tab, label: 'Copy', startedAt: at(2), unreadMarkerAt: at(2) });
  q.createChatSession({ ...tab, status: 'archived', lastOutcomeEventAt: at(3) });
  q.createChatSession({ ...tab, surfaceKind: 'result_review', lastOutcomeEventAt: at(4) });
  q.updateChatSession(session.id, { lastActivityAt: at(5), lastOutcomeEventAt: at(5), lastViewedAt: at(6) });

  const rows = await rail();
  expect(rows.map(r => r.id)).toEqual([session.id]);
  const row = rows[0]!;
  expect(row.otherTabs?.map(t => t.id)).toEqual([marked.id, reply.id]);
  expect(row.otherTabs?.[0]).not.toHaveProperty('execution');
  const live = new Set([session.id]);
  expect(railCounts(rows, empty, live)).toEqual({ needs: 0, unread: 1, working: 1 });
  expect(unreadTabId(row, empty, live)).toBe(marked.id);
  const buckets = railActivityBuckets(rows, empty, live);
  expect(buckets.working.map(s => s.id)).toEqual([session.id]);
  expect(buckets.unread.map(s => s.id)).toEqual([marked.id, reply.id]);
  expect(unreadTabId(row, new Set([marked.id]), live)).toBe(reply.id);
  expect(unreadTabId(row, empty, new Set([marked.id, reply.id]))).toBeUndefined();
  const returned = { ...row, otherTabs: row.otherTabs!.map(t => ({ ...t, answerReturnedAt: at(4) })) };
  expect(unreadTabId(returned, empty, live)).toBeUndefined();
  expect(railActivityBuckets([returned], empty, live).unread).toEqual([]);

  q.markSessionRead(marked.id);
  expect(unreadTabId((await rail())[0]!, empty, live)).toBe(reply.id);
  q.markSessionRead(reply.id);
  expect(unreadTabId((await rail())[0]!, empty, live)).toBeUndefined();
});

it('uses the execution and status index for active siblings without reading the transcript', () => {
  const plan = getRawDb().prepare('EXPLAIN QUERY PLAN ' + q.RAIL_SIBLING_TABS_SQL)
    .all('{"execution":"primary"}') as { detail: string }[];
  const detail = plan.map(step => step.detail).join('\n');
  expect(detail).toContain('SEARCH s USING INDEX idx_chat_sessions_execution_status_activity (execution_id=? AND status=?)');
  expect(detail).not.toMatch(/SCAN s\b|chat_events/);
});
