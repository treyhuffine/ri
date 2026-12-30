/**
 * The whole way round, on the real executor and the real delivery with only
 * the model faked: a person asks for a review, the chat's agent requests it
 * and ends its turn, the reviewer reports, and the agent hears what it found
 * in a turn of its own (docs/handoffs.md).
 */
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { createTestHome, type TestHome } from '@/test/fixtures/home';
import { installFakeHarness, type FakeHarness, type FakeTurn } from '@/test/fixtures/fake-harness';
import type { OperationContext } from '@/lib/server/operation';
import { verifySessionCredential } from '@/lib/actions/session-credential';
import { isSessionUnread } from '@/lib/utils/session-sort';
import * as q from '@/lib/db/queries';

const bridge = vi.hoisted(() => ({ fetch: vi.fn() }));
vi.mock('@/lib/actions/server-client', async (original) => ({ ...await original<object>(), serverFetch: bridge.fetch }));

let home: TestHome | undefined;
let harness: FakeHarness | undefined;
afterEach(async () => {
  await (await import('@/lib/coordination/service')).stopAgentCoordination();
  const executor = await import('@/lib/executor/adapter');
  await vi.waitFor(() => expect(executor.listRunningSessions()).toHaveLength(0));
  executor._resetExecutorState();
  harness?.restore();
  await home?.cleanup();
});

async function setup() {
  home = await createTestHome({ prefix: 'ri-review-return-' });
  harness = installFakeHarness('claude');
  (await import('@/lib/home/identity')).ensureHomeIdentity();
  (await import('./capabilities')).setWorkResultCapabilities({ handoffsEnabled: true, aiReviewEnabled: true });
  const folder = path.join(home.root, 'project');
  fs.mkdirSync(folder);
  const workspace = q.createWorkspace({ name: 'Frontend', cwd: folder, isGit: false, browserEnabled: false });
  const chat = q.createExecutionWithChat({ workspaceId: workspace.id, harness: 'claude', label: 'Weekly repeat' }).session;
  const { runAction } = await import('@/lib/actions/dispatch');
  const [reports, reviews, reviewReports] = await Promise.all([
    import('@/app/api/results/reports/route'), import('@/app/api/results/[id]/reviews/route'), import('@/app/api/results/review-reports/route'),
  ]);
  bridge.fetch.mockImplementation(async (route: string, init: RequestInit) => {
    const request = new Request(`http://localhost:42241/api${route}`, init) as never;
    const id = /^\/results\/([^/]+)\/reviews$/.exec(route)?.[1];
    const response = id ? await reviews.POST(request, { params: Promise.resolve({ id }) } as never)
      : await (route === '/results/reports' ? reports : reviewReports).POST(request);
    const data = await response.json();
    if (!response.ok) throw new Error(JSON.stringify(data));
    return data;
  });
  const { POST, POSTInput } = await import('@/lib/server/operations/sessions/[id]/messages');
  const url = 'http://localhost:42241/api/sessions/send';
  const context: OperationContext = { url, nextUrl: new URL(url), headers: new Headers(), signal: new AbortController().signal };
  /** An agent's own call, signed as the chat its turn runs in. */
  async function act<T>(turn: FakeTurn, name: string, input: object): Promise<T> {
    const answer = await runAction(name, input, { remote: true, actor: { source: 'ai', sessionId: chatOf(turn) } });
    if (!answer.ok) throw new Error(JSON.stringify(answer.error));
    return answer.result as T;
  }
  return { chat, act, send: (content: string) => POST(POSTInput.parse({ params: { id: chat.id }, body: { content } }), context) };
}

const chatOf = (turn: FakeTurn) => verifySessionCredential(turn.session.ctx.env?.RI_SESSION_CREDENTIAL, home!.token)!;

it('brings what the reviewer found back to the agent that asked, once, and its reply is what you read', async () => {
  const { chat, act, send } = await setup();
  const heard: string[] = [];
  let asked: { next?: string } = {};
  harness!.onTurn(async (turn) => {
    const id = chatOf(turn);
    const review = q.getWorkResultAiReviewForSession(id);
    if (review) {
      await act(turn, 'report_result_review', { request_id: 'found', review_id: review.id, body: 'A task due on the 31st skips short months.' });
      await turn.say('The review is saved.');
    } else if (turn.message.includes('have another agent review it')) {
      const { result_id } = await act<{ result_id: string }>(turn, 'report_result', { request_id: 'built', title: 'Tasks repeat weekly', body: 'Tasks can repeat weekly.' });
      asked = await act(turn, 'request_result_review', { request_id: 'review', result_id });
      await turn.say('The review is running.');
    } else {
      heard.push(turn.message);
      await turn.say('It found one real problem. I fixed it.');
    }
  });
  await send('Add a weekly repeat, then have another agent review it.');
  const { drainAgentCoordination } = await import('@/lib/coordination/service');
  const replies = () => q.listChatEvents(chat.id).filter((event) => event.source === 'agent').map((event) => event.content);
  await vi.waitFor(async () => { await drainAgentCoordination(); expect(replies()).toHaveLength(2); }, { timeout: 15_000, interval: 50 });

  expect(asked.next).toContain('End your turn now');
  expect(heard).toHaveLength(1);
  expect(heard[0]).toContain('A task due on the 31st skips short months.');
  expect(heard[0]).toContain('"Tasks repeat weekly"');
  // In the order a person reads it: the ask, the answer, what came back, what the agent made of it.
  const read = q.listChatEvents(chat.id).filter((event) => ['user', 'agent', 'error'].includes(event.source));
  expect(read.map((event) => event.source)).toEqual(['user', 'agent', 'error', 'agent']);
  expect(read[2].raw).toMatchObject({ agentCoordination: { content: 'A task due on the 31st skips short months.', review: { outcome: 'completed', by: expect.stringContaining('Claude Code') } } });
  expect(replies()).toEqual(['The review is running.', 'It found one real problem. I fixed it.']);
  expect(isSessionUnread(q.getChatSession(chat.id)!)).toBe(true);
  expect(q.listChatsUnderReview()).toEqual([]);
  await drainAgentCoordination();
  expect(heard).toHaveLength(1);
}, 30_000);

it('tells the agent when the reviewer ends without a report', async () => {
  const { chat, act, send } = await setup();
  const heard: string[] = [];
  harness!.onTurn(async (turn) => {
    if (q.getWorkResultAiReviewForSession(chatOf(turn))) await turn.say('I looked at it.');
    else if (turn.message.includes('Review it')) {
      const { result_id } = await act<{ result_id: string }>(turn, 'report_result', { request_id: 'built', title: 'Tasks repeat weekly', body: 'Tasks can repeat weekly.' });
      await act(turn, 'request_result_review', { request_id: 'review', result_id });
      await turn.say('The review is running.');
    } else { heard.push(turn.message); await turn.say('Nobody reviewed it.'); }
  });
  await send('Review it.');
  const { drainAgentCoordination } = await import('@/lib/coordination/service');
  await vi.waitFor(async () => { await drainAgentCoordination(); expect(heard).toHaveLength(1); }, { timeout: 15_000, interval: 50 });
  expect(heard[0]).toContain('The review ended without a report. There are no findings.');
  await vi.waitFor(() => expect(q.listChatEvents(chat.id).at(-1)?.source).toBe('result'));
}, 30_000);
