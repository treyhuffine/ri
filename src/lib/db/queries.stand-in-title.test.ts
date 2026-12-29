import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTestHome, type TestHome } from '@/test/fixtures/home';

let home: TestHome;
beforeEach(async () => { home = await createTestHome({ prefix: 'ri-stand-in-title-' }); });
afterEach(async () => { await home.cleanup(); });

const at = (second: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, second)).toISOString();

async function newChat() {
  const q = await import('./queries');
  const workspace = q.createWorkspace({ name: 'Titles', cwd: home.root, isGit: false });
  const execution = q.createExecution({ workspaceId: workspace.id });
  const chat = q.createChatSession({ harness: 'claude', type: 'execution', workspaceId: workspace.id, executionId: execution.id });
  const event = (source: 'user' | 'agent' | 'system', content: string, second: number, attachments: import('@/db/types').Attachment[] = []) =>
    q.insertChatEvent({ sessionId: chat.id, role: source === 'user' ? 'user' : 'assistant', source, content, attachments, createdAt: at(second) });
  return { q, workspace, execution, chat, event };
}

describe('a chat’s first message stands in for its title', () => {
  it('in every read of the chat, from the first message until the title arrives', async () => {
    const { q, workspace, execution, chat, event } = await newChat();
    const reads = () => [
      q.getChatSessionWithExecution(chat.id),
      q.listRailSessions()[0],
      q.listWorkspaceExecutions(workspace.id)[0],
      q.listChatSessions({ executionId: execution.id })[0],
      q.listHistorySessions()[0],
    ].map((row) => row!.standInTitle);
    expect(reads()).toEqual(Array(5).fill(null));

    event('system', 'Started', 0);
    event('user', 'Fix the **login** page', 1);
    event('agent', 'On it', 2);
    event('user', 'and the signup page', 3);
    expect(reads()).toEqual(Array(5).fill('Fix the login page'));

    // It's never the chat's label, so the suggestion is still taken.
    expect(q.getChatSession(chat.id)?.label).toBeNull();
    q.setGeneratedChatSessionLabel(chat.id, { label: 'Login page fix', source: 'fallback', expectedRevision: 0 });
    expect(reads()).toEqual(Array(5).fill(null));
    expect(q.getExecution(execution.id)?.label).toBe('Login page fix');
  });

  it('says a title is on its way in every read, until it settles, and never for a name the person cleared', async () => {
    const { q, workspace, execution, chat, event } = await newChat();
    const { titleOnItsWay, titleSettled } = await import('@/lib/sessions/title-progress');
    event('user', 'Fix the login page', 1);
    const reads = () => [
      q.getChatSessionWithExecution(chat.id),
      q.listRailSessions()[0],
      q.listWorkspaceExecutions(workspace.id)[0],
      q.listChatSessions({ executionId: execution.id })[0],
      q.listHistorySessions()[0],
    ].map((row) => row!.titleOnItsWay);
    expect(reads()).toEqual(Array(5).fill(false));
    titleOnItsWay(chat);
    expect(reads()).toEqual(Array(5).fill(true));
    q.updateChatSession(chat.id, { label: 'Mine' });
    q.updateChatSession(chat.id, { label: null });
    expect(reads()).toEqual(Array(5).fill(false));
    titleSettled(chat.id, { tell: false });
  });

  it('is what was asked for when another chat sent it, without the lines Ri adds for the agent', async () => {
    const { q, chat, event } = await newChat();
    q.insertChatEvent({ sessionId: chat.id, role: 'user', source: 'user', createdAt: at(1),
      content: '[Ri agent delegation. Request ID: request-1. Requesting chat: sender-1.]\nCheck the invoices',
      raw: { agentCoordination: { content: 'Check the invoices', directions: null, senderKind: 'agent' } } });
    event('agent', 'On it', 2);
    expect(q.getStandInTitle(chat)).toBe('Check the invoices');
  });

  it('shows the chat’s first message over its other tabs, blank or not, and keeps each tab its own', async () => {
    const { q, workspace, execution, chat, event } = await newChat();
    const { titleOnItsWay, titleSettled } = await import('@/lib/sessions/title-progress');
    const second = q.createChatSession({ harness: 'claude', type: 'execution', workspaceId: workspace.id, executionId: execution.id });
    expect(q.getChatSessionWithExecution(second.id)?.chatStandIn).toBeNull();
    event('user', 'Fix the login page', 1);
    titleOnItsWay(chat);
    expect(q.getChatSessionWithExecution(second.id)).toMatchObject({ standInTitle: null, titleOnItsWay: false, chatStandIn: { title: 'Fix the login page', onItsWay: true } });
    // The first tab has it as its own.
    expect(q.getChatSessionWithExecution(chat.id)).toMatchObject({ standInTitle: 'Fix the login page', chatStandIn: null });
    titleSettled(chat.id, { tell: false });
    q.setGeneratedChatSessionLabel(chat.id, { label: 'Login page fix', source: 'fallback', expectedRevision: 0 });
    expect(q.getChatSessionWithExecution(second.id)).toMatchObject({ chatStandIn: null, execution: { label: 'Login page fix' } });
  });

  it('is offered with the chats to send something to, never as their name', async () => {
    const { q, chat, event } = await newChat();
    event('user', 'Fix the login page', 1);
    expect(q.coordinationChatTargets({})).toMatchObject([{ id: chat.id, label: null, standInTitle: 'Fix the login page' }]);
  });

  it('names its files the way the message box did', async () => {
    const { q, chat, event } = await newChat();
    event('user', 'Match [[file:01a.png]]', 1, [{ fileName: '01a.png', originalName: 'mockup.png', mimeType: 'image/png', size: 1, uploadedAt: at(0) }]);
    expect(q.getStandInTitle(chat)).toBe('Match mockup.png');
  });

  it('leaves main chats unnamed', async () => {
    const { q } = await newChat();
    const main = q.createChatSession({ harness: 'claude', type: 'coordinator' });
    q.insertChatEvent({ sessionId: main.id, role: 'user', source: 'user', content: 'What’s on today?', createdAt: at(1) });
    expect(q.getChatSessionWithExecution(main.id)?.standInTitle).toBeNull();
  });

  it('seeks one chat’s first events and never sorts or scans the table', async () => {
    const { q, chat } = await newChat();
    const { getRawDb } = await import('@/lib/db');
    const plan = (getRawDb().prepare(`EXPLAIN QUERY PLAN ${q.FIRST_MESSAGE_SQL}`).all(chat.id) as { detail: string }[]).map((row) => row.detail).join('\n');
    expect(plan).toContain('idx_chat_events_session_created (session_id=?)');
    expect(plan).not.toContain('SCAN chat_events');
    expect(plan).not.toContain('TEMP B-TREE');
  });
});
