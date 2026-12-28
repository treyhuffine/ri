/**
 * When a chat's queue sends (docs/message-queue.md): only once the chat is
 * quiet after a turn that finished normally, one message per turn, never
 * after a stopped or failed turn, and at once when the person picks Send now.
 * The database is real. The runner, the harness's capabilities and the send
 * itself are stand-ins, so each case sets the chat's state directly.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { uuidv7 } from 'uuidv7';
import { APP_SHORT_ID } from '@/constants/app';

const live = vi.hoisted(() => ({ running: new Set<string>(), background: new Set<string>(), midTurn: true }));
const admitNewMessage = vi.hoisted(() => vi.fn(async (): Promise<unknown> => null));
const abort = vi.hoisted(() => vi.fn(async (chatSessionId: string) => { live.running.delete(chatSessionId); }));
const publishMessageQueue = vi.hoisted(() => vi.fn());
const sendHumanMessage = vi.hoisted(() => vi.fn(async (session: { id: string }, input: {
  id?: string; content: string; attachments: unknown[]; onSaved?: (row: unknown) => void;
}) => {
  const q = await import('@/lib/db/queries');
  const row = q.insertChatEvent({ id: input.id, sessionId: session.id, role: 'user', source: 'user', content: input.content, attachments: input.attachments as never });
  input.onSaved?.(row);
  return { ok: true as const, row: row! };
}));

vi.mock('@/lib/executor/adapter', () => ({
  isRunning: (id: string) => live.running.has(id),
  hasBackgroundTasks: (id: string) => live.background.has(id),
  abort,
  beginDispatchPreparation: () => ({ kind: 'preparation' }),
  endDispatchPreparation: () => {},
}));
vi.mock('@/lib/executor/devices', () => ({
  harnessCapabilitiesOn: async () => ({ concurrentSend: live.midTurn }),
}));
vi.mock('@/lib/sessions/send-message', () => ({ admitNewMessage, sendHumanMessage }));
vi.mock('@/lib/realtime/bus', async (original) => ({ ...(await original<typeof import('@/lib/realtime/bus')>()), publishMessageQueue }));

describe('message queue', () => {
  let tmpDir: string;
  const envKeys = [`${APP_SHORT_ID.toUpperCase()}_ROOT`, `${APP_SHORT_ID.toUpperCase()}_DB_PATH`, `${APP_SHORT_ID.toUpperCase()}_MIRROR_DISABLED`];
  const saved: Record<string, string | undefined> = {};

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ri-message-queue-'));
    for (const key of envKeys) saved[key] = process.env[key];
    process.env[envKeys[0]!] = tmpDir;
    process.env[envKeys[1]!] = path.join(tmpDir, 'data.db');
    process.env[envKeys[2]!] = '1';
    vi.resetModules();
    live.running.clear();
    live.background.clear();
    live.midTurn = true;
    admitNewMessage.mockReset().mockResolvedValue(null);
    sendHumanMessage.mockClear();
    abort.mockClear();
    publishMessageQueue.mockClear();
  });

  afterEach(() => {
    for (const key of envKeys) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  async function load() {
    const q = await import('@/lib/db/queries');
    const queue = await import('./message-queue');
    const state = await import('./message-queue-state');
    const chat = (fields: Record<string, unknown> = {}) => q.createChatSession({ harness: 'claude', type: 'execution', userId: 'local', ...fields }).id;
    const add = (chatSessionId: string, content: string) => queue.queueMessage({
      chatSessionId, id: uuidv7(), content, attachments: [], draft: { type: 'doc', content: [] }, appContext: null, apiKeyId: 'key-1',
    });
    const sentContents = () => sendHumanMessage.mock.calls.map(([, input]) => input.content);
    return { q, queue, state, chat, add, sentContents };
  }

  it('waits while the chat works, then sends when its turn finishes normally', async () => {
    const { q, queue, state, chat, add, sentContents } = await load();
    const id = chat();
    live.running.add(id);
    const queued = add(id, 'then write the tests');
    expect(q.listQueuedMessages(id).map((m) => m.content)).toEqual(['then write the tests']);
    expect(publishMessageQueue).toHaveBeenLastCalledWith(id, [expect.objectContaining({ id: queued.id, content: 'then write the tests' })], null);

    await queue.drainMessageQueue(id);
    expect(sendHumanMessage).not.toHaveBeenCalled();

    state.noteTurnEnded(id, true);
    live.running.delete(id);
    await queue.drainMessageQueue(id);
    expect(sentContents()).toEqual(['then write the tests']);
    const [, input] = sendHumanMessage.mock.calls[0]!;
    expect(input).toMatchObject({ id: queued.id, actor: { source: 'human', sessionId: null, apiKeyId: 'key-1' }, isExistingRetry: false });
    // It left the queue as it became the chat's message, under the same id.
    expect(q.listQueuedMessages(id)).toEqual([]);
    expect(q.getChatEventById(queued.id)?.content).toBe('then write the tests');
    expect(publishMessageQueue).toHaveBeenLastCalledWith(id, [], null);
  });

  it('sends when apply asks through the queue state, which never loads the send path', async () => {
    const { state, chat, add, sentContents } = await load();
    const id = chat();
    add(id, 'then write the tests');
    expect(sentContents()).toEqual([]);
    state.noteTurnEnded(id, true);
    await state.drainQueue(id);
    expect(sentContents()).toEqual(['then write the tests']);
    // Importing the queue from apply.ts would loop back to it, and that loop makes
    // Turbopack's Windows production build panic. The home's startup loads the queue.
    const source = (file: string) => fs.readFileSync(fileURLToPath(new URL(file, import.meta.url)), 'utf8');
    expect(source('../executor/apply.ts')).not.toMatch(/sessions\/message-queue['"]/);
    expect(source('../../../instrumentation.ts')).toContain("await import('@/lib/sessions/message-queue');");
  });

  it('sends one message per turn, in order', async () => {
    const { queue, state, chat, add, sentContents } = await load();
    const id = chat();
    live.running.add(id);
    add(id, 'first');
    add(id, 'second');
    state.noteTurnEnded(id, true);
    live.running.delete(id);

    await queue.drainMessageQueue(id);
    // The chat is quiet again here (the stand-in send starts no turn), and
    // the queue still waits for the first message's turn.
    await queue.drainMessageQueue(id);
    expect(sentContents()).toEqual(['first']);

    state.noteTurnEnded(id, true);
    await queue.drainMessageQueue(id);
    expect(sentContents()).toEqual(['first', 'second']);
  });

  it('holds after a stopped or failed turn, until the person sends one now', async () => {
    const { q, queue, state, chat, add, sentContents } = await load();
    const id = chat();
    live.running.add(id);
    const held = add(id, 'held');
    add(id, 'after it');
    state.noteTurnEnded(id, false);
    live.running.delete(id);
    await queue.drainMessageQueue(id);
    expect(sendHumanMessage).not.toHaveBeenCalled();

    await queue.sendQueuedNow(id, held.id, { source: 'human', sessionId: null, apiKeyId: null });
    expect(sentContents()).toEqual(['held']);
    expect(q.listQueuedMessages(id).map((m) => m.content)).toEqual(['after it']);
    // Its turn finishing moves the rest.
    state.noteTurnEnded(id, true);
    await queue.drainMessageQueue(id);
    expect(sentContents()).toEqual(['held', 'after it']);
  });

  it('sends at once a message queued after the chat went quiet from a finished turn', async () => {
    const { queue, state, chat, add, sentContents } = await load();
    const id = chat();
    state.noteTurnEnded(id, true);
    add(id, 'arrived late');
    await vi.waitFor(() => expect(sentContents()).toEqual(['arrived late']));
    expect(queue.listQueue(id).messages).toEqual([]);
  });

  it('waits for background work to finish too', async () => {
    const { queue, state, chat, add } = await load();
    const id = chat();
    live.background.add(id);
    add(id, 'after the build');
    state.noteTurnEnded(id, true);
    await queue.drainMessageQueue(id);
    expect(sendHumanMessage).not.toHaveBeenCalled();
    live.background.delete(id);
    await queue.drainMessageQueue(id);
    expect(sendHumanMessage).toHaveBeenCalledTimes(1);
  });

  it('keeps a refused message queued, says why once and holds the queue', async () => {
    const { q, queue, state, chat, add } = await load();
    const id = chat();
    live.running.add(id);
    add(id, 'over budget');
    admitNewMessage.mockResolvedValue({ ok: false, status: 402, body: { error: 'budget_exceeded', message: 'Monthly budget exceeded.' } });
    state.noteTurnEnded(id, true);
    live.running.delete(id);
    await queue.drainMessageQueue(id);
    await queue.drainMessageQueue(id);

    expect(sendHumanMessage).not.toHaveBeenCalled();
    expect(q.listQueuedMessages(id).map((m) => m.content)).toEqual(['over budget']);
    const errors = q.listChatEvents(id).filter((event) => event.source === 'error');
    expect(errors.map((event) => event.content)).toEqual(["Your queued message wasn't sent: Monthly budget exceeded. It's still in the queue."]);
    expect(state.lastTurnFinishedNormally(id)).toBe(false);
  });

  it('sends now into the turn under way on a harness that takes messages mid-turn', async () => {
    const { queue, chat, add, sentContents } = await load();
    const id = chat();
    live.running.add(id);
    const message = add(id, 'actually use the other file');
    await queue.sendQueuedNow(id, message.id, { source: 'human', sessionId: null, apiKeyId: null });
    expect(abort).not.toHaveBeenCalled();
    expect(sentContents()).toEqual(['actually use the other file']);
  });

  it('puts a message whose time came into a turn toward a goal, and waits once the goal is paused', async () => {
    const { q, queue, chat, add, sentContents } = await load();
    const id = chat();
    live.running.add(id);
    const goal = { objective: 'Ship it', typed: null, status: 'active' as const, reason: null, blockedReason: null, startedAt: new Date().toISOString(), statusAt: new Date().toISOString(), activeMs: 0 };
    q.setChatGoal(id, goal);
    const due = async (content: string) => {
      q.updateQueuedMessage(id, add(id, content).id, { sendAt: new Date(Date.now() - 1000).toISOString() });
      await queue.drainMessageQueue(id);
    };
    await due('where does it stand?');
    expect(sentContents()).toEqual(['where does it stand?']);
    q.setChatGoal(id, { ...goal, status: 'paused' });
    await due('and now?');
    expect(sentContents()).toHaveLength(1);
  });

  it('puts a message whose time came into a Persistent turn, and leaves the plain queue waiting', async () => {
    const { q, queue, state, chat, add, sentContents } = await load();
    const persistent = chat({ harness: 'codex', effort: 'persistent' });
    const ordinary = chat({ harness: 'codex', effort: 'high' });
    for (const id of [persistent, ordinary]) {
      live.running.add(id);
      state.noteTurnEnded(id, true);
      add(id, 'when you are done');
      const later = add(id, 'where does it stand?');
      q.updateQueuedMessage(id, later.id, { sendAt: new Date(Date.now() - 1000).toISOString() });
      await queue.drainMessageQueue(id);
    }
    expect(sendHumanMessage.mock.calls.map(([session, input]) => [session.id, input.content])).toEqual([[persistent, 'where does it stand?']]);
    expect(q.listQueuedMessages(persistent).map((m) => m.content)).toEqual(['when you are done']);
    expect(abort).not.toHaveBeenCalled();

    // Background work isn't a turn to join, so it waits as in any chat.
    live.running.delete(persistent);
    live.background.add(persistent);
    await queue.drainMessageQueue(persistent);
    expect(sentContents()).toHaveLength(1);
  });

  it('stops the turn first on a harness that takes one message at a time', async () => {
    const { queue, chat, add, sentContents } = await load();
    const id = chat({ harness: 'opencode' });
    live.midTurn = false;
    live.running.add(id);
    const message = add(id, 'stop and do this');
    const actor = { source: 'human' as const, sessionId: null, apiKeyId: 'key-1' };
    await queue.sendQueuedNow(id, message.id, actor);
    expect(abort).toHaveBeenCalledWith(id, actor, { forMessage: true });
    expect(sentContents()).toEqual(['stop and do this']);
  });

  it('leaves a message being sent now to Send now, even when the queue could take it', async () => {
    const { queue, state, chat, sentContents } = await load();
    const id = chat({ harness: 'opencode' });
    state.noteTurnEnded(id, true);
    const queued = queue.queueMessage({ chatSessionId: id, id: uuidv7(), content: 'now please', attachments: [], draft: null, appContext: null, apiKeyId: null, sendingNow: true });
    await queue.sendQueuedNow(id, queued.id, { source: 'human', sessionId: null, apiKeyId: null });
    expect(sentContents()).toEqual(['now please']);
  });

  it('only takes a message that was saved already out of the queue', async () => {
    const { q, queue, state, chat, add } = await load();
    const id = chat();
    live.running.add(id);
    const message = add(id, 'saved before a restart');
    q.insertChatEvent({ id: message.id, sessionId: id, role: 'user', source: 'user', content: 'saved before a restart' });
    state.noteTurnEnded(id, true);
    live.running.delete(id);
    await queue.drainMessageQueue(id);
    expect(sendHumanMessage).not.toHaveBeenCalled();
    expect(q.listQueuedMessages(id)).toEqual([]);
  });

  it('takes a message back out once, and says when it has gone', async () => {
    const { queue, chat, add } = await load();
    const id = chat();
    live.running.add(id);
    const message = add(id, 'never mind');
    expect(queue.removeFromQueue(id, message.id)?.content).toBe('never mind');
    expect(queue.removeFromQueue(id, message.id)).toBeNull();
    await expect(queue.sendQueuedNow(id, message.id, { source: 'human', sessionId: null, apiKeyId: null })).rejects.toThrow(/left the queue/);
  });

  it('queues only in a personal chat that takes messages', async () => {
    const { queue, chat, add } = await load();
    expect(() => add(chat({ surfaceKind: 'team_chat' }), 'hi')).toThrow(/shared chat/);
    expect(() => add(chat({ surfaceKind: 'result_review' }), 'hi')).toThrow(/reviewer/);
    expect(() => add(chat({ status: 'archived' }), 'hi')).toThrow(/archived/);
    expect(() => add('missing', 'hi')).toThrow(/no longer exists/);
    expect(() => queue.queueMessage({ chatSessionId: chat(), id: uuidv7(), content: '   ', attachments: [], draft: null, appContext: null, apiKeyId: null })).toThrow(/nothing to queue/);
  });

  it('fixes what @scratchpad shares when the message is queued, and forgets it when the message is taken back out', async () => {
    const { q, queue } = await load();
    const ws = q.createWorkspace({ name: 'Pads', cwd: tmpDir, isGit: false, filesToCopy: [], collapsed: false, skipLiveConfirm: false, browserEnabled: false });
    const { session } = q.createExecutionWithChat({ workspaceId: ws.id, harness: 'claude', label: 'Work' });
    q.saveExecutionScratchpad(session.executionId!, 'Stored text', '');
    live.running.add(session.id);
    const queued = (content: string, sharedScratchpad?: string) => queue.queueMessage({
      chatSessionId: session.id, id: uuidv7(), content, attachments: [], draft: null, appContext: null, apiKeyId: 'key-1', sharedScratchpad,
    });
    const seen = queued('Use [[scratchpad]]', 'What I saw on screen');
    const stored = queued('Also [[scratchpad]]');
    const plain = queued('No mention');
    // Written while they wait: none of it is shared.
    q.saveExecutionScratchpad(session.executionId!, 'Something private written later', 'Stored text');
    expect(q.sharedScratchpadFor(seen.id)).toBe('What I saw on screen');
    // Queued without a copy from the person's app: nothing is shared, the Home never fills it in.
    expect(q.sharedScratchpadFor(stored.id)).toBeUndefined();
    expect(q.sharedScratchpadFor(plain.id)).toBeUndefined();
    // Its turn coming sends it with nothing new: sendQueued passes no pad text.
    q.shareScratchpadWithMessage({ messageId: seen.id, chatSessionId: session.id, content: 'Use [[scratchpad]]' });
    expect(q.sharedScratchpadFor(seen.id)).toBe('What I saw on screen');
    // Taken back out (to edit), it shares the pad as it is when queued again.
    queue.removeFromQueue(session.id, seen.id);
    expect(q.sharedScratchpadFor(seen.id)).toBeUndefined();
  });

  it('sends a queued message as one from the queue, so its delivery makes no new scratchpad copy', async () => {
    const { queue, chat } = await load();
    const chatId = chat();
    const queued = queue.queueMessage({ chatSessionId: chatId, id: uuidv7(), content: 'Use [[scratchpad]]', attachments: [], draft: null, appContext: null, apiKeyId: 'key-1', sendingNow: true });
    await queue.sendQueuedNow(chatId, queued.id, { source: 'human', sessionId: null, apiKeyId: null });
    expect(sendHumanMessage.mock.calls.at(-1)?.[1]).toMatchObject({ id: queued.id, fromQueue: true });
  });
});
