/**
 * A reviewer reads the folder of the chat whose work it reviews, and what it
 * asks shows on that chat. Archiving the chat takes both away, so it ends the
 * review with it (docs/chat-lenses.md).
 */
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createTestHome, type TestHome } from '@/test/fixtures/home';

let home: TestHome;
let q: typeof import('@/lib/db/queries');

beforeEach(async () => {
  vi.stubEnv('RI_MIRROR_DISABLED', '1');
  home = await createTestHome({ prefix: 'ri-archive-ends-review-' });
  const identity = await import('@/lib/home/identity');
  identity.resetHomeIdentityCache();
  identity.ensureHomeIdentity();
  q = await import('@/lib/db/queries');
});

afterEach(async () => {
  (await import('@/lib/executor/adapter'))._resetExecutorState();
  (await import('@/lib/home/identity')).resetHomeIdentityCache();
  await home.cleanup();
  vi.unstubAllEnvs();
});

it('ends the review of a chat it archives, and no other', async () => {
  const { putUnderReview } = await import('@/test/fixtures/chat-under-review');
  const folder = path.join(home.root, 'reading-app');
  fs.mkdirSync(folder);
  const ws = q.createWorkspace({ name: 'Reading app', cwd: folder, isGit: false, filesToCopy: [], collapsed: false, skipLiveConfirm: false, browserEnabled: false });
  const chat = q.createExecutionWithChat({ workspaceId: ws.id, harness: 'claude', label: 'Build the reader' }).session;
  const other = q.createExecutionWithChat({ workspaceId: ws.id, harness: 'claude', label: 'Fix the reader' }).session;
  const ended = putUnderReview(chat).review;
  const kept = putUnderReview(other).review;

  const { archiveExecutionSession } = await import('@/lib/sessions/dispatch');
  expect((await archiveExecutionSession({ sessionId: chat.id }))?.status).toBe('archived');
  expect(q.getWorkResultAiReview(ended.id)).toMatchObject({ status: 'cancelled', statusReason: 'chat_archived' });
  expect(q.getWorkResultAiReview(kept.id)?.status).toBe('queued');
});

it('ends the review of one tab you close, and leaves the rest of its chat alone', async () => {
  const { putUnderReview } = await import('@/test/fixtures/chat-under-review');
  const ws = q.createWorkspace({ name: 'Reading app', cwd: home.root, isGit: false, filesToCopy: [], collapsed: false, skipLiveConfirm: false, browserEnabled: false });
  const first = q.createExecutionWithChat({ workspaceId: ws.id, harness: 'claude', label: 'Build the reader' }).session;
  const second = q.createChatSession({ harness: 'claude', type: 'execution', workspaceId: ws.id, executionId: first.executionId });
  const kept = putUnderReview(first).review;
  const ended = putUnderReview(second).review;

  const { closeExecutionChat } = await import('@/lib/sessions/close-chat');
  expect(await closeExecutionChat(second.id)).toEqual({ ok: true });
  expect(q.getWorkResultAiReview(ended.id)).toMatchObject({ status: 'cancelled', statusReason: 'chat_archived' });
  expect(q.getWorkResultAiReview(kept.id)?.status).toBe('queued');
});
