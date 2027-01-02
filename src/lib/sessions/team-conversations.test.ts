import fs from 'node:fs';
import path from 'node:path';
import { installFakeHarness, type FakeHarness, type FakeTurn } from '@/test/fixtures/fake-harness';
import { closeAllSessions, _resetExecutorState } from '@/lib/runner/local-runner';
import { afterEach, beforeAll, beforeEach, expect, it, onTestFinished, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { getDb } from '@/lib/db';
import { chatSessions } from '@/lib/db/schema';
import * as q from '@/lib/db/queries';
import { createTeamExecutionFixture } from '@/test/fixtures/team-execution';
import { preloadTeamRoutes, serveTeam, teamTrpc } from '@/test/fixtures/team-home';
import { stopTeamAiWork, settledTeamAi } from '@/lib/team/ai/chat';
import { API_PROTOCOL, API_PROTOCOL_HEADER } from '@/lib/releases/api-contract';

let fake: FakeHarness;
let fixture: Awaited<ReturnType<typeof createTeamExecutionFixture>>;
let member: Awaited<ReturnType<typeof teamTrpc>>;
let owner: Awaited<ReturnType<typeof teamTrpc>>;
let session: ReturnType<typeof q.createExecutionWithChat>['session'];
beforeAll(preloadTeamRoutes);
beforeEach(async () => {
  vi.stubEnv('RI_MIRROR_DISABLED', '1'); vi.stubGlobal('fetch', serveTeam);
  fixture = await createTeamExecutionFixture(); fake = installFakeHarness('codex'); fake.modelId = 'gpt-6.1-sol';
  member = await teamTrpc(fixture.member.token.plaintext); owner = await teamTrpc(fixture.owner.token.plaintext);
  const created = q.createExecutionWithChat({ workspaceId: fixture.workspace.id, createdByMemberId: fixture.owner.member.id, surfaceKind: q.TEAM_CHAT_SURFACE, harness: 'codex', label: 'Shared project', model: 'gpt-6.1-sol' });
  q.createPlacement({ executionId: created.execution.id, deviceId: q.getHome()!.hostDeviceId, startReason: 'created', worktreePath: fixture.workspace.cwd });
  session = created.session;
  vi.clearAllMocks();
});
afterEach(async () => { await stopTeamAiWork({}, 'Fixture finished.'); await settledTeamAi(); await closeAllSessions(); _resetExecutorState(); fake.restore(); await fixture.cleanup(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); });
const params = () => ({ id: session.id });
const headers = () => ({ authorization: `Bearer ${fixture.member.token.plaintext}`, [API_PROTOCOL_HEADER]: String(API_PROTOCOL), 'content-type': 'application/json' });

it('creates ordinary sibling conversations with the original execution destination and individual creator identity', async () => {
  const result = await member.sessions.newChatPost.mutate({ params: params(), body: {} });
  expect(result.session).toMatchObject({ executionId: session.executionId, workspaceId: session.workspaceId, createdByMemberId: fixture.member.member.id, harness: 'codex', model: 'gpt-6.1-sol', surfaceKind: q.TEAM_CHAT_SURFACE });
  expect(q.chatPlacement(result.session.id)?.deviceId).toBe(q.getHome()!.hostDeviceId);
  expect(q.getChatSession(session.id)).not.toBeNull();
  const history = await member.sessions.historyGet.query({ params: params() });
  expect(history.sessions.map(chat => chat.id)).toEqual(expect.arrayContaining([session.id, result.session.id]));
  await expect(member.sessions.newChatPost.mutate({ params: params(), body: { model: 'private-host-model' } })).rejects.toThrow();

  q.saveTeamAiSettings({ enabled: false }, fixture.owner.member.id);
  expect((await member.sessions.historyGet.query({ params: params() })).sessions).toHaveLength(2);
  await expect(member.sessions.newChatPost.mutate({ params: params(), body: {} })).rejects.toThrow(/Team AI is off/);
});

it('lets a member fork a shared chat, and hides the earlier messages of one they can\'t open', async () => {
  q.updateChatSession(session.id, { externalSessionId: 'shared-thread' });
  q.insertChatEvent({ sessionId: session.id, role: 'user', source: 'user', content: 'Plan the launch' });
  const reply = q.insertChatEvent({ sessionId: session.id, role: 'assistant', source: 'agent', content: 'Here is the plan', externalTurnId: 'turn-1' })!;
  const { session: forked } = await member.sessions.newChatPost.mutate({ params: params(), body: { fork: { eventId: reply.id } } });
  expect(forked).toMatchObject({ executionId: session.executionId, createdByMemberId: fixture.member.member.id, surfaceKind: q.TEAM_CHAT_SURFACE, forkedFrom: { sessionId: session.id } });
  expect((await member.forks.history.query({ sessionId: forked.id })).events.map(event => event.content)).toEqual(['Plan the launch', 'Here is the plan']);

  const hidden = q.createChatSession({ type: 'execution', workspaceId: fixture.workspace.id, executionId: session.executionId, userId: 'local', harness: 'codex', label: 'Unshared tab', externalSessionId: 'private-thread' });
  const secret = q.insertChatEvent({ sessionId: hidden.id, role: 'assistant', source: 'agent', content: 'Private', externalTurnId: 'turn-1' })!;
  await expect(member.sessions.newChatPost.mutate({ params: params(), body: { fork: { eventId: secret.id } } })).rejects.toThrow();
  q.updateChatSession(forked.id, { forkedFrom: { ...forked.forkedFrom!, history: { sessionId: hidden.id, throughEventId: secret.id } } });
  await expect(member.forks.history.query({ sessionId: forked.id })).rejects.toThrow();
});

it('changes a member\'s own message in place, and never past what someone else wrote', async () => {
  // Claude Code finds the conversation it copies in its own folder.
  const saved = path.join(fixture.workspace.cwd, '.claude-home', 'projects', 'team');
  vi.stubEnv('CLAUDE_CONFIG_DIR', path.dirname(path.dirname(saved)));
  const claude = installFakeHarness('claude');
  onTestFinished(() => claude.restore());
  const answer = (turn: FakeTurn) => turn.say(`ok: ${turn.message.split('\n').at(-1)}`);
  claude.onTurn(answer);
  q.updateChatSession(session.id, { harness: 'claude', model: null });
  const send = async (who: typeof member, content: string, replaces?: string) => {
    const sent = await who.sessions.messagesPost.mutate({ params: params(), body: { content, ...(replaces && { replaces }) } });
    await settledTeamAi();
    fs.mkdirSync(saved, { recursive: true });
    fs.writeFileSync(path.join(saved, `${claude.latest().sessionId}.jsonl`), '{}\n');
    return sent.id as string;
  };
  const said = (id: string) => q.listChatEvents(id).filter((event) => event.source === 'user' || event.source === 'agent').map((event) => event.content);
  const first = await send(owner, 'from the owner');
  const second = await send(member, 'from the member');
  await expect(send(member, 'not mine', first)).rejects.toThrow(/Only the person who wrote/);
  await expect(send(owner, 'mine, but answered since', first)).rejects.toThrow(/Someone else has written/);
  expect(said(session.id)).toHaveLength(4);

  const changed = await send(member, 'from the member, again', second);
  expect(said(session.id).filter((_, i) => i % 2 === 0)).toEqual(['from the owner', 'from the member, again']);
  expect(said(session.id)).toHaveLength(4);
  const version = (q.getChatEventById(changed)!.raw as { edited: { version: string } }).edited.version;
  expect(said(version)[0]).toBe('from the member');
  // It's as shared as the chat it came from, and its turns went with it.
  expect(q.getChatSession(version)).toMatchObject({ status: 'archived', surfaceKind: q.TEAM_CHAT_SURFACE });
  expect(JSON.stringify(await owner.sessions.eventsGet.query({ params: { id: version } }))).toContain('ok: from the member');

  // Changing one that's waiting would stop the agent in the middle of someone else's.
  let finish!: () => void;
  const working = new Promise<void>((resolve) => { finish = resolve; });
  claude.onTurn(async (turn) => { await working; await answer(turn); });
  await owner.sessions.messagesPost.mutate({ params: params(), body: { content: 'a long one' } });
  const waiting = await member.sessions.messagesPost.mutate({ params: params(), body: { content: 'waiting' } });
  await expect(member.sessions.messagesPost.mutate({ params: params(), body: { content: 'x', replaces: waiting.id } })).rejects.toThrow(/still answering an earlier message/);
  finish();
  await settledTeamAi();
  expect(said(session.id).slice(-4)).toEqual(['a long one', 'waiting', 'ok: a long one', 'ok: waiting']);
});

it('keeps sibling unread markers private to the member who set them', async () => {
  const { session: next } = await member.sessions.newChatPost.mutate({ params: params(), body: {} });
  q.updateChatSession(next.id, { lastActivityAt: '2099-01-01T00:00:00.000Z' });
  await member.sessions.unreadPost.mutate({ params: params(), body: {} });
  const sibling = async (viewer: typeof member) => (await viewer.sessions.railGet.query({}))
    .sessions.find(row => row.id === next.id)?.otherTabs?.find(tab => tab.id === session.id);
  expect((await sibling(member))?.unreadMarkerAt).toBeTruthy();
  expect((await sibling(owner))?.unreadMarkerAt).toBeNull();
  expect((await member.sessions.needsReviewGet.query({})).map(row => row.id)).toContain(session.id);
  expect((await owner.sessions.needsReviewGet.query({})).map(row => row.id)).not.toContain(session.id);
});

it('excludes unshared tabs even when they have the newest activity inside a shared execution', async () => {
  const hidden = q.createChatSession({
    type: 'execution', workspaceId: fixture.workspace.id, executionId: session.executionId,
    userId: 'local', harness: 'codex', label: 'Unshared tab',
    lastActivityAt: '2099-01-01T00:00:00.000Z', lastOutcomeEventAt: '2099-01-01T00:00:00.000Z',
  });
  const rail = await member.sessions.railGet.query({});
  expect(rail.sessions.map(row => row.id)).toContain(session.id);
  expect(JSON.stringify(rail)).not.toContain(hidden.id);
  expect((await member.sessions.needsReviewGet.query({})).map(row => row.id)).not.toContain(hidden.id);
});

it('allows another member to close accepted work and preserves shared history', async () => {
  const sibling = await member.sessions.newChatPost.mutate({ params: params(), body: {} });
  const accepted = q.acceptTeamChatSend({ chatId: session.id, memberId: fixture.owner.member.id, requestingApiKeyId: fixture.owner.key.id, clientSendId: 'owner-work', text: 'Keep this accepted request' });
  expect(await member.sessions.closeChatPost.mutate({ params: params(), body: {} })).toEqual({ ok: true });
  expect(q.getChatSession(session.id)?.status).toBe('archived');
  expect(q.getChatSession(sibling.session.id)?.status).toBe('active');
  expect(q.getTeamChatTurn(accepted.turn.id)?.status).toBe('cancelled');
  expect(q.getChatEventById(accepted.message.id)?.authorMemberId).toBe(fixture.owner.member.id);
});

it('shares bounded content references and catalog reads without exposing an unconfigured host agent', async () => {
  const task = q.createTask({ title: 'Shared task' });
  const note = q.createNote({ title: 'Shared note', body: 'Team context' });
  await member.sessions.referencesPost.mutate({ params: params(), body: { entityType: 'task', entityId: task.id } });
  await member.sessions.referencesPost.mutate({ params: params(), body: { entityType: 'note', entityId: note.id } });
  expect(await member.sessions.entitiesGet.query({ params: params() })).toMatchObject({ tasks: [{ id: task.id }], notes: [{ id: note.id }] });
  expect((await member.sessions.pickerGet.query({ params: params() })).tasks.map(row => row.id)).toContain(task.id);
  expect((await member.sessions.referencesGet.query({ params: params() })).rows.map(row => row.id)).toEqual(expect.arrayContaining([task.id, note.id]));
  const host = q.createWorkspace({ name: 'Unconfigured host', cwd: '/private/host', isGit: false });
  const privateChat = q.createExecutionWithChat({ workspaceId: host.id, harness: 'codex', label: 'Hidden host chat' }).session;
  expect((await member.sessions.historyList.query({})).sessions.map(chat => chat.id)).not.toContain(privateChat.id);
  expect((await member.sessions.searchGet.query({ query: { q: 'Hidden host chat' } })).map(chat => chat.id)).not.toContain(privateChat.id);
  await expect(member.sessions.pickerGet.query({ params: { id: privateChat.id } })).rejects.toMatchObject({ data: { httpStatus: 403 } });
  const raw = await serveTeam(`http://team.test/api/sessions/${session.id}/entities`, { headers: headers() });
  expect(raw.status).toBe(200);
  q.revokeApiKey(fixture.member.key.id, 'Signed out');
  await expect(member.sessions.historyGet.query({ params: params() })).rejects.toThrow(/401/);
  expect((await serveTeam(`http://team.test/api/sessions/${session.id}/entities`, { headers: headers() })).status).toBe(401);
});

it("pages a member's history by the chats they can read, and never names one they can't", async () => {
  const at = (minutesAgo: number) => new Date(Date.now() - minutesAgo * 60_000).toISOString();
  const host = q.createWorkspace({ name: 'Unconfigured host', cwd: '/private/host', isGit: false });
  const add = (label: string, minutesAgo: number, shared: boolean) => {
    const { session: chat, execution } = q.createExecutionWithChat({
      workspaceId: shared ? fixture.workspace.id : host.id, harness: 'codex', label,
      ...(shared && { surfaceKind: q.TEAM_CHAT_SURFACE, createdByMemberId: fixture.owner.member.id }),
    });
    if (shared) q.createPlacement({ executionId: execution.id, deviceId: q.getHome()!.hostDeviceId, startReason: 'created', worktreePath: fixture.workspace.cwd });
    getDb().update(chatSessions).set({ startedAt: at(minutesAgo), lastActivityAt: at(minutesAgo) }).where(eq(chatSessions.id, chat.id)).run();
    return chat.id;
  };
  getDb().update(chatSessions).set({ startedAt: at(0), lastActivityAt: at(0) }).where(eq(chatSessions.id, session.id)).run();
  const { hidden, shared } = getDb().transaction(() => ({
    // More hidden chats than two pages hold, all newer than everything shared but the first.
    hidden: Array.from({ length: 410 }, (_, i) => add(`Hidden ${i}`, 10 + i, false)),
    // A hidden one sits between every two shared ones, so one is next to each page's end.
    shared: Array.from({ length: 210 }, (_, i) => { add(`Between ${i}`, 1000 + i * 2, false); return add(`Shared ${i}`, 1001 + i * 2, true); }),
  }));

  const first = await member.sessions.historyList.query({});
  expect(first.sessions.map((chat) => chat.id)).toEqual([session.id, ...shared.slice(0, 199)]);
  // The cursor is the last chat they were given.
  expect(first.nextCursor).toBe(`${first.sessions.at(-1)!.lastActivityAt},${first.sessions.at(-1)!.id}`);
  const second = await member.sessions.historyList.query({ query: { before: first.nextCursor! } });
  expect(second.sessions.map((chat) => chat.id)).toEqual(shared.slice(199));
  expect(second.nextCursor).toBeNull();
  // An agent they can't read is an empty history with no more to it.
  expect(await member.sessions.historyList.query({ query: { workspaceId: host.id } })).toEqual({ sessions: [], nextCursor: null });
  expect(JSON.stringify([first, second])).not.toContain(hidden[409]);
});

it('keeps read markers and execution pins independent for each member across detail, rail and history', async () => {
  const first = await member.sessions.readPost.mutate({ params: params(), body: {} });
  expect(first.lastViewedAt).toBeTruthy();
  expect(q.getChatSession(session.id)?.lastViewedAt).toBeNull();
  expect((await owner.sessions.get.query({ params: params() })).lastViewedAt).toBeNull();
  const unread = await member.sessions.unreadPost.mutate({ params: params(), body: {} });
  expect(unread.unreadMarkerAt! > unread.lastViewedAt!).toBe(true);
  expect((await owner.sessions.historyGet.query({ params: params() })).sessions[0].unreadMarkerAt).toBeNull();
  const pinned = await member.sessions.pinPost.mutate({ params: params(), body: {} });
  expect(pinned.execution?.pinnedAt).toBeTruthy();
  expect(q.getExecution(session.executionId!)?.pinnedAt).toBeNull();
  expect((await owner.sessions.get.query({ params: params() })).execution?.pinnedAt).toBeNull();
  expect((await member.sessions.railGet.query({})).sessions.find(row => row.id === session.id)?.execution?.pinnedAt).toBeTruthy();
  expect((await owner.sessions.railGet.query({})).sessions.find(row => row.id === session.id)?.execution?.pinnedAt).toBeNull();
  q.archiveExecution(session.executionId!); q.unarchiveExecution(session.executionId!);
  expect((await member.sessions.get.query({ params: params() })).execution?.pinnedAt).toBeNull();
  expect((await serveTeam(`http://team.test/api/sessions/${session.id}/read`, { method: 'POST', headers: headers(), body: '{}' })).status).toBe(200);
});

it('shares the scratchpad and journal-backed health check without running a Home harness or replaying member sends', async () => {
  const workstream = { id: session.executionId! };
  await member.executions.scratchpadPut.mutate({ params: workstream, body: { body: 'Shared execution context', base: '' } });
  // The owner saving from the same starting text keeps the member's line.
  expect(await owner.executions.scratchpadPut.mutate({ params: workstream, body: { body: 'Owner note', base: '' } }))
    .toMatchObject({ merged: true, record: { body: 'Shared execution context\n\nOwner note' } });
  expect(await owner.executions.scratchpadGet.query({ params: workstream })).toMatchObject({ body: 'Shared execution context\n\nOwner note' });
  // The REST address works for an active member too.
  const rest = await serveTeam(`http://team.test/api/executions/${session.executionId}/scratchpad`, { headers: headers() });
  expect(rest.status).toBe(200);
  expect(await rest.json()).toMatchObject({ body: 'Shared execution context\n\nOwner note' });
  expect(await member.sessions.reconcilePost.mutate({ params: params(), body: {} })).toMatchObject({ drift: false, replayed: 0, redispatched: false });

  q.removeMember(fixture.member.member.id);
  await expect(member.sessions.readPost.mutate({ params: params(), body: {} })).rejects.toThrow(/401/);
  expect((await serveTeam(`http://team.test/api/executions/${session.executionId}/scratchpad`, { headers: headers() })).status).toBe(401);
});
