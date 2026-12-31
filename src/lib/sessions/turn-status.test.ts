/**
 * Status lines (docs/chat-status-lines.md): a chat's agent sets one at the end
 * of its turn, it never changes whether the chat is read, and a new message or
 * turning the trial off clears it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

let root: string;
const saved = new Map<string, string | undefined>();
beforeEach(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'ri-turn-status-'));
  for (const key of ['RI_ROOT', 'RI_DB_PATH', 'RI_MIRROR_DISABLED']) saved.set(key, process.env[key]);
  process.env.RI_ROOT = root;
  process.env.RI_DB_PATH = path.join(root, 'data.db');
  process.env.RI_MIRROR_DISABLED = '1';
  vi.resetModules();
  const { resetDb } = await import('@/lib/db');
  resetDb();
});
afterEach(async () => {
  const { resetDb } = await import('@/lib/db');
  resetDb();
  for (const [key, value] of saved) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  fs.rmSync(root, { recursive: true, force: true });
});

const caller = (sessionId: string) => ({ remote: true, actor: { source: 'ai' as const, sessionId } });

async function executionChat() {
  const q = await import('@/lib/db/queries');
  const workspace = q.createWorkspace({ name: 'Website', cwd: root, isGit: false });
  const execution = q.createExecution({ workspaceId: workspace.id });
  const chat = q.createChatSession({ type: 'execution', harness: 'claude', workspaceId: workspace.id, executionId: execution.id });
  return { q, chat };
}

const listed = (q: typeof import('@/lib/db/queries'), id: string) =>
  q.listNeedsReviewSessionCandidates().some((s) => s.id === id);

describe('set_chat_status', () => {
  it("sets the calling chat's own status line", async () => {
    const { q, chat } = await executionChat();
    const { runAction } = await import('@/lib/actions/dispatch');
    const response = await runAction('set_chat_status', {
      line: 'Pick A or B for the pricing table', needs_you: true, effort: 'quick', unblocks: 'the pricing page release',
    }, caller(chat.id));
    expect(response.ok).toBe(true);
    expect(q.getChatSession(chat.id)?.turnStatus).toMatchObject({
      line: 'Pick A or B for the pricing table', needsYou: true, effort: 'quick', unblocks: 'the pricing page release',
    });
  });

  it("keeps a report's line and drops the size and payoff that only an ask has", async () => {
    const { q, chat } = await executionChat();
    const { runAction } = await import('@/lib/actions/dispatch');
    await runAction('set_chat_status', { line: 'Merged the login fix, nothing needed', needs_you: false, effort: 'block', unblocks: 'x' }, caller(chat.id));
    expect(q.getChatSession(chat.id)?.turnStatus).toMatchObject({ line: 'Merged the login fix, nothing needed', needsYou: false, effort: null, unblocks: null });
  });

  it('needs a signed chat, and refuses while status lines are off', async () => {
    const { q, chat } = await executionChat();
    const { runAction } = await import('@/lib/actions/dispatch');
    expect((await runAction('set_chat_status', { line: 'x', needs_you: false }, { remote: true })).error?.code).toBe('unsupported');
    q.updateUserState({ chatStatusLines: false });
    expect((await runAction('set_chat_status', { line: 'x', needs_you: false }, caller(chat.id))).error?.code).toBe('unsupported');
    expect(q.getChatSession(chat.id)?.turnStatus).toBeNull();
  });
});

describe('a status that waits on the person', () => {
  const ask = { line: 'Test the preview on your phone', needsYou: true, effort: 'minutes' as const, unblocks: null, at: new Date().toISOString() };

  it("doesn't make a chat unread on its own", async () => {
    const { q, chat } = await executionChat();
    const { isSessionUnread } = await import('@/lib/utils/session-sort');
    q.setChatTurnStatus(chat.id, ask);
    expect(isSessionUnread(q.getChatSession(chat.id)!)).toBe(false);
    expect(listed(q, chat.id)).toBe(false);
  });

  it('goes read on a look like any chat, and keeps its line', async () => {
    const { q, chat } = await executionChat();
    const { markConversationRead } = await import('./view-state');
    const { isSessionUnread } = await import('@/lib/utils/session-sort');
    q.bumpSessionOutcome(chat.id);
    q.setChatTurnStatus(chat.id, ask);
    expect(isSessionUnread(q.getChatSession(chat.id)!)).toBe(true);
    expect(listed(q, chat.id)).toBe(true);

    markConversationRead(null, chat.id, true);
    expect(isSessionUnread(q.getChatSession(chat.id)!)).toBe(false);
    expect(listed(q, chat.id)).toBe(false);
    expect(q.getChatSession(chat.id)?.turnStatus?.line).toBe('Test the preview on your phone');
  });

  it("is cleared by a new message to the chat, not by the agent's own output", async () => {
    const { q, chat } = await executionChat();
    q.setChatTurnStatus(chat.id, ask);
    q.insertChatEvent({ sessionId: chat.id, role: 'assistant', source: 'agent', content: 'One more thing.' });
    expect(q.getChatSession(chat.id)?.turnStatus).not.toBeNull();
    q.insertChatEvent({ sessionId: chat.id, role: 'user', source: 'user', content: 'Go with A.' });
    expect(q.getChatSession(chat.id)?.turnStatus).toBeNull();
  });

  it('is cleared everywhere when status lines are turned off', async () => {
    const { q, chat } = await executionChat();
    q.setChatTurnStatus(chat.id, ask);
    q.updateUserState({ chatStatusLines: false });
    expect(q.getChatSession(chat.id)?.turnStatus).toBeNull();
    expect(q.chatStatusLinesEnabled()).toBe(false);
  });
});

describe('settling an ask without a reply', () => {
  const at = '2026-12-01T10:00:00.000Z';
  const merge = { line: 'Merge #41, the login fix', needsYou: true, effort: 'quick' as const, unblocks: 'the release', at };

  it('stops it waiting on the person everywhere, keeps its line, and can be taken back', async () => {
    const { q, chat } = await executionChat();
    q.setChatTurnStatus(chat.id, merge);
    expect(q.settleChatTurnStatus(chat.id, at, true)).toMatchObject({ line: merge.line, needsYou: false, settledAt: expect.any(String) });
    expect(q.getChatSession(chat.id)?.turnStatus?.needsYou).toBe(false);
    // Saying it twice changes nothing.
    const first = q.getChatSession(chat.id)?.turnStatus;
    expect(q.settleChatTurnStatus(chat.id, at, true)).toEqual(first);
    q.settleChatTurnStatus(chat.id, at, false);
    expect(q.getChatSession(chat.id)?.turnStatus).toEqual(merge);
  });

  it("leaves a newer ask alone, and doesn't turn a report into an ask", async () => {
    const { q, chat } = await executionChat();
    q.setChatTurnStatus(chat.id, { ...merge, at: '2026-12-02T10:00:00.000Z' });
    q.settleChatTurnStatus(chat.id, at, true);
    expect(q.getChatSession(chat.id)?.turnStatus?.needsYou).toBe(true);
    q.setChatTurnStatus(chat.id, { ...merge, needsYou: false });
    q.settleChatTurnStatus(chat.id, at, false);
    expect(q.getChatSession(chat.id)?.turnStatus?.needsYou).toBe(false);
  });

  it('knows which pull requests an ask is about, in any repository its chat worked in', async () => {
    const { askedPulls } = await import('./turn-status');
    const app = { repo: 'acme/app', number: 41 }, site = { repo: 'acme/site', number: 12 }, kit = { repo: 'acme/kit', number: 41 };
    expect(askedPulls('Merge #41', [app, site])).toEqual({ pulls: [app], known: true });
    expect(askedPulls('Merge app#41 and Site#12, then restart', [app, site, kit])).toEqual({ pulls: [app, site], known: true });
    // Either of two, or one the chat never recorded: not enough to say it's done.
    expect(askedPulls('Merge #41 and #12', [app, site, kit])).toEqual({ pulls: [site], known: false });
    expect(askedPulls('Merge #41, it closes #7', [app])).toEqual({ pulls: [app], known: false });
    // Another repository's, whatever its number: never this one's.
    expect(askedPulls('Merge site#41', [app])).toEqual({ pulls: [], known: false });
    for (const line of ['Merge site PR #41', 'Merge another/app#41', 'Merge another/app PR #41']) expect([line, askedPulls(line, [app])]).toEqual([line, { pulls: [], known: false }]);
    for (const line of ['Merge PR#41', 'Merge app PR #41', 'Merge acme/app#41', 'Merge the login fix PR #41', 'OK to merge pull request #41?']) expect([line, askedPulls(line, [app])]).toEqual([line, { pulls: [app], known: true }]);
    // Moved to another owner, so recorded twice.
    expect(askedPulls('Merge #41', [app, { ...app, repo: 'old-owner/app' }])).toEqual({ pulls: [app], known: true });
    // None named: its only one, and only when merging is the whole ask.
    expect(askedPulls('Merge the login fix', [app]).pulls).toEqual([app]);
    expect(askedPulls('Merge the login fix', [app, site]).pulls).toEqual([]);
    expect(askedPulls('Test the login fix', [app]).pulls).toEqual([]);
  });

  it('only when merging was the whole ask', async () => {
    const { asksOnlyToMerge } = await import('./turn-status');
    for (const line of [
      'Merge #41', 'Merge it', 'merge?', 'Review and merge the login fix', 'OK to merge PR #41?', 'Merge app#41 and site#12', 'Merge PRs #41, #42, and #43.', 'Merge #41, the login fix',
      'Say go and I merge #41', 'Merge kit PR #14 when ready', 'Merge #41 (the login fix)', 'Can I merge these two?', 'Please review #41 and merge it',
    ]) expect([line, asksOnlyToMerge(line)]).toEqual([line, true]);
    for (const line of [
      'Merge #41, then restart Ri', 'Merge #41 and deploy', 'Test the preview, then merge', 'Pick A or B before I merge', 'Try it on your phone', 'The merge failed, restart it',
      'Merge #41 & tag v2', 'Merge #41 (also run migrations)', 'Merge #41 (170b328)', `${'check and '.repeat(16)}nothing`,
      'Merge #41, notify QA', 'Merge #41: notify QA', 'Confirm the merge of #41 went live', 'Merge conflicts in #41 need your call', 'Merge queue is stuck on #41', "Don't merge #41 yet", 'Look at #41, it says merge',
    ]) {
      expect([line, asksOnlyToMerge(line)]).toEqual([line, false]);
    }
  });
});

describe('the rule in the brief', () => {
  it("rides an execution's messages while status lines are on, and nothing else", async () => {
    const { q, chat } = await executionChat();
    const { turnStatusInstructions } = await import('./turn-status-instructions');
    const { withWorkResultSessionInstructions } = await import('@/lib/work-results/instructions');
    const rule = turnStatusInstructions(chat);
    expect(rule).toContain('set_chat_status');
    expect(rule).toContain('verb first');
    expect(withWorkResultSessionInstructions('Fix the login bug', null, [rule])).toContain('# Status line');
    // Not for a chat that isn't an execution's, nor a reviewer.
    expect(turnStatusInstructions({ executionId: null, surfaceKind: null })).toBe('');
    expect(turnStatusInstructions({ executionId: chat.executionId, surfaceKind: 'result_review' })).toBe('');
    q.updateUserState({ chatStatusLines: false });
    expect(turnStatusInstructions(chat)).toBe('');
  });
});
