import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestHome, type TestHome } from '@/test/fixtures/home';
import { getRawDb } from '@/lib/db';
import * as q from '@/lib/db/queries';
import { GET } from '@/lib/server/operations/sessions/rail';
import { GET as getTabs } from '@/lib/server/operations/sessions/[id]/history';
import { GET as getUnread } from '@/lib/server/operations/sessions/needs-review';
import { operationContext, unwrapOperation } from '@/lib/server/operation';
import { isSessionUnread } from '@/lib/utils/session-sort';
import type { ChatTurnStatus } from './turn-status';
import { bucketChats, chatCounts, foldTabsIntoChats, rollUpChat, type RollupChat } from './chat-rollup';

const { pending, subagents } = vi.hoisted(() => ({ pending: vi.fn((): string[] => []), subagents: new Set<string>() }));
vi.mock('./background-work', () => ({ backgroundWork: (chatId: string) => ({ subagents: subagents.has(chatId) ? 1 : 0, commands: 0 }) }));
vi.mock('@/lib/executor/status-snapshot', async (original) => ({
  ...(await original<typeof import('@/lib/executor/status-snapshot')>()),
  listSessionsWithPending: pending,
}));
vi.mock('@/lib/executor/live-state', async (original) => ({
  ...(await original<typeof import('@/lib/executor/live-state')>()),
  listForSession: (chatId: string) => [{ chatId }],
}));
vi.mock('@/lib/runner/pending-summary', () => ({ pendingSummary: ({ chatId }: { chatId: string }) => `Approve a command in ${chatId}` }));

const at = (minute: number) => `2026-11-06T10:0${minute}:00.000Z`;
const NONE = new Set<string>();
const ids = (...list: string[]) => new Set(list);

/** A tab with nothing new, its hotness set by `minute`. */
function tab(id: string, minute: number, over: Partial<RollupChat> = {}): RollupChat {
  return {
    id, status: 'active', surfaceKind: null, startedAt: at(minute), lastActivityAt: at(minute),
    lastOutcomeEventAt: at(minute), lastViewedAt: at(minute), unreadMarkerAt: null, createdByRunId: null, turnStatus: null, ...over,
  };
}
/** What an agent said at the end of its turn. */
const said = (line: string, needsYou = false): ChatTurnStatus => ({ line, needsYou, effort: null, unblocks: null, at: at(5) });
const unread = (id: string, minute: number) => tab(id, minute, { lastViewedAt: at(0) });
/** A chat: the row's tab (the most recently active) with its other open tabs. */
const chat = (row: RollupChat, ...otherTabs: RollupChat[]): RollupChat => ({ ...row, otherTabs });

describe('rollUpChat', () => {
  it('puts a chat in one list, a question first, then a reply, then a running turn', () => {
    const c = chat(tab('build', 5), unread('review', 3), tab('ask', 1));
    expect(rollUpChat(c, ids('ask'), ids('build', 'ask'))).toMatchObject({ bucket: 'needsApproval', openTabId: 'ask' });
    expect(rollUpChat(c, NONE, ids('build'))).toMatchObject({ bucket: 'unread', openTabId: 'review', unreadTabIds: ['review'] });
    expect(rollUpChat(chat(tab('build', 5), tab('review', 3)), NONE, ids('build'))).toMatchObject({ bucket: 'working', openTabId: 'build' });
    expect(rollUpChat(chat(tab('build', 5), tab('review', 3)), NONE, NONE)).toMatchObject({ bucket: 'waiting', openTabId: 'build' });
  });

  it('finds a question or reply in a tab that is not the row, even while the row works', () => {
    // The row is the most recently active tab. Before the roll-up, its
    // running turn hid the other tabs from every list.
    const c = chat(tab('build', 5), tab('ask', 2), unread('review', 1));
    const asking = rollUpChat(c, ids('ask'), ids('build', 'ask'));
    expect(asking.dot).toEqual({ isPending: true, isStreaming: true, isUnread: true, isBackground: false });
    expect(asking.openTabId).toBe('ask');
  });

  it('opens the newest reply and lists every unread tab for Mark as read', () => {
    const c = chat(tab('build', 5), unread('older', 1), unread('newer', 4), tab('marked', 2, { unreadMarkerAt: at(3) }));
    const { openTabId, unreadTabIds, dot } = rollUpChat(c, NONE, ids('build'));
    expect(openTabId).toBe('newer');
    expect(unreadTabIds).toEqual(['newer', 'marked', 'older']);
    expect(dot).toMatchObject({ isStreaming: true, isUnread: true });
  });

  it('shows the status line of the tab it opens, not the newest one\u2019s', () => {
    const c = chat(tab('build', 5, { turnStatus: said('Built it, nothing needed') }), { ...unread('copy', 2), turnStatus: said('Pick A or B', true) });
    expect(rollUpChat(c, NONE, NONE)).toMatchObject({ bucket: 'unread', openTabId: 'copy', turnStatus: { line: 'Pick A or B' } });
    expect(rollUpChat(c, ids('build'), NONE)).toMatchObject({ openTabId: 'build', turnStatus: { line: 'Built it, nothing needed' } });
    // Nothing new anywhere: the row's own.
    expect(rollUpChat(chat(tab('build', 5, { turnStatus: said('Built it') }), tab('copy', 2, { turnStatus: said('Wrote it') })), NONE, NONE).turnStatus?.line).toBe('Built it');
  });

  it('opens an unread tab that asks for you before a newer one that only reports', () => {
    const c = chat({ ...unread('report', 5), turnStatus: said('Merged, nothing needed') }, { ...unread('ask', 2), turnStatus: said('Approve the copy', true) });
    const opened = rollUpChat(c, NONE, NONE);
    expect(opened).toMatchObject({ openTabId: 'ask', turnStatus: { line: 'Approve the copy' }, unreadTabIds: ['report', 'ask'] });
  });

  it('leaves out a tab a schedule started, unless you marked it or carried it on', () => {
    const run = { ...unread('run', 3), createdByRunId: 'run-1' };
    expect(rollUpChat(chat(tab('build', 5), run), NONE, NONE)).toMatchObject({ bucket: 'waiting', unreadTabIds: [] });
    expect(rollUpChat(chat(tab('build', 5), { ...run, unreadMarkerAt: at(4) }), NONE, NONE).unreadTabIds).toEqual(['run']);
    expect(rollUpChat(chat(tab('build', 5), { ...run, personContinued: true }), NONE, NONE).unreadTabIds).toEqual(['run']);
  });

  it('never counts a tab mid-turn as unread, or one whose answer already went back', () => {
    const c = chat(unread('build', 5), tab('returned', 3, { lastViewedAt: at(0), answerReturnedAt: at(4) }));
    expect(rollUpChat(c, NONE, ids('build'))).toMatchObject({ bucket: 'working', unreadTabIds: [] });
  });

  it('shows background work from any tab, but not from one still running', () => {
    expect(rollUpChat(chat(tab('a', 2), tab('b', 1)), NONE, NONE, ids('b')).dot.isBackground).toBe(true);
    expect(rollUpChat(chat(tab('a', 2)), NONE, ids('a'), ids('a')).dot.isBackground).toBe(false);
  });

  it('has nothing to say about archived work and treats a row without tabs as one tab', () => {
    expect(rollUpChat(tab('gone', 1, { status: 'archived' }), ids('gone'), NONE)).toMatchObject({ bucket: null, openTabId: 'gone' });
    expect(rollUpChat(unread('solo', 1), NONE, NONE)).toMatchObject({ bucket: 'unread', openTabId: 'solo' });
  });
});

describe('bucketChats and chatCounts', () => {
  it('list and count each chat once, hottest first, with the tab each list opens', () => {
    const launch = chat(tab('launch', 6), unread('copy', 2));
    const solo = unread('solo', 4);
    const asking = chat(tab('plan', 3), tab('ask', 1));
    const quiet = tab('quiet', 5);
    const buckets = bucketChats([solo, launch, asking, quiet], ids('ask'), ids('launch'));
    expect(buckets.unread).toEqual([{ session: launch, openTabId: 'copy', turnStatus: null }, { session: solo, openTabId: 'solo', turnStatus: null }]);
    expect(buckets.needsApproval).toEqual([{ session: asking, openTabId: 'ask', turnStatus: null }]);
    expect(buckets.working).toEqual([]);
    expect(buckets.waiting.map((c) => c.session.id)).toEqual(['quiet']);
    expect(chatCounts([solo, launch, asking, quiet], ids('ask'), ids('launch'))).toEqual({ needs: 1, unread: 2, working: 0 });
  });

  it('leave out inactive and archived chats', () => {
    const chats = [unread('old', 1), unread('archived', 2, ), unread('fresh', 3)];
    chats[1] = { ...chats[1], status: 'archived' };
    expect(chatCounts(chats, NONE, NONE, (c) => c.id === 'old')).toEqual({ needs: 0, unread: 1, working: 0 });
  });
});

describe('foldTabsIntoChats', () => {
  it('folds a chat\u2019s listed tabs under its first and keeps tabs outside a chat', () => {
    const list = [
      { ...unread('review', 4), executionId: 'launch' },
      { ...unread('run', 3), executionId: null },
      { ...unread('copy', 2), executionId: 'launch' },
      { ...unread('solo', 1), executionId: 'other' },
    ];
    const folded = foldTabsIntoChats(list);
    expect(folded.map((c) => [c.id, c.otherTabs?.map((t) => t.id)])).toEqual([
      ['review', ['copy']], ['run', undefined], ['solo', undefined],
    ]);
    expect(rollUpChat(folded[0]!, NONE, NONE).unreadTabIds).toEqual(['review', 'copy']);
  });
});

describe('the rail', () => {
  let home: TestHome;
  beforeEach(async () => { home = await createTestHome(); pending.mockReturnValue([]); });
  afterEach(async () => { await home.cleanup(); });

  async function rail() {
    const request = new Request('http://localhost/api/sessions/rail');
    return unwrapOperation(await GET({}, operationContext(request, {}, '/sessions/rail'))).sessions;
  }

  it('sends one row per chat with its other open tabs and each tab\u2019s own read receipt', async () => {
    const workspaceId = q.createWorkspace({ name: 'Launch', cwd: home.root, isGit: false }).id;
    const { execution, session } = q.createExecutionWithChat({ workspaceId, harness: 'codex', label: 'Launch' });
    const tabOf = { workspaceId, executionId: execution.id, type: 'execution', harness: 'codex', userId: 'local' } as const;
    const reply = q.createChatSession({ ...tabOf, label: 'Review', startedAt: at(1), lastOutcomeEventAt: at(1) });
    const marked = q.createChatSession({ ...tabOf, label: 'Copy', startedAt: at(2), unreadMarkerAt: at(2) });
    q.createChatSession({ ...tabOf, status: 'archived', lastOutcomeEventAt: at(3) });
    q.createChatSession({ ...tabOf, surfaceKind: 'result_review', lastOutcomeEventAt: at(4) });
    q.updateChatSession(session.id, { lastActivityAt: at(5), lastOutcomeEventAt: at(5), lastViewedAt: at(6) });

    const rows = await rail();
    expect(rows.map((r) => r.id)).toEqual([session.id]);
    const row = rows[0]!;
    expect(row.otherTabs?.map((t) => t.id)).toEqual([marked.id, reply.id]);
    expect(row.otherTabs?.[0]).not.toHaveProperty('execution');
    expect(rollUpChat(row, NONE, ids(session.id))).toMatchObject({ bucket: 'unread', openTabId: marked.id, unreadTabIds: [marked.id, reply.id] });

    q.markSessionRead(marked.id);
    expect(rollUpChat((await rail())[0]!, NONE, ids(session.id)).unreadTabIds).toEqual([reply.id]);
    q.markSessionRead(reply.id);
    expect(rollUpChat((await rail())[0]!, NONE, ids(session.id))).toMatchObject({ bucket: 'working', unreadTabIds: [] });
  });

  it('sends each tab\u2019s status line and whether a schedule started it', async () => {
    const workspaceId = q.createWorkspace({ name: 'Launch', cwd: home.root, isGit: false }).id;
    const { execution, session } = q.createExecutionWithChat({ workspaceId, harness: 'codex', label: 'Launch' });
    const tabOf = { workspaceId, executionId: execution.id, type: 'execution', harness: 'codex', userId: 'local' } as const;
    q.updateChatSession(session.id, { lastActivityAt: at(9), lastOutcomeEventAt: at(5), lastViewedAt: at(6) });
    const ask = q.createChatSession({ ...tabOf, startedAt: at(2), lastOutcomeEventAt: at(2) });
    q.updateChatSession(ask.id, { turnStatus: said('Pick A or B', true) });
    const run = q.createRun({ harness: 'codex', triggerKind: 'cron', status: 'completed', completedAt: at(3) });
    const scheduled = q.createChatSession({ ...tabOf, startedAt: at(1), lastOutcomeEventAt: at(3), createdByRunId: run.id });
    // Everywhere outside the chat, and its own tabs inside it.
    const unreadTabs = async () => {
      const request = new Request('http://localhost/api/sessions');
      const tabs = unwrapOperation(await getTabs({ params: { id: session.id } }, operationContext(request, { params: { id: session.id } }, '/sessions/:id/history'))).sessions;
      const listed = unwrapOperation(await getUnread({}, operationContext(request, {}, '/sessions/needs-review')));
      expect(tabs.filter((t) => isSessionUnread(t)).map((t) => t.id).sort()).toEqual(listed.map((t) => t.id).sort());
      return listed.map((t) => t.id).sort();
    };
    // The schedule's own prompt, before its run ended. It isn't you.
    q.insertChatEvent({ sessionId: scheduled.id, role: 'user', source: 'user', content: 'Nightly check', createdAt: at(1) });

    const quiet = rollUpChat((await rail())[0]!, NONE, NONE);
    expect(quiet).toMatchObject({ bucket: 'unread', openTabId: ask.id, turnStatus: { line: 'Pick A or B', needsYou: true }, unreadTabIds: [ask.id] });
    expect(await unreadTabs()).toEqual([ask.id]);

    // Write in it, and its next reply is one you're waiting for.
    q.insertChatEvent({ sessionId: scheduled.id, role: 'user', source: 'user', content: 'What about the second one?', createdAt: at(4) });
    q.updateChatSession(scheduled.id, { lastOutcomeEventAt: at(5) });
    expect(rollUpChat((await rail())[0]!, NONE, NONE).unreadTabIds.sort()).toEqual([ask.id, scheduled.id].sort());
    expect(await unreadTabs()).toEqual([ask.id, scheduled.id].sort());
  });

  it('says a tab whose subagent still works is working, as the lists outside do', async () => {
    const workspaceId = q.createWorkspace({ name: 'Launch', cwd: home.root, isGit: false }).id;
    const { execution, session } = q.createExecutionWithChat({ workspaceId, harness: 'codex', label: 'Launch' });
    const other = q.createChatSession({ workspaceId, executionId: execution.id, type: 'execution', harness: 'codex', userId: 'local', startedAt: at(1) });
    subagents.add(other.id);
    const working = async () => {
      const request = new Request('http://localhost/api/sessions');
      const { sessions } = unwrapOperation(await getTabs({ params: { id: session.id } }, operationContext(request, { params: { id: session.id } }, '/sessions/:id/history')));
      return sessions.filter((t) => t.running).map((t) => t.id);
    };
    expect(await working()).toEqual([other.id]);
    // Its agent said it needs you: it isn't working on its own any more.
    q.updateChatSession(other.id, { turnStatus: said('Pick A or B', true) });
    expect(await working()).toEqual([]);
    subagents.clear();
  });

  it('finds the scheduled chats a person carried on by index, never by reading a transcript', () => {
    const plan = getRawDb().prepare('EXPLAIN QUERY PLAN ' + q.CONTINUED_SCHEDULED_CHATS_SQL).all('["a"]') as { detail: string }[];
    const detail = plan.map((step) => step.detail).join('\n');
    expect(detail).toMatch(/SEARCH s USING (COVERING )?INDEX \S+ \(id=\?\)/);
    expect(detail).toMatch(/SEARCH r USING (COVERING )?INDEX \S+ \(id=\?\)/);
    expect(detail).toMatch(/SEARCH e EXISTS USING (COVERING )?INDEX idx_chat_events_recall \(session_id=\?\)/);
    expect(detail).not.toMatch(/SCAN (s|r|e)\b/);
  });

  it('says what the chat waits on when the question is in another tab', async () => {
    const workspaceId = q.createWorkspace({ name: 'Launch', cwd: home.root, isGit: false }).id;
    const { execution, session } = q.createExecutionWithChat({ workspaceId, harness: 'codex', label: 'Launch' });
    const asking = q.createChatSession({ workspaceId, executionId: execution.id, type: 'execution', harness: 'codex', userId: 'local', startedAt: at(1) });
    q.updateChatSession(session.id, { lastActivityAt: at(5) });
    pending.mockReturnValue([asking.id]);
    const [row] = await rail();
    expect(row!.id).toBe(session.id);
    expect(row!.waitingOn).toBe(`Approve a command in ${asking.id}`);
  });

  it('reads sibling tabs through the execution and status index, never the transcript', () => {
    const plan = getRawDb().prepare('EXPLAIN QUERY PLAN ' + q.RAIL_SIBLING_TABS_SQL)
      .all('{"execution":"primary"}') as { detail: string }[];
    const detail = plan.map((step) => step.detail).join('\n');
    expect(detail).toContain('SEARCH s USING INDEX idx_chat_sessions_execution_status_activity (execution_id=? AND status=?)');
    expect(detail).not.toMatch(/SCAN s\b|chat_events/);
  });
});
