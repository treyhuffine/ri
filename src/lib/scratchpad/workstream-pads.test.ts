import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTestHome, type TestHome } from '@/test/fixtures/home';
import { mergeChatPads } from './workstream-pads';

describe('mergeChatPads', () => {
  it('moves a single chat pad as it is', () => {
    expect(mergeChatPads(null, [{ label: 'Build it', pad: 'Ask about the fence quote' }])).toBe('Ask about the fence quote');
  });

  it('puts each tab name above its part when a workstream had several, in the order given', () => {
    expect(mergeChatPads(null, [
      { label: 'Garden planner', pad: 'Water the tomatoes twice?' },
      { label: '  ', pad: 'Seeds for spring as well?' },
      { label: 'Empty', pad: ' \n ' },
    ])).toBe('**Garden planner**\n\nWater the tomatoes twice?\n\n**Untitled chat**\n\nSeeds for spring as well?');
  });

  it('keeps what the workstream already holds first, and changes nothing when the chats hold only whitespace', () => {
    expect(mergeChatPads('Already here', [{ label: 'Tab', pad: 'From the tab' }])).toBe('Already here\n\nFrom the tab');
    expect(mergeChatPads('Already here', [{ label: 'Tab', pad: '\n' }])).toBe('Already here');
    expect(mergeChatPads(null, [{ label: 'Tab', pad: '  ' }])).toBeNull();
  });
});

describe('the workstream pad in a real Home', () => {
  let home: TestHome;
  beforeEach(async () => { home = await createTestHome({ prefix: 'ri-workstream-pads-' }); });
  afterEach(async () => { await home.cleanup(); });

  async function setup() {
    const q = await import('@/lib/db/queries');
    const { getRawDb } = await import('@/lib/db');
    const { moveChatPadsToWorkstreams } = await import('./workstream-pads');
    const ws = q.createWorkspace({ name: 'Pads', cwd: home.root, isGit: false, filesToCopy: [], collapsed: false, skipLiveConfirm: false, browserEnabled: false });
    const sqlite = getRawDb();
    // What an older version left on a chat tab.
    const leave = (chatId: string, pad: string) => sqlite.prepare('UPDATE chat_sessions SET scratch_pad = ? WHERE id = ?').run(pad, chatId);
    const move = () => sqlite.transaction(() => moveChatPadsToWorkstreams(sqlite)).immediate();
    const left = () => sqlite.prepare('SELECT id, scratch_pad AS pad FROM chat_sessions WHERE scratch_pad IS NOT NULL ORDER BY id').all();
    return { q, ws, sqlite, leave, move, left };
  }

  it('moves pads into their workstream in the tab strip order, clears them, and does nothing the next time', async () => {
    const { q, ws, leave, move, left } = await setup();
    const first = q.createExecutionWithChat({ workspaceId: ws.id, harness: 'claude', label: 'First tab' }).session;
    const tab = (label: string, startedAt: string, tabSortKey: string | null) =>
      q.createChatSession({ harness: 'codex', type: 'execution', status: 'active', label, workspaceId: ws.id, executionId: first.executionId, startedAt, tabSortKey });
    // Two tabs dragged into place (by key, whatever their start) come before the never-dragged ones (by start).
    const dragged = tab('Dragged first', '2999-01-03T00:00:00.000Z', 'a0');
    const late = tab('Never dragged', '2999-01-01T00:00:00.000Z', null);
    q.updateChatSession(first.id, { tabSortKey: 'a1' });
    const other = q.createExecutionWithChat({ workspaceId: ws.id, harness: 'claude', label: 'Other work' }).session;
    const blank = q.createExecutionWithChat({ workspaceId: ws.id, harness: 'claude', label: 'Blank' }).session;
    const main = q.createChatSession({ harness: 'claude', type: 'coordinator' });

    leave(first.id, 'Water the tomatoes twice?');
    leave(dragged.id, 'Seeds for spring as well?');
    leave(late.id, 'Fence quote');
    leave(other.id, 'Ask for the review');
    leave(blank.id, '  \n');
    leave(main.id, 'Nowhere to go');
    move();

    expect(q.getExecutionScratchpad(first.executionId!)?.body).toBe(
      '**Dragged first**\n\nSeeds for spring as well?\n\n**First tab**\n\nWater the tomatoes twice?\n\n**Never dragged**\n\nFence quote',
    );
    expect(q.getExecutionScratchpad(other.executionId!)?.body).toBe('Ask for the review');
    expect(q.getExecutionScratchpad(blank.executionId!)).toBeNull();
    // Every tab of a workstream reads the same pad.
    expect(q.getSessionScratchPad(late.id)).toBe(q.getSessionScratchPad(first.id));
    // A chat with no workstream keeps its pad, unread rather than lost.
    expect(left()).toEqual([{ id: main.id, pad: 'Nowhere to go' }]);
    expect(q.getSessionScratchPad(main.id)).toBeNull();

    q.saveExecutionScratchpad(other.executionId!, 'Edited since', 'Ask for the review');
    move();
    expect(q.getExecutionScratchpad(other.executionId!)?.body).toBe('Edited since');
  });

  it('leaves a pad on its chat when the chat points at a workstream that is gone', async () => {
    const { q, ws, sqlite, leave, move, left } = await setup();
    const chat = q.createExecutionWithChat({ workspaceId: ws.id, harness: 'claude', label: 'Orphan' }).session;
    leave(chat.id, 'Keep me');
    // Damage from before: a link to a workstream row that no longer exists.
    sqlite.pragma('foreign_keys = OFF');
    sqlite.prepare("UPDATE chat_sessions SET execution_id = 'gone' WHERE id = ?").run(chat.id);
    sqlite.pragma('foreign_keys = ON');
    move();
    expect(left()).toEqual([{ id: chat.id, pad: 'Keep me' }]);
  });

  it('merges a save made from an older copy instead of erasing what another tab, device or member wrote', async () => {
    const { q, ws } = await setup();
    const executionId = q.createExecutionWithChat({ workspaceId: ws.id, harness: 'claude', label: 'Shared' }).session.executionId!;
    expect(q.saveExecutionScratchpad(executionId, 'Plan', '')).toMatchObject({ merged: false, record: { body: 'Plan' } });
    q.saveExecutionScratchpad(executionId, 'Plan\n\nfrom the phone', 'Plan');
    expect(q.saveExecutionScratchpad(executionId, 'Plan\n\nfrom the desk', 'Plan')).toMatchObject({
      merged: true,
      record: { body: 'Plan\n\nfrom the phone\n\nfrom the desk' },
    });
  });

  it('never hands the pad to an agent through the actions that list workstreams and chats', async () => {
    const { q, ws } = await setup();
    const { runAction } = await import('@/lib/actions/dispatch');
    const { session } = q.createExecutionWithChat({ workspaceId: ws.id, harness: 'claude', label: 'Private notes' });
    const task = q.createTask({ title: 'Linked work', rawInput: 'Linked work' });
    q.attachExecutionToTask(session.executionId!, task.id);
    q.saveExecutionScratchpad(session.executionId!, 'Only for the person', '');

    for (const [name, input] of [
      ['list_task_executions', { task_id: task.id }],
      ['list_workspace_sessions', { workspaceId: ws.id }],
      ['list_executions', {}],
    ] as const) {
      const result = await runAction(name, input, { remote: true } as never);
      expect(JSON.stringify(result), name).toContain(session.executionId!);
      expect(JSON.stringify(result), name).not.toContain('Only for the person');
    }
    // The way in is the person sending a message that mentions it.
    const { expandEntityMarkers } = await import('@/lib/entity-refs/expand-markers');
    q.shareScratchpadWithMessage({ messageId: 'message-1', chatSessionId: session.id, content: 'Read [[scratchpad]]', visible: 'Only for the person' });
    expect(expandEntityMarkers('Read [[scratchpad]]', q.sharedScratchpadFor('message-1'))).toBe('Read <scratchpad>\nOnly for the person\n</scratchpad>');
    // An agent naming it gets nothing.
    expect(expandEntityMarkers('Read [[scratchpad]]')).toBe('Read <scratchpad status="not shared" />');
  });

  it("refuses a copy taken from an out-of-date load, and never fills in the pad itself", async () => {
    const { q, ws } = await setup();
    const { session } = q.createExecutionWithChat({ workspaceId: ws.id, harness: 'claude', label: 'Two screens' });
    const content = 'Use [[scratchpad]]';
    // Nothing stored yet: a window that loaded nothing is current.
    expect(() => q.checkScratchpadCopy({ chatSessionId: session.id, content, version: '' })).not.toThrow();
    const saved = q.saveExecutionScratchpad(session.executionId!, 'Saved on this screen', '').record;
    expect(() => q.checkScratchpadCopy({ chatSessionId: session.id, content, version: saved.updatedAt })).not.toThrow();
    expect(() => q.checkScratchpadCopy({ chatSessionId: session.id, content, version: '' })).toThrow(/changed somewhere else/);
    // Saved again on another screen: the first window's load is out of date.
    await new Promise((resolve) => setTimeout(resolve, 5));
    q.saveExecutionScratchpad(session.executionId!, 'Saved on the other screen', 'Saved on this screen');
    expect(() => q.checkScratchpadCopy({ chatSessionId: session.id, content, version: saved.updatedAt })).toThrow(/changed somewhere else/);
    // A copy from the open pad (no version) and a message without the mention aren't checked.
    expect(() => q.checkScratchpadCopy({ chatSessionId: session.id, content })).not.toThrow();
    expect(() => q.checkScratchpadCopy({ chatSessionId: session.id, content: 'No mention', version: 'old' })).not.toThrow();
    // Without a copy from the person's app, nothing is shared.
    q.shareScratchpadWithMessage({ messageId: 'no-copy', chatSessionId: session.id, content });
    expect(q.sharedScratchpadFor('no-copy')).toBeUndefined();
  });
});
