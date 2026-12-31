/**
 * `sessions.askPullsGet`: where the pull requests a chat's ask names stand on
 * GitHub, and the ask that settles once they're merged
 * (docs/chat-status-lines.md, "Asks that are already done").
 */
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { createTestHome, type TestHome } from '@/test/fixtures/home';

const pullStates = vi.hoisted(() => vi.fn());
vi.mock('@/lib/github/review/github', () => ({ pullStates }));
vi.mock('@/lib/workspaces/access', () => ({ sessionAuthority: vi.fn(), executionOperationFailure: () => null }));

let home: TestHome;
beforeAll(async () => { home = await createTestHome(); });
afterAll(() => home.cleanup());
beforeEach(() => { pullStates.mockReset(); });

type Ref = { repo: string; number: number };
/** GitHub's answer: open with passing checks, unless it's named here. */
const github = (states: Record<string, string> = {}) => pullStates.mockImplementation(async (refs: Ref[]) => refs.flatMap((ref) => {
  const state = states[`${ref.repo}#${ref.number}`] ?? 'OPEN';
  return state === 'HIDDEN' ? [] : [{ ...ref, url: `https://github.com/${ref.repo}/pull/${ref.number}`, state, checks: 'SUCCESS' }];
}));

let next = 100;
/** A chat that made these pull requests, asking for this. Each test has its own numbers, since a merge is remembered. */
async function chat(line: (...n: number[]) => string, repos: string[]) {
  const q = await import('@/lib/db/queries');
  const { id } = q.createChatSession({ type: 'execution', harness: 'claude' });
  const made = repos.map((repo) => ({ repo, number: next++ }));
  q.recordHandoffPulls({ id: null as never, sourceChatSessionId: id, links: [], body: made.map((m) => `https://github.com/${m.repo}/pull/${m.number}`).join('\n'), walkthrough: null });
  q.setChatTurnStatus(id, { line: line(...made.map((m) => m.number)), needsYou: true, effort: 'quick', unblocks: null, at: new Date().toISOString() });
  return { id, keys: made.map((m) => `${m.repo}#${m.number}`), asks: () => q.getChatSession(id)?.turnStatus?.needsYou };
}
async function read(id: string) {
  const { GET } = await import('./ask-pulls');
  const result = await GET({ params: { id } }, { headers: new Headers() } as never);
  expect(result).toMatchObject({ ok: true, status: 200 });
  return (result as unknown as { data: { pulls: { number: number; state: string }[]; over: boolean } }).data;
}

it('reads every pull request the ask names, and a whole board in one request', async () => {
  const one = await chat((a, b) => `Merge app#${a} and site#${b}`, ['acme/app', 'acme/site']);
  const two = await chat((a) => `Merge #${a}`, ['acme/kit']);
  const none = await chat(() => 'Pick A or B', ['acme/kit']);
  github();
  const [first, second, third] = await Promise.all([read(one.id), read(two.id), read(none.id)]);
  expect(first.pulls.map((pull) => pull.state)).toEqual(['OPEN', 'OPEN']);
  expect([first.over, second.over, second.pulls.length]).toEqual([false, false, 1]);
  expect(third).toEqual({ pulls: [], over: false });
  expect(pullStates).toHaveBeenCalledTimes(1);
  expect([one.asks(), two.asks()]).toEqual([true, true]);
});

it('settles an ask that was only waiting on merges, once they are all in', async () => {
  const ask = await chat((a, b) => `Merge app#${a} and site#${b}`, ['acme/app', 'acme/site']);
  github({ [ask.keys[0]]: 'MERGED' });
  expect((await read(ask.id)).over).toBe(false);
  expect(ask.asks()).toBe(true);
  const { processState } = await import('@/lib/process-state');
  processState('board.askPulls', () => ({ seen: new Map() })).seen.clear();
  github({ [ask.keys[0]]: 'MERGED', [ask.keys[1]]: 'MERGED' });
  expect((await read(ask.id)).over).toBe(true);
  expect(ask.asks()).toBe(false);
});

it('leaves an ask for more than the merge to the person, and one closed without merging', async () => {
  const more = await chat((a) => `Merge #${a}, then restart`, ['acme/app']);
  const closed = await chat((a) => `Merge #${a}`, ['acme/app']);
  github({ [more.keys[0]]: 'MERGED', [closed.keys[0]]: 'CLOSED' });
  expect([(await read(more.id)).over, (await read(closed.id)).over]).toEqual([true, true]);
  expect([more.asks(), closed.asks()]).toEqual([true, true]);
});

it("says nothing it doesn't know: hidden, not the chat's, or GitHub not answering", async () => {
  const hidden = await chat((a, b) => `Merge app#${a} and site#${b}`, ['acme/app', 'acme/site']);
  const other = await chat((a) => `Merge #${a} and #9`, ['acme/app']);
  github({ [hidden.keys[0]]: 'MERGED', [hidden.keys[1]]: 'HIDDEN', [other.keys[0]]: 'MERGED' });
  expect([(await read(hidden.id)).over, (await read(other.id)).over]).toEqual([false, false]);
  const offline = await chat((a) => `Merge #${a}`, ['acme/app']);
  pullStates.mockRejectedValue(new Error('offline'));
  expect(await read(offline.id)).toEqual({ pulls: [], over: false });
  expect([hidden.asks(), other.asks(), offline.asks()]).toEqual([true, true, true]);
  // The next look asks again.
  github();
  expect((await read(offline.id)).pulls).toHaveLength(1);
});

it('knows at once about one merged from Ri, instead of going by what GitHub said a moment ago', async () => {
  const ask = await chat((a) => `Merge #${a}, then restart`, ['acme/app']);
  github();
  expect((await read(ask.id)).over).toBe(false);
  github({ [ask.keys[0]]: 'MERGED' });
  expect((await read(ask.id)).over).toBe(false);
  const { forgetPull } = await import('./ask-pulls');
  forgetPull(Number(ask.keys[0].split('#')[1]));
  expect((await read(ask.id)).over).toBe(true);
});
