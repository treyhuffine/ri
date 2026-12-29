import { QueryClient } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { trpc } from '@/lib/trpc/client';
import { startExecution } from './start-execution';

const api = vi.hoisted(() => ({ createSession: vi.fn(), sendMessage: vi.fn(), toast: vi.fn() }));
vi.mock('@/lib/api/workspaces', () => ({ workspacesApi: { createSession: api.createSession } }));
vi.mock('@/lib/api/sessions', () => ({ sessionsApi: { sendMessage: api.sendMessage } }));
vi.mock('sonner', () => ({ toast: { error: api.toast } }));

const FIRST = 'Fix the **login** page';
const header = (qc: QueryClient, id: string) => qc.getQueryData<{ standInTitle?: string | null }>(['session', id])?.standInTitle ?? null;
const runtime = (qc: QueryClient, id: string) => qc.getQueryState<{ running: boolean }>(trpc.sessions.runtimeStatusGet.queryKey({ params: { id } }));

beforeEach(() => {
  vi.clearAllMocks();
  api.createSession.mockImplementation(async (_agent: string, input: { sessionId: string }) => ({
    id: input.sessionId, type: 'execution', executionId: 'e1', label: null, standInTitle: null,
  }));
});

describe('a chat started with a message', () => {
  it('goes by that message, as a chat already starting its turn, before the message is saved', async () => {
    const qc = new QueryClient();
    let save!: () => void;
    api.sendMessage.mockReturnValue(new Promise<void>((resolve) => { save = resolve; }));
    const { sessionId, done } = startExecution(qc, { workspaceId: 'w1', message: { content: FIRST } });
    await vi.waitFor(() => expect(api.sendMessage).toHaveBeenCalled());
    expect(header(qc, sessionId)).toBe('Fix the login page');
    expect(runtime(qc, sessionId)?.data?.running).toBe(true);
    save();
    await done;
    expect(header(qc, sessionId)).toBe('Fix the login page');
  });

  it('takes the message back when it could not be sent, and asks whether anything runs', async () => {
    const qc = new QueryClient();
    api.sendMessage.mockRejectedValue(new Error('offline'));
    const { sessionId, done } = startExecution(qc, { workspaceId: 'w1', message: { content: FIRST } });
    await done;
    expect(api.toast).toHaveBeenCalledOnce();
    expect(header(qc, sessionId)).toBeNull();
    expect(runtime(qc, sessionId)?.isInvalidated).toBe(true);
  });
});

it('leaves a chat started without a message untitled and idle', async () => {
  const qc = new QueryClient();
  const { sessionId, done } = startExecution(qc, { workspaceId: 'w1' });
  await done;
  expect(header(qc, sessionId)).toBeNull();
  expect(runtime(qc, sessionId)).toBeUndefined();
});
