/**
 * Who hears about a message sent mid-turn, from the events agentex reports.
 * The items are from a real Codex 0.177.3 run.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { StreamEvent } from '@agentex/agent';
import type { ChatSessionRecord } from '@/db/types';
import * as q from '@/lib/db/queries';
import { inTransaction } from '@/lib/effects/after-commit';
import { applyChatEvent } from '@/lib/executor/apply';
import { createTestHome, type TestHome } from '@/test/fixtures/home';
import type { NotificationEvent } from '@/lib/notifications/types';
import { parseStreamEvent } from '@/lib/runner/parse';

const queued = vi.hoisted(() => [] as NotificationEvent[]);
vi.mock('@/lib/notifications/notify', async (actual) => ({
  ...(await actual<typeof import('@/lib/notifications/notify')>()),
  queueNotification: (event: NotificationEvent) => { queued.push(event); return null; },
}));

let home: TestHome;
let chat: ChatSessionRecord;
beforeEach(async () => {
  queued.length = 0;
  home = await createTestHome({ prefix: 'ri-mid-turn-' });
  const workspace = q.createWorkspace({ name: 'App', cwd: home.root, isGit: false, filesToCopy: [] });
  chat = q.createExecutionWithChat({ workspaceId: workspace.id, harness: 'codex', label: 'Watch the release' }).session;
});
afterEach(async () => { await home.cleanup(); });

const base = {
  providerType: 'codex', sessionId: 'thread-1', messageId: null, eventId: null, turnId: 'turn-1', parentToolCallId: null,
  timestamp: '2026-12-25T06:05:41.792Z',
};
const item = (method: string, value: Record<string, unknown>) => ({ method, params: { threadId: 'thread-1', turnId: 'turn-1', item: value } });
const message = (text: string, extra: Record<string, unknown> = {}) => ({
  ...base, type: 'assistant', text, phase: 'final_answer',
  raw: item('item/completed', { type: 'agentMessage', id: 'item_7', text, phase: 'final_answer', delivery: 'async', ...extra }),
}) as unknown as StreamEvent;
const store = (event: StreamEvent) => inTransaction((after) => applyChatEvent(parseStreamEvent(chat.id, event)!, { cumulative: false, runId: null }, after));

describe('a message sent while the turn goes on', () => {
  it('pings when it lands, and marks the chat unread', () => {
    const before = q.getChatSession(chat.id)!.lastOutcomeEventAt;
    store(message('Staging is **green**. I\'ll look again at 6.'));
    const row = q.listChatEvents(chat.id).at(-1)!;
    expect(row).toMatchObject({ source: 'agent', content: 'Staging is **green**. I\'ll look again at 6.' });
    expect(queued).toEqual([expect.objectContaining({
      type: 'agent.message', title: 'Watch the release', body: 'Staging is green. I\'ll look again at 6.', url: `/?session=${chat.id}`, dedupeKey: `mid-turn:${row.id}`,
    })]);
    expect(q.getChatSession(chat.id)!.lastOutcomeEventAt).not.toBe(before);
  });

  it('needs the person when it asks', () => {
    store(message('Which branch should I release?\n- main\n- next', { questions: [{ title: 'Which branch should I release?', options: ['main', 'next'] }] }));
    expect(queued).toEqual([expect.objectContaining({ type: 'execution.needs_input', title: 'Needs you · Watch the release', fullBody: 'Which branch should I release?\n\n• main\n• next' })]);
  });

  it('is not what an ordinary answer is, or a replay of an old device\'s history', () => {
    store(message('All done.', { delivery: undefined }));
    applyChatEvent(parseStreamEvent(chat.id, message('From before.'))!, { cumulative: false, runId: null });
    expect(queued).toEqual([]);
  });
});
