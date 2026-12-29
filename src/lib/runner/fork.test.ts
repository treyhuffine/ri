import { getProvider, type ConversationTurn, type ProviderModule } from '@agentex/agent';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openFork } from './fork';

const conversations = vi.hoisted(() => ({ read: vi.fn(), fork: vi.fn() }));
vi.mock('@agentex/agent', async (original) => ({ ...await original<typeof import('@agentex/agent')>(), providerConversations: () => conversations }));

let home: string;
beforeEach(() => { home = fs.mkdtempSync(path.join(os.tmpdir(), 'ri-fork-')); vi.stubEnv('CLAUDE_CONFIG_DIR', home); vi.clearAllMocks(); });
afterEach(() => { vi.unstubAllEnvs(); fs.rmSync(home, { recursive: true, force: true }); });

const ctx = () => ({ cwd: home, env: {}, config: {} });
const point = { sessionId: '0f6b1f6e-8d0c-4f5e-9d8e-0c4f5e9d8e0c', eventId: 'record-7', messageId: 'message-7', turnId: null };
const turn = (id: string, ...messageIds: string[]): ConversationTurn => ({ id, prompt: null, messageIds });
const codex = { type: 'codex' } as ProviderModule;
const GONE = /saved conversation this chat goes on from is gone/;

describe('Claude Code', () => {
  const save = () => {
    const folder = path.join(home, 'projects', 'any-project');
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(path.join(folder, `${point.sessionId}.jsonl`), '{"type":"system","subtype":"init"}\n');
  };

  it('resumes the original as a copy that stops at the record', async () => {
    save();
    expect(await openFork(getProvider('claude'), point, ctx())).toEqual({
      sessionId: point.sessionId, extraArgs: ['--fork-session', '--resume-session-at', 'record-7'],
    });
    expect(conversations.fork).not.toHaveBeenCalled();
  });

  it('says so when Claude Code has cleared the saved conversation', async () => {
    await expect(openFork(getProvider('claude'), point, ctx())).rejects.toMatchObject({ code: 'invalid_state', message: expect.stringMatching(GONE) });
    save();
    await expect(openFork(getProvider('claude'), { ...point, eventId: null }, ctx())).rejects.toThrow(GONE);
  });
});

describe('a harness that copies whole turns', () => {
  it('copies up to the end of the turn it was given', async () => {
    conversations.fork.mockResolvedValue({ status: 'ok', value: { sessionId: 'copy' } });
    expect(await openFork(codex, { ...point, turnId: 'turn-2' }, ctx())).toEqual({ sessionId: 'copy', extraArgs: [] });
    expect(conversations.fork).toHaveBeenCalledWith(point.sessionId, { kind: 'after_turn', turnId: 'turn-2' }, ctx());
    expect(conversations.read).not.toHaveBeenCalled();
  });

  it('finds the turn by one of its messages where the harness names only those', async () => {
    conversations.read.mockResolvedValue({ status: 'ok', value: { sessionId: 's', complete: true, native: [], turns: [turn('turn-1', 'message-1'), turn('turn-2', 'message-6', 'message-7')] } });
    conversations.fork.mockResolvedValue({ status: 'ok', value: { sessionId: 'copy' } });
    await openFork(codex, point, ctx());
    expect(conversations.fork).toHaveBeenCalledWith(point.sessionId, { kind: 'after_turn', turnId: 'turn-2' }, ctx());
  });

  it('never copies from somewhere else when the message or conversation is gone', async () => {
    conversations.read.mockResolvedValue({ status: 'ok', value: { sessionId: 's', complete: true, native: [], turns: [turn('turn-1', 'message-1')] } });
    await expect(openFork(codex, point, ctx())).rejects.toThrow(GONE);
    conversations.read.mockResolvedValue({ status: 'rejected', code: 'not_found', reason: 'no such thread' });
    await expect(openFork(codex, point, ctx())).rejects.toThrow(GONE);
    expect(conversations.fork).not.toHaveBeenCalled();
    conversations.fork.mockResolvedValue({ status: 'failed', reason: 'The disk is full' });
    await expect(openFork(codex, { ...point, turnId: 'turn-1' }, ctx())).rejects.toThrow('Couldn\'t fork the conversation. The disk is full');
  });
});
