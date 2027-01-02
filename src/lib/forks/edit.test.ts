/**
 * Changing a message, from the route a screen posts to down to the harness:
 * the chat goes on in place, and what it replaced is in a closed chat.
 */
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestHome, type TestHome } from '@/test/fixtures/home';
import type { FakeHarness } from '@/test/fixtures/fake-harness';
import type { SessionStreamMessage } from '@/lib/realtime/bus';

let home: TestHome;
let fake: FakeHarness;
let q: typeof import('@/lib/db/queries');
let executor: typeof import('@/lib/executor/adapter');
let folder: string;
let chat: string;

beforeEach(async () => {
  home = await createTestHome({ prefix: 'ri-edits-' });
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
  chat = newChat();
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

function newChat(label: string | null = 'Calendar') {
  const workspace = q.createWorkspace({ name: 'Project', cwd: folder, isGit: false, filesToCopy: [], status: 'active' });
  return q.createExecutionWithChat({ workspaceId: workspace.id, harness: 'claude', label }).session.id;
}

async function post(sessionId: string, body: Record<string, unknown>) {
  const { POST } = await import('@/app/api/sessions/[id]/messages/route');
  const response = await POST(new Request('http://localhost/api/sessions/x/messages', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  }) as never, { params: Promise.resolve({ id: sessionId }) });
  return { status: response.status, body: await response.json() };
}
/** Claude Code has saved the conversation by the time a turn ends. */
async function settled(sessionId: string) {
  await vi.waitFor(() => expect(executor.isRunning(sessionId)).toBe(false), 10_000);
  const saved = path.join(home.root, 'claude', 'projects', 'project');
  fs.mkdirSync(saved, { recursive: true });
  fs.writeFileSync(path.join(saved, `${fake.latest().sessionId}.jsonl`), '{"type":"system","subtype":"init"}\n');
}
async function say(sessionId: string, content: string, more: Record<string, unknown> = {}) {
  const sent = await post(sessionId, { content, ...more });
  expect(sent.body).toMatchObject({ id: expect.any(String), content });
  expect(sent.status).toBe(201);
  await settled(sessionId);
  return { id: sent.body.id as string, body: sent.body, reply: q.listChatEvents(sessionId).filter((each) => each.source === 'agent').at(-1)! };
}
const change = (sessionId: string, replaces: string, content: string) => say(sessionId, content, { replaces });

/** What was said, by the person and the agent, in the order it shows. */
const said = (sessionId: string) => q.listChatEvents(sessionId).filter((each) => each.source === 'user' || each.source === 'agent').map((each) => each.content);
async function shownBefore(sessionId: string) {
  const { forkHistory } = await import('./service');
  return forkHistory(sessionId, { limit: 100 }, () => {}).events.filter((each) => each.source === 'user' || each.source === 'agent').map((each) => each.content);
}
const versionOf = (messageId: string) => (q.getChatEventById(messageId)!.raw as { edited: { version: string } }).edited.version;

/** The chats a screen lists beside this one: its tabs, All chats, the phone's switcher, and their count. */
async function listedWith(sessionId: string) {
  const { GET } = await import('@/app/api/sessions/[id]/history/route');
  const response = await GET(new Request('http://localhost/api/sessions/x/history') as never, { params: Promise.resolve({ id: sessionId }) });
  return ((await response.json()) as { sessions: { id: string }[] }).sessions.map((each) => each.id).sort();
}

describe('changing a message', () => {
  it('goes on in the same chat from just before it, and keeps what came after in a closed one', async () => {
    const one = await say(chat, 'one');
    const two = await say(chat, 'two');
    await say(chat, 'three');
    const before = q.getChatSession(chat)!;

    const changed = await change(chat, two.id, 'two, again');
    expect(said(chat)).toEqual(['one', 'ok: one', 'two, again', 'ok: two, again']);
    const after = q.getChatSession(chat)!;
    expect(after).toMatchObject({ status: 'active', label: 'Calendar', executionId: before.executionId, startedAt: before.startedAt });

    // Its harness copied the conversation up to the reply before, and goes on in the copy.
    const copy = fake.latest();
    expect(copy.ctx.sessionParams).toEqual({ sessionId: before.externalSessionId });
    expect(copy.ctx.config?.extraArgs).toEqual(expect.arrayContaining(['--fork-session', '--resume-session-at', one.reply.externalEventId]));
    expect(copy.received[0]).toContain('went back to this point of the conversation in Ri');
    expect(copy.messages).toHaveLength(1);
    expect(after.externalSessionId).toBe(copy.sessionId);

    const version = q.getChatSession(versionOf(changed.id))!;
    expect(changed.body.earlierVersion).toBe(version.id);
    expect(version).toMatchObject({ status: 'archived', label: 'two', executionId: before.executionId, harness: 'claude', model: before.model, externalSessionId: before.externalSessionId });
    expect(said(version.id)).toEqual(['two', 'ok: two', 'three', 'ok: three']);
    expect(await shownBefore(version.id)).toEqual(['one', 'ok: one']);
  });

  it('makes one copy: what\'s sent next goes on in it', async () => {
    await say(chat, 'one');
    const two = await say(chat, 'two');
    await change(chat, two.id, 'two, again');
    const copy = fake.latest();
    await say(chat, 'three');
    expect(fake.latest()).toBe(copy);
    await executor.close(chat);
    await say(chat, 'four');
    expect(fake.latest().ctx.sessionParams).toEqual({ sessionId: copy.sessionId });
    expect(fake.latest().ctx.config?.extraArgs ?? []).not.toContain('--fork-session');
    expect(fake.latest().received[0]).not.toContain('went back to this point');
  });

  it('starts a new conversation when it was the first message', async () => {
    const one = await say(chat, 'one');
    await say(chat, 'two');
    const changed = await change(chat, one.id, 'one, again');
    expect(said(chat)).toEqual(['one, again', 'ok: one, again']);
    expect(fake.latest().ctx.sessionParams).toBeUndefined();
    expect(fake.latest().received[0]).not.toContain('went back to this point');
    expect(said(versionOf(changed.id))).toEqual(['one', 'ok: one', 'two', 'ok: two']);
    expect(await shownBefore(versionOf(changed.id))).toEqual([]);
  });

  it('can be done again, and back further, from whichever conversation had the part that stays', async () => {
    const one = await say(chat, 'one');
    const first = q.getChatSession(chat)!.externalSessionId;
    const two = await say(chat, 'two');
    const again = await change(chat, two.id, 'two b');
    const second = q.getChatSession(chat)!.externalSessionId;
    const three = await say(chat, 'three');
    const threeB = await change(chat, three.id, 'three b');
    // Past what the first change kept, the copy has it.
    expect(fake.latest().ctx.sessionParams).toEqual({ sessionId: second });
    const twoC = await change(chat, again.id, 'two c');
    expect(fake.latest().ctx.sessionParams).toEqual({ sessionId: first });
    expect(fake.latest().ctx.config?.extraArgs).toEqual(expect.arrayContaining(['--resume-session-at', one.reply.externalEventId]));
    expect(said(chat)).toEqual(['one', 'ok: one', 'two c', 'ok: two c']);

    expect(said(versionOf(twoC.id))).toEqual(['two b', 'ok: two b', 'three b', 'ok: three b']);
    // The version made from a message that moved reads on from where that message is now.
    const older = versionOf(threeB.id);
    expect(said(older)).toEqual(['three', 'ok: three']);
    expect(await shownBefore(older)).toEqual(['one', 'ok: one', 'two b', 'ok: two b']);
  });

  it('stops the agent when it\'s still working on the message', async () => {
    await say(chat, 'one');
    let stopped = false;
    fake.onTurn(async (turn) => {
      await turn.say('working on it');
      await new Promise<void>((_, reject) => turn.signal.addEventListener('abort', () => { stopped = true; reject(turn.signal.reason); }));
    });
    const two = await post(chat, { content: 'two' });
    await vi.waitFor(() => expect(said(chat)).toContain('working on it'));
    fake.onTurn((turn) => turn.say(`ok: ${turn.message.split('\n').at(-1)}`));
    const changed = await change(chat, two.body.id, 'two, again');
    expect(stopped).toBe(true);
    expect(said(chat)).toEqual(['one', 'ok: one', 'two, again', 'ok: two, again']);
    expect(said(versionOf(changed.id))).toEqual(['two', 'working on it']);
  });

  it('tells the agent what you wrote before it that it never answered, which is still on screen', async () => {
    await say(chat, 'one');
    q.insertChatEvent({ sessionId: chat, role: 'user', source: 'user', content: 'use the blue one' });
    const refused = q.insertChatEvent({ sessionId: chat, role: 'user', source: 'user', content: 'never went' })!;
    q.recordChatSendRefusal(chat, refused.id, 'The worktree is gone.');
    const three = q.insertChatEvent({ sessionId: chat, role: 'user', source: 'user', content: 'three' })!;
    await change(chat, three.id, 'three, again');
    expect(said(chat)).toEqual(['one', 'ok: one', 'use the blue one', 'never went', 'three, again', 'ok: three, again']);
    expect(fake.latest().received[0]).toContain('use the blue one\n\nthree, again');
    expect(fake.latest().received[0]).not.toContain('never went');
  });

  it('is done once, however often it\'s sent', async () => {
    await say(chat, 'one');
    const two = await say(chat, 'two');
    const id = '01890000-0000-7000-8000-000000000001';
    await say(chat, 'two, again', { id, replaces: two.id });
    await say(chat, 'three');
    expect((await post(chat, { id, content: 'two, again', replaces: two.id })).status).toBe(201);
    expect(said(chat)).toEqual(['one', 'ok: one', 'two, again', 'ok: two, again', 'three', 'ok: three']);
  });
});

describe('the earlier version', () => {
  it('opens again as it was, and goes on in the conversation it had', async () => {
    await say(chat, 'one');
    const two = await say(chat, 'two');
    const original = q.getChatSession(chat)!.externalSessionId;
    const version = versionOf((await change(chat, two.id, 'two, again')).id);
    // Closed, it isn't a second chat. Opened, it is.
    expect(await listedWith(chat)).toEqual([chat]);
    expect(q.listHistorySessions({ limit: 10 }).map((each) => each.id)).toEqual([chat]);
    q.unarchiveChatSession(version);
    expect(await listedWith(chat)).toEqual([chat, version].sort());
    await say(version, 'three');
    expect(fake.latest().ctx.sessionParams).toEqual({ sessionId: original });
    expect(fake.latest().ctx.config?.extraArgs ?? []).not.toContain('--fork-session');
    expect(said(version)).toEqual(['two', 'ok: two', 'three', 'ok: three']);
    expect(said(chat)).toEqual(['one', 'ok: one', 'two, again', 'ok: two, again']);
  });

  it('doesn\'t send its last message when it\'s opened, if that never got an answer', async () => {
    await say(chat, 'one');
    const two = q.insertChatEvent({ sessionId: chat, role: 'user', source: 'user', content: 'two' })!;
    const version = versionOf((await change(chat, two.id, 'two, again')).id);
    q.unarchiveChatSession(version);
    const sessions = fake.sessions.length;
    const { healthCheckSession } = await import('@/lib/executor/health');
    await healthCheckSession(version, { redispatchOrphans: true, force: true });
    expect(fake.sessions).toHaveLength(sessions);
    expect(q.listChatEvents(version).map((each) => each.content)).toEqual(['two', 'This message was changed before the agent answered it.']);
  });

  it('takes along what belongs to its messages, and leaves what the chat did to the files', async () => {
    const { getRawDb } = await import('@/lib/db');
    await say(chat, 'one');
    const note = q.createNote({ title: 'Plan', body: 'x' });
    const two = await say(chat, `see [[note:${note.id}]]`);
    const view = q.insertChatEvent({ sessionId: chat, role: 'system', source: 'system', content: 'mcp_tool_result' })!;
    q.insertMcpToolResult({ id: view.id, chatSessionId: chat, serverId: 's', connectionId: 'c', sourceRef: 'r', tool: 't', resourceUri: 'ui://x', input: {}, result: {} });
    const { createWorkResult } = await import('@/lib/work-results/queries');
    const { result } = createWorkResult({ source: 'ai', userId: 'local', sessionId: chat, executionId: q.getChatSession(chat)!.executionId! }, { requestId: 'r1', body: 'Done.' });
    const turns = () => getRawDb().prepare('select session_id as id, count(*) as n from turn_changes group by 1').all();
    const turnsBefore = turns();

    const version = versionOf((await change(chat, two.id, 'two')).id);
    const owner = (table: string, column: string, id: string) => (getRawDb().prepare(`select ${column} as owner from ${table} where id = ?`).get(id) as { owner: string }).owner;
    expect(owner('mcp_tool_results', 'chat_session_id', view.id)).toBe(version);
    expect(owner('work_results', 'source_chat_session_id', result.id)).toBe(version);
    expect(getRawDb().prepare('select session_id as id from chat_refs where event_id = ?').all(two.id)).toEqual([{ id: version }]);
    expect(turns().map((row) => (row as { id: string }).id)).toEqual(turnsBefore.map((row) => (row as { id: string }).id));
    // Search finds the words where they are now.
    expect(getRawDb().prepare('select session_id as id from chat_events_fts where event_id = ?').all(two.id)).toEqual([{ id: version }]);
  });
});

it('lets go of the goal that was about the work it left, and the effort that came with it', async () => {
  const one = await say(chat, 'one');
  q.setChatGoal(chat, { objective: 'Ship it', typed: 'Ship it', status: 'active', reason: null, blockedReason: null, startedAt: '', statusAt: '', activeMs: 0 });
  q.updateChatSession(chat, { effort: 'persistent', effortBeforeGoal: 'high' });
  await change(chat, one.id, 'one, again');
  expect(q.getChatSession(chat)).toMatchObject({ goal: null, effort: 'high', effortBeforeGoal: null, limitState: null, planClosedId: null });
});

describe('in a fork', () => {
  async function fork(eventId: string) {
    const { forkPoint } = await import('./service');
    const source = q.getChatSessionWithExecution(chat)!;
    return q.createExecutionChat({ executionId: source.executionId!, harness: 'claude', forkedFrom: forkPoint(source, { eventId, edit: false }) })!.id;
  }

  it('changes a message it started with, in the fork alone', async () => {
    const one = await say(chat, 'one');
    const two = await say(chat, 'two');
    const original = q.getChatSession(chat)!.externalSessionId;
    const forked = await fork(two.reply.id);
    await say(forked, 'three');
    const changed = await change(forked, two.id, 'two, again');
    expect(await shownBefore(forked)).toEqual(['one', 'ok: one']);
    expect(said(forked)).toEqual(['two, again', 'ok: two, again']);
    expect(fake.latest().ctx.sessionParams).toEqual({ sessionId: original });
    expect(fake.latest().ctx.config?.extraArgs).toEqual(expect.arrayContaining(['--resume-session-at', one.reply.externalEventId]));
    expect(said(chat)).toEqual(['one', 'ok: one', 'two', 'ok: two']);
    expect(said(versionOf(changed.id))).toEqual(['three', 'ok: three']);
    expect(await shownBefore(versionOf(changed.id))).toEqual(['one', 'ok: one', 'two', 'ok: two']);
  });

  it('changes one before the fork has said anything, with no earlier version to keep', async () => {
    await say(chat, 'one');
    const two = await say(chat, 'two');
    const forked = await fork(two.reply.id);
    const changed = await change(forked, two.id, 'two, again');
    expect(changed.body.earlierVersion).toBeUndefined();
    expect(await shownBefore(forked)).toEqual(['one', 'ok: one']);
    expect(q.listExecutionChatIds(q.getChatSession(chat)!.executionId!)).toHaveLength(2);
  });

  it('keeps a fork\'s earlier messages when the chat they came from changes one', async () => {
    await say(chat, 'one');
    const two = await say(chat, 'two');
    const forked = await fork(two.reply.id);
    await say(forked, 'three');
    await change(chat, two.id, 'two, again');
    expect(await shownBefore(forked)).toEqual(['one', 'ok: one', 'two', 'ok: two']);
  });
});

describe('when it can\'t', () => {
  const everything = async () => {
    const { getRawDb } = await import('@/lib/db');
    return getRawDb().prepare('select id, session_id, content from chat_events order by rowid').all();
  };

  it('changes nothing, and says why', async () => {
    const one = await say(chat, 'one');
    const other = newChat();
    await say(other, 'elsewhere');
    const fromAgent = q.insertChatEvent({ sessionId: chat, role: 'user', source: 'user', content: 'from a chat', senderSessionId: other })!;
    const before = await everything();
    expect(await post(chat, { content: 'x', replaces: 'gone' })).toMatchObject({ status: 404, body: { message: 'That message is no longer here.' } });
    expect((await post(other, { content: 'x', replaces: one.id })).status).toBe(404);
    expect((await post(chat, { content: 'x', replaces: one.reply.id })).status).toBe(400);
    expect(await post(chat, { content: 'x', replaces: fromAgent.id })).toMatchObject({ status: 400, body: { message: 'Only a message you wrote can be changed.' } });
    expect(await everything()).toEqual(before);
    expect(executor.isHarnessSessionAlive(chat)).toBe(true);
  });

  it('leaves the chat as it was when the agent won\'t stop', async () => {
    const one = await say(chat, 'one');
    const before = await everything();
    vi.spyOn(fake.latest(), 'close').mockRejectedValue(new Error('It hung.'));
    const refused = await post(chat, { content: 'x', replaces: one.id });
    expect(refused.status).toBe(409);
    expect(await everything()).toEqual(before);
    expect(q.getChatSession(chat)!.rewoundTo).toBeNull();
    vi.restoreAllMocks();
    // Nothing is left holding the chat.
    expect(await change(chat, one.id, 'one, again')).toBeTruthy();
  });

  it('keeps the chat whole if the new message can\'t be saved', async () => {
    const one = await say(chat, 'one');
    const before = await everything();
    const { getRawDb } = await import('@/lib/db');
    getRawDb().exec("CREATE TRIGGER refuse BEFORE INSERT ON chat_events WHEN NEW.content = 'one, again' BEGIN SELECT RAISE(ABORT, 'disk full'); END");
    expect((await post(chat, { content: 'one, again', replaces: one.id })).status).toBe(500);
    expect(await everything()).toEqual(before);
    expect(q.getChatSession(chat)).toMatchObject({ externalSessionId: fake.latest().sessionId, rewoundTo: null });
  });
});

it('tells every screen to drop what was replaced, then shows the new message', async () => {
  const { subscribe, sessionChannel } = await import('@/lib/realtime/bus');
  const two = await say(chat, 'one').then(() => say(chat, 'two'));
  const heard: SessionStreamMessage[] = [];
  const stop = subscribe(sessionChannel(chat), (message) => heard.push(message));
  const changed = await change(chat, two.id, 'two, again');
  stop();
  const at = heard.findIndex((message) => message.kind === 'messages_replaced');
  expect(heard[at]).toEqual({ kind: 'messages_replaced', messageId: changed.id, fromId: two.id });
  const shown = heard.findIndex((message) => message.kind === 'chat_event' && message.event.id === changed.id);
  expect(shown).toBeGreaterThan(at);
});

it('finds and moves what it replaces through an index, however long the chat', async () => {
  const { getRawDb } = await import('@/lib/db');
  const queries = await import('./queries');
  await say(chat, 'one');
  const two = await say(chat, 'two');
  const other = newChat();
  const db = getRawDb();
  const seen: string[] = [];
  const prepare = vi.spyOn(db, 'prepare').mockImplementation(function (this: unknown, sql: string) { seen.push(sql); return Object.getPrototypeOf(db).prepare.call(db, sql); } as never);
  const at = queries.placedEvent(two.id)!;
  queries.firstEvent(chat); queries.lastTurnEvent(chat); queries.writtenByOthersSince(at, 'someone');
  queries.unansweredMessages(chat, queries.lastHarnessEvent(chat, at), at);
  queries.forksIn(q.getChatSession(chat)!.executionId!);
  queries.moveEvents(at, other);
  prepare.mockRestore();
  const plans = seen.filter((sql) => /^(select|update)/i.test(sql)).map((sql) => ({
    sql, plan: (db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...Array<string>((sql.match(/\?/g) ?? []).length).fill('1')) as Array<{ detail: string }>).map((row) => row.detail).join('\n'),
  }));
  expect(plans.length).toBeGreaterThanOrEqual(12);
  for (const { sql, plan } of plans) {
    expect(plan, sql).not.toMatch(/SCAN/);
    expect(plan, sql).not.toMatch(/TEMP B-TREE FOR ORDER BY/);
  }
  const moved = plans.find(({ sql }) => /^update "chat_events"/i.test(sql))!;
  expect(moved.plan).toMatch(/idx_chat_events_session_created \(session_id=\? AND created_at>/);
});
