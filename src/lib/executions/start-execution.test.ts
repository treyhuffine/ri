import { QueryClient } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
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
});

it('leaves a chat started without a message untitled, and its name open', async () => {
  const qc = new QueryClient();
  const { sessionId, done } = startExecution(qc, { workspaceId: 'w1' });
  await done;
  expect(header(qc, sessionId)).toEqual({ shows: null, locked: false });
});
