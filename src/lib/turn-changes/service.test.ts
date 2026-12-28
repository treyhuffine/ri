/**
 * A chat's changes and restores from the message to the files and back:
 * real messages through the real runner and a scripted harness that edits a
 * real folder with a shell, then the procedures the screens call.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestHome, type TestHome } from '@/test/fixtures/home';
import type { FakeHarness } from '@/test/fixtures/fake-harness';
import type { RestorePreview } from './view';

let home: TestHome;
let base: string;
let folder: string;
let chat: string;
let executionId: string;
let fake: FakeHarness;
let q: typeof import('@/lib/db/queries');
let api: ReturnType<typeof import('./router').turnChangesRouter.createCaller>;

const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd: folder, encoding: 'utf8' }).trim();
const at = (name: string) => path.join(folder, name);
const text = (name: string) => fs.readFileSync(at(name), 'utf8');

async function caller(ai = false) {
  const { turnChangesRouter } = await import('./router');
  const { SESSION_CREDENTIAL_HEADER, sessionCredential } = await import('@/lib/actions/session-credential');
  const headers: HeadersInit = ai ? { [SESSION_CREDENTIAL_HEADER]: sessionCredential(chat)! } : {};
  return turnChangesRouter.createCaller({ request: new Request('http://localhost/api/trpc', { headers }), key: { apiKeyId: 'test', scope: 'viewer', location: 'home', workerDeviceId: null, sessionChatId: null } as never });
}

beforeEach(async () => {
  home = await createTestHome({ prefix: 'ri-turn-changes-' });
  base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ri-turn-changes-project-')));
  folder = path.join(base, 'project');
  fs.mkdirSync(folder);
  git('init', '-q', '-b', 'main');
  fs.writeFileSync(at('a.txt'), 'one\ntwo\n');
  fs.writeFileSync(at('mine.txt'), 'mine\n');
  git('add', 'a.txt');
  git('commit', '-qm', 'first');
  const identity = await import('@/lib/home/identity');
  identity.resetHomeIdentityCache();
  identity.ensureHomeIdentity();
  q = await import('@/lib/db/queries');
  const workspace = q.createWorkspace({ name: 'Project', cwd: folder, isGit: true, baseBranch: 'main', filesToCopy: [], collapsed: false, skipLiveConfirm: false, browserEnabled: false });
  const created = q.createExecutionWithChat({ workspaceId: workspace.id, harness: 'claude', label: 'Work' });
  chat = created.session.id;
  executionId = created.execution.id;
  q.updateExecution(executionId, { worktreePath: folder });
  fake = (await import('@/test/fixtures/fake-harness')).installFakeHarness('claude');
  // Each message is a shell script, run where the harness was started.
  fake.onTurn(async (turn) => {
    execFileSync('sh', ['-ec', turn.message.split('\n').at(-1)!], { cwd: folder });
    await turn.say('Done.');
  });
  api = await caller();
});

afterEach(async () => {
  vi.restoreAllMocks();
  await (await import('@/lib/executor/adapter')).close(chat).catch(() => {});
  fake.restore();
  (await import('@/lib/turn-snapshots/reservations'))._resetReservations();
  (await import('@/lib/turn-snapshots/restore'))._forgetRunning();
  (await import('@/lib/turn-snapshots/windows'))._resetWindows();
  (await import('@/lib/transfer/moving'))._resetExecutionOperations();
  (await import('@/lib/runner/local-runner'))._resetExecutorState();
  (await import('@/lib/home/identity')).resetHomeIdentityCache();
  await home.cleanup();
  fs.rmSync(base, { recursive: true, force: true });
});

async function until(check: () => unknown, what: string): Promise<void> {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`Timed out waiting for ${what}`);
}

/** Send a message, and wait until its turn and the picture after it are done. */
async function say(message: string): Promise<{ eventId: string; turnId: string }> {
  const { dispatch } = await import('@/lib/executor/adapter');
  const event = q.insertChatEvent({ sessionId: chat, role: 'user', source: 'user', content: message })!;
  await dispatch(chat, message, { sourceEventId: event.id, actor: { source: 'human' } });
  let turnId = '';
  await until(async () => {
    const row = (await import('./queries')).latestTurnChanges(chat, 5).find((each) => each.report.turns.some((turn) => turn.sourceEventId === event.id));
    turnId = row?.id ?? '';
    return row?.report.state === 'closed';
  }, 'the turn to settle');
  return { eventId: event.id, turnId };
}
const list = () => api.list({ sessionId: chat, limit: 50 });
const go = (preview: RestorePreview, aim: { turnId: string } | { undoes: string }, extra = {}) =>
  api.restore({ sessionId: chat, requestId: preview.requestId, aim, planHash: preview.plan.hash, acceptPartial: false, files: true, conversation: false, ...extra });

describe('what a turn changed', () => {
  it('is what the folder shows, placed after the last thing the chat said, and read line by line on request', async () => {
    fs.appendFileSync(at('a.txt'), 'mine too\n');
    const { turnId } = await say('printf "one\\nTWO\\nmine too\\n" > a.txt; echo hi > "new file.txt"; rm mine.txt');
    const { turns, restores, more } = await list();
    expect({ restores, more }).toEqual({ restores: [], more: false });
    expect(turns).toHaveLength(1);
    expect(turns[0]).toMatchObject({ id: turnId, state: 'closed', end: 'finished', byItself: false, shared: false });
    const [own] = turns[0]!.folders;
    expect(own).toMatchObject({ label: null, missing: null, startedLate: false, changes: { files: 3, additions: 2, deletions: 2 } });
    const anchor = q.getChatEventById(turns[0]!.anchorEventId!)!;
    expect(anchor.sessionId).toBe(chat);
    expect(anchor.source).not.toBe('user');
    const answer = await api.files({ sessionId: chat, turnId, unit: own!.unit });
    expect(Object.fromEntries(answer.files.map((file) => [file.path, file.status]))).toEqual({ 'a.txt': 'modified', 'new file.txt': 'added', 'mine.txt': 'deleted' });
    const diff = await api.file({ sessionId: chat, turnId, unit: own!.unit, path: 'a.txt' });
    expect(diff.hunks.flatMap((hunk) => hunk.lines.filter((line) => line.kind !== 'ctx').map((line) => `${line.kind} ${line.text}`))).toEqual(['del two', 'add TWO']);
    // Another chat's ids find nothing here.
    const other = q.createExecutionWithChat({ workspaceId: q.getExecution(executionId)!.workspaceId!, harness: 'claude', label: 'Other' }).session.id;
    await expect(api.files({ sessionId: other, turnId, unit: own!.unit })).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('shows after the message, when the turn ended before the chat said anything', async () => {
    const { recordTurnChanges, getTurnChanges } = await import('./queries');
    await say('true');
    const asked = q.insertChatEvent({ sessionId: chat, role: 'user', source: 'user', content: 'and now' })!;
    const { report, deviceId } = (await import('./queries')).latestTurnChanges(chat, 1)[0]!;
    const id = '01a2a55d-38d5-7dfd-82e7-e6fec9c37036';
    const place = { deviceId, executionId, generation: 1 };
    recordTurnChanges(chat, place, { ...report, id, revision: 1, state: 'open' });
    await new Promise((resolve) => setTimeout(resolve, 5));
    q.insertChatEvent({ sessionId: chat, role: 'user', source: 'user', content: 'sent meanwhile' });
    recordTurnChanges(chat, place, { ...report, id, revision: 2, state: 'closed' });
    expect(getTurnChanges(chat, id)!.anchorEventId).toBe(asked.id);
  });

  it('keeps one report whatever order they arrive in, and closes one its process never finished', async () => {
    const { turnId } = await say('echo 1 > n');
    const { recordTurnChanges, getTurnChanges } = await import('./queries');
    const row = getTurnChanges(chat, turnId)!;
    const place = { deviceId: row.deviceId, executionId: row.executionId, generation: row.generation };
    expect(recordTurnChanges(chat, place, row.report)).toBe(false);
    expect(recordTurnChanges(chat, place, { ...row.report, revision: 1, state: 'open' })).toBe(false);
    expect(recordTurnChanges(chat, { ...place, deviceId: 'another' }, { ...row.report, revision: 99 })).toBe(false);
    expect(getTurnChanges(chat, turnId)!.report).toEqual(row.report);
  });

  it('reads a chat\'s turns by their index', async () => {
    const { getDb } = await import('@/lib/db');
    const plan = (getDb() as unknown as { $client: import('better-sqlite3').Database }).$client
      .prepare('EXPLAIN QUERY PLAN SELECT * FROM turn_changes WHERE session_id = ? ORDER BY heard_at DESC, id DESC LIMIT 100').all(chat) as Array<{ detail: string }>;
    expect(plan.map((row) => row.detail).join('\n')).toMatch(/idx_turn_changes_session/);
    const anchor = (getDb() as unknown as { $client: import('better-sqlite3').Database }).$client
      .prepare("EXPLAIN QUERY PLAN SELECT id FROM chat_events WHERE session_id = ? AND source <> 'user' ORDER BY created_at DESC, id DESC LIMIT 1").all(chat) as Array<{ detail: string }>;
    expect(anchor.map((row) => row.detail).join('\n')).toMatch(/idx_chat_events_session_created/);
    expect(anchor.map((row) => row.detail).join('\n')).not.toMatch(/TEMP B-TREE FOR ORDER BY/);
  });
});

describe('restoring to before a turn', () => {
  it('puts the files back, says so in the chat and to the harness, and can be undone', async () => {
    await say('echo first > kept.txt');
    const { turnId } = await say('echo changed > a.txt; echo x > made.txt');
    await say('echo again >> made.txt');
    fs.writeFileSync(at('since.txt'), 'by me\n');
    const head = git('rev-parse', 'HEAD');

    const preview = await api.preview({ sessionId: chat, aim: { turnId } });
    expect(preview).toMatchObject({ plan: { status: 'ready' }, blockers: [], queued: 0, harness: 'claude', conversation: { supported: false, reason: 'harness' } });
    expect(preview.plan.roots[0]!.files.map((file) => `${file.action} ${file.path}`)).toEqual(['write a.txt', 'delete made.txt']);
    const outcome = await go(preview, { turnId });
    expect(outcome).toMatchObject({ ok: true, files: { state: 'done', fileCount: 2, canUndo: true, turnId }, conversation: null });
    expect([text('a.txt'), text('kept.txt'), text('since.txt'), fs.existsSync(at('made.txt'))]).toEqual(['one\ntwo\n', 'first\n', 'by me\n', false]);
    expect(git('rev-parse', 'HEAD')).toBe(head);
    const row = q.getChatEventById(preview.requestId)!;
    expect(row).toMatchObject({ source: 'system', content: 'files_restored', sessionId: chat });

    // Its conversation still describes the old files, so it's told, once.
    await say('true');
    await say('true');
    const received = fake.latest().received;
    expect(received.at(-2)).toContain('put 2 files back');
    expect(received.at(-2)).toContain(folder);
    expect(received.at(-1)).not.toContain('files back');

    const undo = await api.preview({ sessionId: chat, aim: { undoes: preview.requestId } });
    expect(await go(undo, { undoes: preview.requestId })).toMatchObject({ ok: true, files: { state: 'done', undoes: preview.requestId } });
    expect([text('a.txt'), text('made.txt')]).toEqual(['changed\n', 'x\nagain\n']);
    expect((await list()).restores.find((each) => each.id === preview.requestId)).toMatchObject({ canUndo: false });
    // Going back before the same turn again goes through the restore and its undo.
    const again = await api.preview({ sessionId: chat, aim: { turnId } });
    expect(again.plan.status).toBe('ready');
    expect(await go(again, { turnId })).toMatchObject({ ok: true, files: { state: 'done' } });
    expect(text('a.txt')).toBe('one\ntwo\n');
  }, 60_000);

  it('is answered once for the same request, and refuses a preview that no longer holds', async () => {
    const { turnId } = await say('echo changed > a.txt; echo x > made.txt');
    const preview = await api.preview({ sessionId: chat, aim: { turnId } });
    fs.writeFileSync(at('made.txt'), 'edited after the preview\n');
    const refused = await go(preview, { turnId });
    expect(refused).toMatchObject({ ok: false, refused: 'stale', preview: { plan: { status: 'partial' } } });
    expect(text('a.txt')).toBe('changed\n');
    expect((await list()).restores).toEqual([]);
    if (refused.ok) return;
    expect(await go(refused.preview, { turnId })).toMatchObject({ ok: false, refused: 'needs_choice' });
    const first = await go(refused.preview, { turnId }, { acceptPartial: true });
    expect(first).toMatchObject({ ok: true, files: { state: 'done', fileCount: 1 } });
    fs.writeFileSync(at('a.txt'), 'later\n');
    expect(await go(refused.preview, { turnId }, { acceptPartial: true })).toMatchObject({ ok: true, files: { id: preview.requestId } });
    expect(text('a.txt')).toBe('later\n');
    expect(text('made.txt')).toBe('edited after the preview\n');
  }, 60_000);

  it('waits for work under way: this chat, another chat in the folder, and the home\'s own operations', async () => {
    const { turnId } = await say('echo changed > a.txt');
    const { runnerState } = await import('@/lib/runner/live-state');
    runnerState.runningSessions.add(chat);
    const busy = await api.preview({ sessionId: chat, aim: { turnId } });
    expect(busy).toMatchObject({ plan: { status: 'blocked' }, blockers: [{ kind: 'chat', chatName: 'Work' }] });
    expect(await go(busy, { turnId })).toMatchObject({ ok: false, refused: 'blocked' });
    runnerState.runningSessions.delete(chat);

    const { admitChange } = await import('@/lib/transfer/moving');
    const release = admitChange(executionId, 'pulling the branch');
    const pulling = await api.preview({ sessionId: chat, aim: { turnId } });
    expect(pulling).toMatchObject({ plan: { status: 'blocked' }, blockers: [{ kind: 'operation', what: 'Work: pulling the branch' }] });
    expect(await go(pulling, { turnId })).toMatchObject({ ok: false, refused: 'blocked' });
    release();
    q.updateExecution(executionId, { setupScriptStatus: 'running' });
    expect((await api.preview({ sessionId: chat, aim: { turnId } })).blockers).toEqual([{ kind: 'operation', what: 'Work: running its setup script' }]);
    q.updateExecution(executionId, { setupScriptStatus: 'done' });
    // Another chat's, in the same folder by another name.
    const link = path.join(base, 'link');
    fs.symlinkSync(folder, link);
    const other = q.createExecutionWithChat({ workspaceId: q.getExecution(executionId)!.workspaceId!, harness: 'claude', label: 'Other' }).execution.id;
    q.updateExecution(other, { worktreePath: link });
    const theirs = admitChange(other, 'committing');
    expect((await api.preview({ sessionId: chat, aim: { turnId } })).blockers).toEqual([{ kind: 'operation', what: 'Other: committing' }]);
    theirs();
    expect(await go(pulling, { turnId })).toMatchObject({ ok: true });
  }, 60_000);

  it('leaves work another chat set aside before this turn and brought back during it', async () => {
    const other = q.createExecutionWithChat({ workspaceId: q.getExecution(executionId)!.workspaceId!, harness: 'claude', label: 'Other' });
    q.updateExecution(other.execution.id, { worktreePath: folder });
    fs.writeFileSync(at('theirs.txt'), 'their work\n');
    git('add', 'theirs.txt');
    const aside = Promise.withResolvers<void>();
    const back = Promise.withResolvers<void>();
    fake.onTurn(async (turn) => {
      if (turn.message.includes('OTHER')) {
        git('stash');
        aside.resolve();
        await back.promise;
      } else {
        fs.writeFileSync(at('b.txt'), 'by this chat\n');
        git('stash', 'pop', '--index');
      }
      await turn.say('Done.');
    });
    const { dispatch, close } = await import('@/lib/executor/adapter');
    const event = q.insertChatEvent({ sessionId: other.session.id, role: 'user', source: 'user', content: 'OTHER' })!;
    const sent = dispatch(other.session.id, 'OTHER', { sourceEventId: event.id, actor: { source: 'human' } });
    await aside.promise;
    const { turnId } = await say('go');
    back.resolve();
    await sent;
    const store = await import('./queries');
    await until(() => store.latestTurnChanges(other.session.id, 1)[0]?.report.state === 'closed', 'the other turn to settle');
    const preview = await api.preview({ sessionId: chat, aim: { turnId } });
    // The other chat was still at work when this one wrote its file, so there's no telling whose either is.
    expect(preview.plan.roots[0]!.conflicts.map(({ path: file, reason }) => [file, reason])).toEqual([['b.txt', 'other_chat'], ['theirs.txt', 'other_chat']]);
    expect(await go(preview, { turnId }, { acceptPartial: true })).toMatchObject({ ok: false, refused: 'blocked' });
    expect(fs.readFileSync(at('theirs.txt'), 'utf8')).toBe('their work\n');
    await close(other.session.id);
  }, 60_000);

  it('doesn\'t take what a chat did before another one started for the other one\'s work', async () => {
    const other = q.createExecutionWithChat({ workspaceId: q.getExecution(executionId)!.workspaceId!, harness: 'claude', label: 'Other' });
    q.updateExecution(other.execution.id, { worktreePath: folder });
    const [edited, joined] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
    fake.onTurn(async (turn) => {
      if (turn.message.includes('OTHER')) fs.writeFileSync(at('theirs.txt'), 'by the other\n');
      else {
        fs.writeFileSync(at('a.txt'), 'by this chat\n');
        edited.resolve();
        await joined.promise;
      }
      await turn.say('Done.');
    });
    const mine = say('go');
    await edited.promise;
    const { dispatch, close } = await import('@/lib/executor/adapter');
    const event = q.insertChatEvent({ sessionId: other.session.id, role: 'user', source: 'user', content: 'OTHER' })!;
    await dispatch(other.session.id, 'OTHER', { sourceEventId: event.id, actor: { source: 'human' } });
    const store = await import('./queries');
    await until(() => store.latestTurnChanges(other.session.id, 1)[0]?.report.state === 'closed', 'the other turn to settle');
    joined.resolve();
    const { turnId } = await mine;
    // Both within seconds. The other one's first picture already had this chat's edit in it.
    const { plan } = await api.preview({ sessionId: chat, aim: { turnId } });
    expect(plan.roots[0]!.files.map((file) => file.path)).toEqual(['a.txt']);
    expect(plan.roots[0]!.conflicts.map((file) => [file.path, file.reason])).toEqual([['theirs.txt', 'other_chat']]);
    await close(other.session.id);
  }, 60_000);

  it('restores a linked folder only while agents may still change it', async () => {
    const linked = path.join(base, 'notes');
    fs.mkdirSync(linked);
    const ref = q.createReferenceFolder({ workspaceId: q.getExecution(executionId)!.workspaceId!, alias: 'notes', path: linked });
    const { turnId } = await say('echo changed > a.txt; echo new > ../notes/new.md');
    const look = async () => (await api.preview({ sessionId: chat, aim: { turnId } })).plan.roots.map((root) => [root.label, root.problem, root.fileCount]);
    expect(await look()).toEqual([[null, null, 1], ['notes', null, 1]]);
    q.updateReferenceFolder(ref.id, { readOnly: true });
    expect(await look()).toEqual([[null, null, 1], ['notes', 'not_linked', 0]]);
  }, 60_000);

  it('tells the harness about a restore that was still going when the message was sent', async () => {
    const { turnId } = await say('echo changed > a.txt');
    const preview = await api.preview({ sessionId: chat, aim: { turnId } });
    const { reservationOver } = await import('@/lib/turn-snapshots/reservations');
    const restoring = go(preview, { turnId });
    await until(() => reservationOver([folder]), 'the restore to begin');
    await say('true');
    expect(await restoring).toMatchObject({ ok: true, files: { state: 'done' } });
    expect(fake.latest().received.at(-1)).toContain('put 1 file back');
  }, 60_000);

  it('is one restore when it is asked for again before it ends', async () => {
    const { turnId } = await say('echo changed > a.txt');
    const preview = await api.preview({ sessionId: chat, aim: { turnId } });
    const both = await Promise.all([go(preview, { turnId }), go(preview, { turnId })]);
    expect(both).toEqual([both[0], both[0]]);
    expect(both[0]).toMatchObject({ ok: true, files: { state: 'done', fileCount: 1 } });
    expect((await list()).restores).toHaveLength(1);
  });

  it('tells the harness again when the message that said so was never delivered', async () => {
    const { turnId } = await say('echo changed > a.txt');
    await go(await api.preview({ sessionId: chat, aim: { turnId } }), { turnId });
    const { restoreNote } = await import('./service');
    const { restoresNotTold } = await import('./queries');
    const sentAt = new Date().toISOString();
    restoreNote(chat)!.told();
    expect(restoreNote(chat)).toBeNull();
    restoresNotTold(chat, new Date(Date.now() + 60_000).toISOString());
    expect(restoreNote(chat)).toBeNull();
    restoresNotTold(chat, sentAt);
    expect(restoreNote(chat)!.text).toContain('put 1 file back');
  });

  it('keeps the note for the next message when this one only sets a goal, which Claude Code takes as words of its own', async () => {
    const { turnId } = await say('echo changed > a.txt');
    await go(await api.preview({ sessionId: chat, aim: { turnId } }), { turnId });
    fake.onTurn(async (turn) => {
      if (turn.message.includes('Fix the parser')) await turn.goal('met');
      await turn.say('Done.');
    });
    const { dispatch } = await import('@/lib/executor/adapter');
    const event = q.insertChatEvent({ sessionId: chat, role: 'user', source: 'user', content: '/goal Fix the parser' })!;
    await dispatch(chat, 'Fix the parser', { sourceEventId: event.id, actor: { source: 'human' }, goal: { objective: 'Fix the parser' } });
    await say('true');
    expect(fake.latest().received.at(-1)).toContain('put 1 file back');
    await say('true');
    expect(fake.latest().received.at(-1)).not.toContain('put 1 file back');
  });

  it('goes back past every turn Codex starts by itself toward a goal, from the message that set it', async () => {
    const codex = (await import('@/test/fixtures/fake-harness')).installFakeHarness('codex');
    try {
      const other = q.createExecutionWithChat({ workspaceId: q.getExecution(executionId)!.workspaceId!, harness: 'codex', label: 'Goal' });
      q.updateExecution(other.execution.id, { worktreePath: folder });
      let turns = 0;
      codex.onTurn(async (turn) => {
        turns++;
        fs.writeFileSync(at('a.txt'), `goal ${turns}\n`);
        fs.writeFileSync(at(`made ${turns}.txt`), 'x\n');
        await turn.say('Working.');
        if (turns === 3) await turn.goal('met');
      });
      const { close, dispatch } = await import('@/lib/executor/adapter');
      const { latestTurnChanges } = await import('./queries');
      const event = q.insertChatEvent({ sessionId: other.session.id, role: 'user', source: 'user', content: '/goal Fix it' })!;
      await dispatch(other.session.id, 'Fix it', { sourceEventId: event.id, actor: { source: 'human' }, goal: { objective: 'Fix it' } });
      const windows = () => latestTurnChanges(other.session.id, 9);
      await until(() => turns === 3 && windows().length === 3 && windows().every((each) => each.report.state === 'closed'), 'the goal to be met');
      const first = windows().find((each) => each.report.openedBy === 'message')!;
      const aim = { turnId: first.id };
      let preview = await api.preview({ sessionId: other.session.id, aim });
      await until(async () => (preview = await api.preview({ sessionId: other.session.id, aim })).blockers.length === 0, 'the chat to be quiet');
      expect(preview.plan.roots[0]!.conflicts).toEqual([]);
      expect(await api.restore({ sessionId: other.session.id, requestId: preview.requestId, aim, planHash: preview.plan.hash, acceptPartial: false, files: true, conversation: false }))
        .toMatchObject({ ok: true, files: { state: 'done', fileCount: 4 } });
      expect(text('a.txt')).toBe('one\ntwo\n');
      expect(fs.readdirSync(folder).filter((name) => name.startsWith('made'))).toEqual([]);
      await close(other.session.id);
    } finally {
      codex.restore();
    }
  });

  it('shows a file from a folder that was linked after the turn', async () => {
    const { turnId } = await say('echo changed > a.txt');
    const later = await say('echo again > a.txt');
    const { getTurnChanges } = await import('./queries');
    const { getDb } = await import('@/lib/db');
    const { turnChanges } = await import('@/lib/db/schema');
    // As if the chat's own folder were one only the later turn had.
    const row = getTurnChanges(chat, turnId)!;
    getDb().update(turnChanges).set({ report: { ...row.report, roots: [] } }).run();
    getDb().update(turnChanges).set({ report: row.report }).where((await import('drizzle-orm')).eq(turnChanges.id, later.turnId)).run();
    const [root] = row.report.roots;
    const content = (await api.preview({ sessionId: chat, aim: { turnId: later.turnId } })).plan.roots[0];
    const shown = content?.files[0] ?? content?.conflicts[0];
    const diff = await api.previewFile({ sessionId: chat, turnId, unit: root!.unit, now: null, to: shown!.path === 'a.txt' && 'to' in shown! ? shown!.to?.id ?? null : null });
    expect(diff.hunks[0]!.lines.map((line) => line.text)).toEqual(['one', 'two']);
  });

  it('is only for a person, and only on the device that has the folder', async () => {
    const { turnId } = await say('echo changed > a.txt');
    const agent = await caller(true);
    await expect(agent.preview({ sessionId: chat, aim: { turnId } })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect((await agent.list({ sessionId: chat, limit: 5 })).turns).toHaveLength(1);
    const laptop = q.registerDeviceForApiKey({ apiKeyId: q.pairDevice({ name: 'Laptop', kind: 'computer' }).key.id, name: 'Laptop', platform: 'darwin' }).device.id;
    q.createPlacement({ executionId, deviceId: laptop, startReason: 'continued', worktreePath: '/elsewhere' });
    await expect(api.preview({ sessionId: chat, aim: { turnId } })).rejects.toThrow('moved to another device');
  });

  it('has no before for a turn the harness started by itself, and goes back past it from an earlier one', async () => {
    const { turnId } = await say('echo asked > asked.txt');
    const windows = await import('@/lib/turn-snapshots/windows');
    const folders = { harness: 'claude', roots: [{ path: folder, label: null }] };
    windows.streamTurnStarted(chat, 'by-itself', true, folders);
    await until(async () => (await list()).turns.length === 2, 'the picture just after it began');
    fs.writeFileSync(at('woken.txt'), 'woken\n');
    windows.streamTurnEnded(chat);
    await until(async () => (await list()).turns[0]!.state === 'closed', 'it to settle');
    const [woken] = (await list()).turns;
    expect(woken).toMatchObject({ byItself: true, folders: [{ startedLate: true, changes: { files: 1 } }] });
    await expect(api.preview({ sessionId: chat, aim: { turnId: woken!.id } })).rejects.toMatchObject({ code: 'PRECONDITION_FAILED', message: expect.stringContaining('started this turn by itself') });

    const preview = await api.preview({ sessionId: chat, aim: { turnId } });
    expect(await go(preview, { turnId })).toMatchObject({ ok: true, files: { state: 'done', fileCount: 2 } });
    expect(fs.readdirSync(folder).sort()).toEqual(['.git', 'a.txt', 'mine.txt']);
  });

  it('holds everything else off the folder until a person settles one that got stuck', async () => {
    const { turnId } = await say('echo changed > a.txt; rm mine.txt');
    const preview = await api.preview({ sessionId: chat, aim: { turnId } });
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const real = fs.promises.rename.bind(fs.promises);
    let broken = true;
    vi.spyOn(fs.promises, 'rename').mockImplementation(async (from, to) => {
      if (broken && String(to).startsWith(folder)) {
        // The second write fails, and so does everything after it.
        if (String(to).endsWith('mine.txt') || text('a.txt') !== 'changed\n') throw Object.assign(new Error('EACCES'), { code: 'EACCES' });
      }
      return real(from, to);
    });
    expect(await go(preview, { turnId }, { conversation: true })).toMatchObject({ ok: true, files: { state: 'needs_attention', canUndo: false }, conversation: null });
    const { dispatch } = await import('@/lib/executor/adapter');
    await expect(dispatch(chat, 'true', { actor: { source: 'human' } })).rejects.toThrow("didn't finish");
    const { writeFolder } = await import('@/lib/workspaces/execution-writes');
    expect(await writeFolder({ path: folder, kind: 'git' }, { kind: 'write', path: 'a.txt', content: 'x' })).toMatchObject({ status: 409, body: { code: 'folder_reserved' } });
    const { whileAdmitted } = await import('@/lib/transfer/moving');
    expect((await whileAdmitted(chat, 'pushing', async () => Response.json({}))).status).toBe(409);
    await expect(api.settle({ sessionId: chat, id: preview.requestId, choice: 'put_back' })).rejects.toMatchObject({ code: 'CONFLICT' });
    broken = false;
    expect(await api.settle({ sessionId: chat, id: preview.requestId, choice: 'put_back' })).toMatchObject({ state: 'put_back' });
    expect([text('a.txt'), fs.existsSync(at('mine.txt'))]).toEqual(['changed\n', false]);
    await say('echo working > again.txt');
    expect(text('again.txt')).toBe('working\n');
  }, 60_000);

  it('learns how one ended that its process never saw finish', async () => {
    const { turnId } = await say('echo changed > a.txt');
    const preview = await api.preview({ sessionId: chat, aim: { turnId } });
    expect(await go(preview, { turnId })).toMatchObject({ ok: true });
    const store = await import('./queries');
    store.updateRestore(preview.requestId, { result: null });
    expect((await list()).restores[0]).toMatchObject({ state: null });
    await until(async () => (await list()).restores[0]?.state === 'done', 'the restore to be reconciled');
    // One the device never began is forgotten.
    const { uuidv7 } = await import('uuidv7');
    const ghost = uuidv7();
    // Whether or not it was heard to be starting.
    for (const result of [null, { state: 'applying' as const, problem: null, fileCount: 0, files: [], step: null }]) {
      store.createRestore({ ...store.getRestore(chat, preview.requestId)!, id: ghost, heardAt: new Date().toISOString() });
      store.updateRestore(ghost, { result });
      await list();
      await until(() => !store.getRestore(chat, ghost), 'the unknown restore to go');
    }
    expect((await list()).restores).toHaveLength(1);
  }, 60_000);
});

describe('the conversation', () => {
  const controls = (session: object, revert: (at: { kind: string; id: string }) => unknown, kinds = ['before_message']) =>
    Object.assign(session, { controls: { capabilities: { revert: kinds, revertMayStopBackgroundTasks: true }, revert } });

  it('goes back with the files only when the harness says it can, and reads its history back', async () => {
    const { turnId } = await say('echo changed > a.txt');
    const asked: unknown[] = [];
    controls(fake.latest(), async (boundary) => {
      asked.push(boundary);
      return { status: 'ok', value: { snapshot: { sessionId: fake.latest().sessionId, entries: [{ id: 'earlier' }] }, filesRestored: false } };
    });
    const sent = fake.latest().received.length;
    const preview = await api.preview({ sessionId: chat, aim: { turnId } });
    expect(preview.conversation).toEqual({ supported: true, stopsBackgroundTasks: true });
    expect(await go(preview, { turnId }, { conversation: true })).toMatchObject({ ok: true, files: { state: 'done' }, conversation: { status: 'rewound' } });
    const { getTurnChanges } = await import('./queries');
    expect(asked).toEqual([{ kind: 'before_message', id: getTurnChanges(chat, turnId)!.report.turns[0]!.nativeMessageId }]);
    // A control operation, never a message.
    expect(fake.latest().received).toHaveLength(sent);
  });

  it('says which half happened when the harness fails after the files went back', async () => {
    const { turnId } = await say('echo changed > a.txt');
    controls(fake.latest(), async () => ({ status: 'failed', code: 'native_error', reason: 'history is locked', mayHaveApplied: true }));
    const preview = await api.preview({ sessionId: chat, aim: { turnId } });
    expect(await go(preview, { turnId }, { conversation: true })).toMatchObject({
      ok: true, files: { state: 'done' }, conversation: { status: 'failed', uncertain: true, message: 'history is locked' },
    });
    expect(text('a.txt')).toBe('one\ntwo\n');
    expect((await list()).restores[0]).toMatchObject({ state: 'done', conversation: { status: 'failed' } });
  });

  it('isn\'t touched when the files couldn\'t go back, and can go back alone', async () => {
    const { turnId } = await say('echo changed > a.txt');
    const revert = vi.fn(async () => ({ status: 'ok', value: { snapshot: { sessionId: fake.latest().sessionId, entries: [] }, filesRestored: false } }));
    controls(fake.latest(), revert);
    const preview = await api.preview({ sessionId: chat, aim: { turnId } });
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const rename = fs.promises.rename.bind(fs.promises);
    const failing = vi.spyOn(fs.promises, 'rename').mockImplementation(async (from, to) => { if (String(to) === at('a.txt')) throw new Error('no'); return rename(from, to); });
    expect(await go(preview, { turnId }, { conversation: true })).toMatchObject({ ok: true, files: { state: 'put_back' }, conversation: null });
    expect(revert).not.toHaveBeenCalled();
    failing.mockRestore();
    expect(await go(preview, { turnId }, { files: false, conversation: true })).toMatchObject({ ok: true, conversation: { status: 'rewound' } });
    expect(text('a.txt')).toBe('changed\n');
    // The chat keeps where that happened, and the harness is told nothing about files.
    expect((await list()).restores[0]).toMatchObject({ state: 'done', fileCount: 0, canUndo: false, conversation: { status: 'rewound' } });
    expect((await import('./service')).restoreNote(chat)).toBeNull();
  });
});
