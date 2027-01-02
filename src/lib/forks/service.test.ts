/**
 * Forking from the message to the harness: real messages through the real
 * runner and a scripted harness, then the operations the screens call.
 */
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CreateChatEventInput } from '@/db/types';
import { createTestHome, type TestHome } from '@/test/fixtures/home';
import type { FakeHarness } from '@/test/fixtures/fake-harness';

let home: TestHome;
let fake: FakeHarness;
let q: typeof import('@/lib/db/queries');
let executor: typeof import('@/lib/executor/adapter');
let folder: string;
let chat: string;

beforeEach(async () => {
  home = await createTestHome({ prefix: 'ri-forks-' });
  vi.stubEnv('CLAUDE_CONFIG_DIR', path.join(home.root, 'claude'));
  const identity = await import('@/lib/home/identity');
  identity.resetHomeIdentityCache();
  identity.ensureHomeIdentity();
  q = await import('@/lib/db/queries');
  executor = await import('@/lib/executor/adapter');
  folder = path.join(home.root, 'project');
  fs.mkdirSync(folder);
  fake = (await import('@/test/fixtures/fake-harness')).installFakeHarness('claude');
  fake.onTurn((turn) => turn.say(`ok: ${turn.message.split('\n').at(-1)}`));
  chat = newChat('claude');
});

afterEach(async () => {
  for (const session of fake.sessions) await session.close();
  fake.restore();
  executor._resetExecutorState();
  (await import('@/lib/turn-snapshots/windows'))._resetWindows();
  (await import('@/lib/home/identity')).resetHomeIdentityCache();
  vi.unstubAllEnvs();
  await home.cleanup();
});

function newChat(harness: 'claude' | 'codex' | 'cursor', label: string | null = 'Calendar') {
  const workspace = q.createWorkspace({ name: 'Project', cwd: folder, isGit: false, filesToCopy: [], status: 'active' });
  return q.createExecutionWithChat({ workspaceId: workspace.id, harness, label }).session.id;
}

/** Send a message through the runner and wait for its reply. Claude Code would have saved the conversation by then. */
async function say(sessionId: string, content: string) {
  const event = q.insertChatEvent({ sessionId, role: 'user', source: 'user', content })!;
  await executor.dispatch(sessionId, content, { sourceEventId: event.id, actor: { source: 'human' } });
  await vi.waitFor(() => expect(executor.isRunning(sessionId)).toBe(false), 10_000);
  const saved = path.join(home.root, 'claude', 'projects', 'project');
  fs.mkdirSync(saved, { recursive: true });
  fs.writeFileSync(path.join(saved, `${fake.latest().sessionId}.jsonl`), '{"type":"system","subtype":"init"}\n');
  return { message: event, reply: q.listChatEvents(sessionId).filter((each) => each.source === 'agent').at(-1)! };
}

async function post(sessionId: string, body: Record<string, unknown>) {
  const { POST } = await import('@/app/api/sessions/[id]/new-chat/route');
  const response = await POST(new Request('http://localhost/api/sessions/x/new-chat', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  }) as never, { params: Promise.resolve({ id: sessionId }) });
  return { status: response.status, body: await response.json() };
}
async function fork(sessionId: string, eventId: string, edit = false): Promise<string> {
  const { status, body } = await post(sessionId, { fork: { eventId, edit } });
  expect(body).toMatchObject({ session: { id: expect.any(String) } });
  expect(status).toBe(200);
  return body.session.id;
}

async function history(sessionId: string, input: { before?: string; limit?: number } = {}) {
  const { forksRouter } = await import('./router');
  const api = forksRouter.createCaller({ request: new Request('http://localhost/api/trpc'), key: { apiKeyId: 'test', scope: 'viewer', location: 'home', workerDeviceId: null, sessionChatId: null } as never });
  return api.history({ sessionId, ...input });
}
/** What was said, by the person and the agent, in the order it shows. */
const said = (events: Array<{ source: string; content: string | null }>) => events.filter((each) => each.source === 'user' || each.source === 'agent').map((each) => each.content);

describe('forking from a reply', () => {
  it('opens a chat with the conversation up to there, and its harness copies it with the first message', async () => {
    const one = await say(chat, 'one');
    await say(chat, 'two');
    const original = fake.latest().sessionId;
    const events = q.listChatEvents(chat).length;

    const forked = await fork(chat, one.reply.id);
    expect(said((await history(forked)).events)).toEqual(['one', 'ok: one']);
    expect(q.listChatEvents(forked)).toEqual([]);
    expect(fake.sessions).toHaveLength(1);

    await say(forked, 'three');
    const copy = fake.latest();
    expect(copy.ctx.sessionParams).toEqual({ sessionId: original });
    expect(copy.ctx.config?.extraArgs).toEqual(expect.arrayContaining(['--fork-session', '--resume-session-at', one.reply.externalEventId]));
    expect(copy.received[0]).toContain('went back to this point of the conversation in Ri');
    expect(copy.messages).toHaveLength(1);
    // Its conversation is its own from here, and the original's is as it was.
    expect(q.getChatSession(forked)!.externalSessionId).toBe(copy.sessionId);
    expect(copy.sessionId).not.toBe(original);
    expect(q.getChatSession(chat)!.externalSessionId).toBe(original);
    expect(q.listChatEvents(chat)).toHaveLength(events);
    expect(said(q.listChatEvents(forked))).toEqual(['three', 'ok: three']);
  });

  it('copies once: later messages, and one after a restart, go on in the fork\'s own conversation', async () => {
    const { reply } = await say(chat, 'one');
    const forked = await fork(chat, reply.id);
    await say(forked, 'two');
    const copy = fake.latest();
    await say(forked, 'three');
    expect(fake.latest()).toBe(copy);
    expect(copy.received[1]).not.toContain('went back to this point');

    await executor.close(forked);
    await say(forked, 'four');
    expect(fake.latest()).not.toBe(copy);
    expect(fake.latest().ctx.sessionParams).toEqual({ sessionId: copy.sessionId });
    expect(fake.latest().ctx.config?.extraArgs ?? []).not.toContain('--fork-session');
    expect(fake.latest().received[0]).not.toContain('went back to this point');
  });

  it('keeps everything the agent did before the next message, whichever of its replies was picked', async () => {
    fake.onTurn(async (turn) => { await turn.say('first'); await turn.say('second'); });
    await say(chat, 'one');
    const [first, second] = q.listChatEvents(chat).filter((each) => each.source === 'agent');
    await say(chat, 'two');
    const forked = await fork(chat, first!.id);
    expect(said((await history(forked)).events)).toEqual(['one', 'first', 'second']);
    expect(q.getChatSession(forked)!.forkedFrom!.native!.eventId).toBe(second!.externalEventId);
  });

  it('is named by its own first message, not by the name its copy came with', async () => {
    const { reply } = await say(chat, 'one');
    const forked = await fork(chat, reply.id);
    expect(q.adoptNativeChatSessionLabel(forked, 'Calendar')).toBeNull();
    expect(q.getChatSession(forked)!.label).toBeNull();
    q.setGeneratedChatSessionLabel(forked, { label: 'Week view', source: 'native', expectedRevision: 0 });
    expect(q.adoptNativeChatSessionLabel(forked, 'Renamed in Claude')).toMatchObject({ label: 'Renamed in Claude' });
  });

  it('stays when another chat is opened from it before anything is sent', async () => {
    const { reply } = await say(chat, 'one');
    const forked = await fork(chat, reply.id);
    expect((await post(forked, {})).status).toBe(200);
    expect(q.getChatSession(forked)).toBeTruthy();
  });
});

describe('editing a message', () => {
  it('starts from just before it, with nothing of it in the conversation', async () => {
    const one = await say(chat, 'one');
    const two = await say(chat, 'two');
    const forked = await fork(chat, two.message.id, true);
    expect(q.getChatSession(forked)!.forkedFrom).toMatchObject({ sessionId: chat, beforeEventId: two.message.id, edited: true });
    expect(said((await history(forked)).events)).toEqual(['one', 'ok: one']);
    await say(forked, 'two, again');
    expect(fake.latest().ctx.config?.extraArgs).toEqual(expect.arrayContaining(['--resume-session-at', one.reply.externalEventId]));
  });

  it('starts a new conversation when it was the first', async () => {
    const one = await say(chat, 'one');
    const forked = await fork(chat, one.message.id, true);
    expect(q.getChatSession(forked)!.forkedFrom).toMatchObject({ history: null, native: null });
    expect(await history(forked)).toEqual({ events: [], before: null });
    await say(forked, 'one, again');
    expect(fake.latest().ctx.sessionParams).toBeUndefined();
    expect(fake.latest().ctx.config?.extraArgs ?? []).not.toContain('--fork-session');
    expect(fake.latest().received[0]).not.toContain('went back to this point');
  });

  it('leaves out a message before it that never got an answer, on screen and in the conversation alike', async () => {
    await say(chat, 'one');
    q.insertChatEvent({ sessionId: chat, role: 'user', source: 'user', content: 'never answered' });
    const three = await say(chat, 'three');
    const forked = await fork(chat, three.message.id, true);
    expect(said((await history(forked)).events)).toEqual(['one', 'ok: one']);
  });
});

describe('a fork of a fork', () => {
  it('shows what each chat it came through had, a page at a time, and copies from the one before it', async () => {
    const one = await say(chat, 'one');
    await say(chat, 'two');
    const first = await fork(chat, one.reply.id);
    const three = await say(first, 'three');
    await say(first, 'four');
    const second = await fork(first, three.reply.id);

    const all = await history(second);
    expect(said(all.events)).toEqual(['one', 'ok: one', 'three', 'ok: three']);
    expect(all.before).toBeNull();
    expect(new Set(all.events.map((each) => each.sessionId))).toEqual(new Set([chat, first]));

    const pages: typeof all.events = [];
    for (let before: string | undefined, turns = 0; ; turns++) {
      const page = await history(second, { before, limit: 2 });
      expect(page.events.length).toBeLessThanOrEqual(2);
      pages.unshift(...page.events);
      if (!page.before || turns > 20) break;
      before = page.before;
    }
    expect(pages.map((each) => each.id)).toEqual(all.events.map((each) => each.id));

    await say(second, 'five');
    expect(fake.latest().ctx.sessionParams).toEqual({ sessionId: q.getChatSession(first)!.externalSessionId });
  });

  it('forks from a message it only shows, straight from the chat that has it', async () => {
    const one = await say(chat, 'one');
    const two = await say(chat, 'two');
    const first = await fork(chat, two.reply.id);
    const second = await fork(first, one.reply.id);
    expect(q.getChatSession(second)!.forkedFrom).toMatchObject({ sessionId: chat, native: { sessionId: q.getChatSession(chat)!.externalSessionId } });
    // Editing the first message of a fork goes back to where the fork itself began.
    const own = await say(first, 'three');
    const edited = await fork(first, own.message.id, true);
    expect(said((await history(edited)).events)).toEqual(['one', 'ok: one', 'two', 'ok: two']);
    expect(q.getChatSession(edited)!.forkedFrom!.native).toEqual(q.getChatSession(first)!.forkedFrom!.native);
  });
});

describe('what can\'t be forked', () => {
  const event = (sessionId: string, input: Partial<CreateChatEventInput>) => q.insertChatEvent({ sessionId, role: 'assistant', source: 'agent', content: 'text', ...input } as CreateChatEventInput)!;

  it('refuses a message from somewhere else, one that\'s gone, and the wrong kind', async () => {
    const one = await say(chat, 'one');
    const other = newChat('claude');
    expect((await post(other, { fork: { eventId: one.reply.id } })).status).toBe(404);
    expect((await post(chat, { fork: { eventId: 'gone' } })).status).toBe(404);
    expect((await post(chat, { fork: { eventId: one.reply.id, edit: true } })).status).toBe(400);
    expect((await post(chat, { fork: { eventId: one.message.id } })).status).toBe(400);
    expect(await post(chat, { providerId: 'codex', fork: { eventId: one.reply.id } })).toMatchObject({ status: 409, body: { message: expect.stringContaining('keeps the harness') } });
  });

  it('refuses a harness that can\'t copy a conversation', async () => {
    const cursor = newChat('cursor');
    const reply = event(cursor, { externalMessageId: 'm1' });
    expect(await post(cursor, { fork: { eventId: reply.id } })).toMatchObject({ status: 409, body: { message: 'Cursor can\'t go on from an earlier message.' } });
  });

  it('refuses to split a Codex turn that a message joined, and allows it at the turn\'s edges', async () => {
    const codex = newChat('codex');
    q.updateChatSession(codex, { externalSessionId: 'thread' });
    const stamp = (n: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, n)).toISOString();
    const user = (n: number, content: string) => event(codex, { role: 'user', source: 'user', content, createdAt: stamp(n) });
    const agent = (n: number, turnId: string) => event(codex, { externalTurnId: turnId, externalMessageId: `m${n}`, createdAt: stamp(n) });
    user(1, 'one'); const first = agent(2, 'turn-1');
    const second = user(3, 'two'); agent(4, 'turn-2');
    const joined = user(5, 'and this'); const last = agent(6, 'turn-2');
    const { forkPoint } = await import('./service');
    const source = q.getChatSessionWithExecution(codex)!;
    expect(() => forkPoint(source, { eventId: joined.id, edit: true })).toThrow(/sent while Codex was still working/);
    // One it only just joined, which nothing has come after yet. Once that turn is over, a message starts its own.
    const { runnerState } = await import('@/lib/runner/live-state');
    const fresh = user(7, 'and also');
    expect(forkPoint(source, { eventId: fresh.id, edit: true }).native).toMatchObject({ turnId: 'turn-2' });
    runnerState.runningSessions.add(codex);
    expect(() => forkPoint(source, { eventId: fresh.id, edit: true })).toThrow(/sent while Codex was still working/);
    event(codex, { source: 'result', role: 'system', content: null, createdAt: stamp(8) });
    const next = user(9, 'next');
    expect(forkPoint(source, { eventId: next.id, edit: true }).native).toMatchObject({ turnId: 'turn-2' });
    runnerState.runningSessions.delete(codex);
    expect(forkPoint(source, { eventId: second.id, edit: true }).native).toMatchObject({ sessionId: 'thread', turnId: 'turn-1', messageId: first.externalMessageId });
    expect(forkPoint(source, { eventId: last.id, edit: false }).native).toMatchObject({ turnId: 'turn-2' });
  });

  it('says which computer has the conversation when it isn\'t this one', async () => {
    const { assertCanFork, forkPoint, pendingFork } = await import('./service');
    const one = await say(chat, 'one');
    const laptop = q.createDevice({ name: 'Laptop', kind: 'computer' });
    const native = { ...forkPoint(q.getChatSessionWithExecution(chat)!, { eventId: one.reply.id, edit: false }).native!, deviceId: laptop.id };
    expect(() => assertCanFork(native, { deviceId: '', isHome: true }, true)).toThrow(/is on Laptop/);
    expect(() => assertCanFork(native, { deviceId: laptop.id, isHome: false }, false)).toThrow('Laptop runs an older Ri that can\'t fork chats. Update Ri there.');
    expect(() => assertCanFork(native, { deviceId: laptop.id, isHome: false }, true)).not.toThrow();
    // A fork whose work moved after it had its own conversation is no longer one to make.
    const forked = await fork(chat, one.reply.id);
    expect(pendingFork(forked)).toMatchObject({ sessionId: q.getChatSession(chat)!.externalSessionId });
    await say(forked, 'two');
    q.updateChatSession(forked, { externalSessionId: null });
    expect(pendingFork(forked)).toBeNull();
  });
});

it('finds each point by walking the chat\'s own index from the message', async () => {
  const { getRawDb } = await import('@/lib/db');
  const { reply } = await say(chat, 'one');
  await say(chat, 'two');
  const queries = await import('./queries');
  const seen: string[] = [];
  const db = getRawDb();
  const prepare = vi.spyOn(db, 'prepare').mockImplementation(function (this: unknown, sql: string) { seen.push(sql); return Object.getPrototypeOf(db).prepare.call(db, sql); } as never);
  const at = queries.placedEvent(reply.id)!;
  queries.nextMessage(at); queries.eventBefore(chat, at); queries.lastHarnessEvent(chat, at); queries.nextHarnessEvent(at); q.listChatEvents(chat, { through: reply.id, limit: 5 });
  prepare.mockRestore();
  const walks = seen.filter((sql) => /from "chat_events"/i.test(sql) && /order by/i.test(sql));
  expect(walks.length).toBeGreaterThanOrEqual(5);
  for (const sql of walks) {
    const plan = (db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...Array<string>((sql.match(/\?/g) ?? []).length).fill('1')) as Array<{ detail: string }>).map((row) => row.detail).join('\n');
    // The time bound starts the walk at the message. Only events at the same moment are sorted, so it stops at the first match.
    expect(plan).toMatch(/idx_chat_events_session_created \(session_id=\? AND created_at[<>]/);
    expect(plan).not.toMatch(/TEMP B-TREE FOR ORDER BY/);
  }
});
