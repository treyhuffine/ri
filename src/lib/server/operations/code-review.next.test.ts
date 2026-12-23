// With Node's own timers this passed while it failed in every Home that had
// more than one page of handoffs.
import '@/test/next-timers';
import { createTestHome, type TestHome } from '@/test/fixtures/home';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import type { PullSummary } from '@/lib/github/review/types';

vi.mock('@/lib/github/review/github', async original => ({
  ...await original<typeof import('@/lib/github/review/github')>(), account: async () => 'sam',
}));

let home: TestHome;
beforeAll(async () => { home = await createTestHome(); });
afterAll(() => home.cleanup());

const ref = { repo: 'acme/tool', number: 7 };
const summary: PullSummary = {
  ...ref, url: 'https://github.com/acme/tool/pull/7', author: 'sam', title: 'Add tests', state: 'OPEN',
  updatedAt: new Date().toISOString(), draft: false, head: 'test', base: 'main', headSha: 'a'.repeat(40), baseSha: 'b'.repeat(40),
  checks: 'SUCCESS', decision: null, additions: 10, deletions: 2,
};

it('opens a pull request in a Home with pages of handoffs, and finds the chat behind the oldest', async () => {
  const q = await import('@/lib/db/queries');
  const { getRawDb } = await import('@/lib/db');
  q.savePull('sam', summary, {
    nodeId: 'node', body: 'description', createdAt: summary.updatedAt, labels: [], reviewers: [], runs: [], mergeable: 'MERGEABLE',
    canUpdate: true, mergeMethods: ['squash'], changedFiles: 1,
  }, 'tag');
  const handoff = (requestId: string, url: string) => {
    const sessionId = q.createChatSession({ type: 'execution', harness: 'codex', userId: 'local' }).id;
    q.createWorkResult({ userId: 'local', source: 'ai', sessionId }, {
      requestId, body: 'Ready to check', links: [{ kind: 'url', label: 'PR', url }],
    });
    return sessionId;
  };
  const first = handoff('first', summary.url);
  for (let i = 0; i < 110; i++) handoff('later-' + i, 'https://github.com/acme/other/pull/' + (i + 1));
  // As in a Home whose handoffs are older than Code review.
  getRawDb().prepare('DELETE FROM pull_request_chats').run();

  const { pull, own } = await import('./code-review');
  const opened = await pull(ref, true);
  expect(opened?.pull).toMatchObject({ number: 7, body: 'description' });
  expect(opened?.chats).toMatchObject([{ sessionId: first, source: 'handoff' }]);
  // Saved while open and in none of the person's lists since, so Ri can't say it still is.
  expect(await own({ sessionId: first })).toMatchObject([{ number: 7, title: 'Add tests', state: 'UNKNOWN' }]);
});
