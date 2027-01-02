import { QueryClient } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { countUnsavedMutations } from '@/lib/query/mutation-meta';
import { startExecution } from './start-execution';

const api = vi.hoisted(() => ({ createSession: vi.fn(), sendMessage: vi.fn(), toast: vi.fn() }));
vi.mock('@/lib/api/workspaces', () => ({ workspacesApi: { createSession: api.createSession } }));
vi.mock('@/lib/api/sessions', () => ({ sessionsApi: { sendMessage: api.sendMessage } }));
vi.mock('sonner', () => ({ toast: { error: api.toast } }));

const FIRST = 'Fix the **login** page';
const header = (qc: QueryClient, id: string) => {
  const chat = qc.getQueryData<{ standInTitle?: string | null; titleOnItsWay?: boolean }>(['session', id]);
  return { shows: chat?.standInTitle ?? null, locked: chat?.titleOnItsWay ?? false };
};

beforeEach(() => {
  vi.clearAllMocks();
  api.createSession.mockImplementation(async (_agent: string, input: { sessionId: string }) => ({
    id: input.sessionId, type: 'execution', executionId: 'e1', label: null, standInTitle: null,
  }));
});

describe('a chat started with a message', () => {
  it('goes by that message, with its title on the way, before the message is saved', async () => {
    const qc = new QueryClient();
    let save!: () => void;
    api.sendMessage.mockReturnValue(new Promise<void>((resolve) => { save = resolve; }));
    const { sessionId, done } = startExecution(qc, { workspaceId: 'w1', message: { content: FIRST } });
    await vi.waitFor(() => expect(api.sendMessage).toHaveBeenCalled());
    expect(header(qc, sessionId)).toEqual({ shows: 'Fix the login page', locked: true });
    save();
    await done;
    expect(header(qc, sessionId)).toEqual({ shows: 'Fix the login page', locked: true });
  });

  it('takes the message back when it could not be sent, so the chat can be named', async () => {
    const qc = new QueryClient();
    api.sendMessage.mockRejectedValue(new Error('offline'));
    const { sessionId, done } = startExecution(qc, { workspaceId: 'w1', message: { content: FIRST } });
    await done;
    expect(api.toast).toHaveBeenCalledOnce();
    expect(header(qc, sessionId)).toEqual({ shows: null, locked: false });
  });

  it('says which of the two didn’t go, and where the message is now', async () => {
    const open = { label: 'Open New chat', onClick: vi.fn() };
    const putBack = vi.fn((chatStarted: boolean) => chatStarted ? { says: 'It’s back in the message box.' } : { says: 'Your message is back in New chat.', action: open });
    api.sendMessage.mockRejectedValue(new Error('The agent is busy'));
    expect(await startExecution(new QueryClient(), { workspaceId: 'w1', message: { content: FIRST }, putBack }).done).toBe(false);
    expect(putBack.mock.calls).toEqual([[true]]);
    expect(api.toast).toHaveBeenLastCalledWith("Couldn't send that message", { description: 'The agent is busy. It’s back in the message box.' });

    api.createSession.mockRejectedValue(new Error('The drive isn’t connected.'));
    expect(await startExecution(new QueryClient(), { workspaceId: 'w1', message: { content: FIRST }, putBack }).done).toBe(false);
    expect(putBack).toHaveBeenLastCalledWith(false);
    expect(api.toast).toHaveBeenLastCalledWith("Couldn't start that chat", { description: 'The drive isn’t connected. Your message is back in New chat.', action: open, duration: 12_000 });
  });

  it('makes a reload ask first until the message is saved, since this page has the only copy', async () => {
    const qc = new QueryClient();
    let save!: () => void;
    api.sendMessage.mockReturnValue(new Promise<void>((resolve) => { save = resolve; }));
    const { done } = startExecution(qc, { workspaceId: 'w1', message: { content: FIRST } });
    expect(countUnsavedMutations(qc)).toBe(1);
    await vi.waitFor(() => expect(api.sendMessage).toHaveBeenCalled());
    expect(countUnsavedMutations(qc)).toBe(1);
    save();
    await done;
    expect(countUnsavedMutations(qc)).toBe(0);
    // Nothing typed, nothing to lose.
    const empty = startExecution(qc, { workspaceId: 'w1' });
    expect(countUnsavedMutations(qc)).toBe(0);
    await empty.done;
  });

  it('never says a message is back when it couldn’t be kept', async () => {
    api.sendMessage.mockRejectedValue(new Error('offline'));
    await startExecution(new QueryClient(), { workspaceId: 'w1', message: { content: FIRST }, putBack: () => null }).done;
    expect(api.toast.mock.lastCall![1].description).not.toContain('back');
  });
});

it('leaves a chat started without a message untitled, and its name open', async () => {
  const qc = new QueryClient();
  const { sessionId, done } = startExecution(qc, { workspaceId: 'w1' });
  await done;
  expect(header(qc, sessionId)).toEqual({ shows: null, locked: false });
});
