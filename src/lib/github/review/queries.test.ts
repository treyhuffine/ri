import { createTestHome, type TestHome } from '@/test/fixtures/home';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import type { PullSummary } from './types';

let home: TestHome;
beforeAll(async () => { home = await createTestHome(); });
afterAll(() => home.cleanup());

const ref = { repo: 'acme/tool', number: 7 };
const summary: PullSummary = {
  ...ref, url: 'https://github.com/acme/tool/pull/7', author: 'sam', title: 'Add tests', state: 'OPEN',
  updatedAt: new Date().toISOString(), draft: false, head: 'test', base: 'main', headSha: 'a'.repeat(40), baseSha: 'b'.repeat(40),
  checks: 'PENDING', decision: null, additions: 10, deletions: 2,
};

it('isolates accounts, replaces membership, keeps details across activity and rejects them for a changed head', async () => {
  const q = await import('@/lib/db/queries');
  const at = () => new Date(Date.now() + 100).toISOString();
  q.saveInbox('sam', { authored: [summary], requested: [] }, at());
  expect(q.cachedInbox('sam').authored).toEqual([summary]);
  expect(q.cachedInbox('other').authored).toEqual([]);
  q.savePull('sam', summary, {
    nodeId: 'node', body: 'description', createdAt: at(), labels: [], reviewers: [], runs: [], mergeable: 'UNKNOWN',
    canUpdate: false, mergeMethods: [], changedFiles: 1,
  }, 'tag');
  expect(q.cachedPull('sam', ref)?.etag).toBe('tag');
  // A comment or label moves updatedAt without changing the code under review.
  q.saveInbox('sam', { authored: [{ ...summary, updatedAt: at() }], requested: [] }, at());
  expect(q.cachedPull('sam', ref)?.details?.body).toBe('description');
  expect(q.cachedPull('sam', ref)?.etag).toBe('tag');
  q.saveInbox('sam', { authored: [{ ...summary, headSha: 'c'.repeat(40) }], requested: [] }, at());
  expect(q.cachedPull('sam', ref)?.details).toBeNull();
  q.saveInbox('sam', { authored: [], requested: [] }, at());
  expect(q.cachedInbox('sam').authored).toEqual([]);
});

it('associates successful create calls and saved handoffs across repositories without scanning the transcript', async () => {
  const q = await import('@/lib/db/queries');
  const { getRawDb } = await import('@/lib/db');
  const sessionId = q.createChatSession({ type: 'execution', harness: 'codex', userId: 'local' }).id;
  const run = (cmd: string, content: string, error = false) => {
    q.insertChatEvent({ sessionId, role: 'assistant', source: 'tool_call', toolName: 'exec_command', toolInput: { cmd }, externalToolCallId: cmd });
    q.insertChatEvent({ sessionId, role: 'tool', source: 'tool_result', content, toolIsError: error, externalToolCallId: cmd });
  };
  run('gh pr view', summary.url);
  run('gh pr create --draft', summary.url, true);
  expect(q.pullChats(ref, [])).toEqual([]);
  const db = getRawDb();
  const prepare = vi.spyOn(db, 'prepare');
  run('gh pr create', summary.url + '\nhttps://github.com/Acme/site/pull/7');
  const lookup = prepare.mock.calls.map(([sql]) => sql).find(sql => sql.includes('"external_tool_call_id" = ?'));
  prepare.mockRestore();
  expect(lookup).toBeDefined();
  const plan = db.prepare('EXPLAIN QUERY PLAN ' + lookup).all(...Array(lookup!.split('?').length - 1).fill(null));
  expect(plan).toMatchObject([{ detail: 'SEARCH chat_events USING INDEX idx_chat_events_tool_call_id (external_tool_call_id=?)' }]);
  expect(q.pullChats({ ...ref, repo: 'acme/site' }, [])).toMatchObject([{ sessionId, source: 'created' }]);
  const { result } = q.createWorkResult({ userId: 'local', source: 'ai', sessionId }, {
    requestId: 'review-result', body: 'Ready to check', links: [{ kind: 'url', label: 'PR', url: summary.url }],
  });
  expect(q.pullChats(ref, [])).toMatchObject([{ sessionId, source: 'created', resultId: result.id }]);
  db.prepare("DELETE FROM pull_request_chats WHERE source = 'handoff'").run();
  q.indexHandoffPage();
  expect(q.pullChats(ref, [])).toMatchObject([{ sessionId, resultId: result.id }]);
});

it('finds what every tab of a chat made, or an agent, and nothing of anyone else\'s', async () => {
  const q = await import('@/lib/db/queries');
  const { getRawDb } = await import('@/lib/db');
  const agent = q.createWorkspace({ name: 'Tools', slug: 'tools', cwd: '/tmp/tools', isGit: false });
  const execution = q.createExecution({ workspaceId: agent.id, userId: 'local' });
  const chat = (over: object) => q.createChatSession({ type: 'execution', harness: 'codex', userId: 'local', ...over }).id;
  const [one, two] = [1, 2].map(() => chat({ workspaceId: agent.id, executionId: execution.id }));
  const [sibling, stranger] = [chat({ workspaceId: agent.id }), chat({})];
  const handoff = (sessionId: string, number: number) => q.createWorkResult({ userId: 'local', source: 'ai', sessionId }, {
    requestId: sessionId + number, body: 'Ready', links: [{ kind: 'url', label: 'PR', url: 'https://github.com/Acme/kit/pull/' + number }],
  });
  for (const [sessionId, number] of [[one, 21], [two, 21], [two, 22], [sibling, 23], [stranger, 24]] as const) handoff(sessionId, number);
  const made = { ...summary, repo: 'Acme/kit', number: 21, url: 'https://github.com/Acme/kit/pull/21', title: 'Kept' };
  q.saveInbox('sam', { authored: [made], requested: [] }, new Date(Date.now() + 1000).toISOString());
  const numbers = (owner: Parameters<typeof q.ownPulls>[1], viewer = 'sam') => q.ownPulls(viewer, owner).map(pull => pull.number).sort();
  expect(numbers({ sessionId: one })).toEqual([21, 22]);
  expect(numbers({ workspaceId: agent.id })).toEqual([21, 22, 23]);
  expect(numbers({ sessionId: stranger })).toEqual([24]);
  expect(q.ownPulls('sam', { sessionId: one })).toEqual(expect.arrayContaining([
    expect.objectContaining({ repo: 'Acme/kit', number: 21, title: 'Kept', state: 'OPEN' }),
    { repo: 'acme/kit', number: 22, url: 'https://github.com/acme/kit/pull/22', state: 'UNKNOWN' },
  ]));
  // Another account's copy is never shown.
  expect(q.ownPulls('other', { sessionId: one }).every(pull => !pull.title)).toBe(true);
  const prepare = vi.spyOn(getRawDb(), 'prepare');
  q.ownPulls('sam', { workspaceId: agent.id });
  const read = prepare.mock.calls.map(([sql]) => sql).find(sql => sql.includes('"pull_request_chats"'))!;
  prepare.mockRestore();
  const plan = getRawDb().prepare('EXPLAIN QUERY PLAN ' + read).all(...Array(read.split('?').length - 1).fill(null)) as { detail: string }[];
  expect(plan.filter(step => step.detail.startsWith('SCAN')).map(step => step.detail).join()).not.toMatch(/chat_sessions|pull_requests/);
});

it('limits the read actions to personal Home callers and rejects issue links', async () => {
  const { runAction } = await import('@/lib/actions/dispatch');
  for (const name of ['list_pull_requests', 'get_pull_request'] as const) {
    const args = name === 'list_pull_requests' ? {} : { url: summary.url };
    const blocked = await runAction(name, args, { remote: true, caller: { location: 'elsewhere' } });
    expect(blocked.error?.code).toBe('unsupported');
  }
  const issue = await runAction('get_pull_request', { url: 'https://github.com/acme/tool/issues/7' }, { remote: false });
  expect(issue.error?.code).toBe('invalid_params');
});
