import { describe, expect, it, vi } from 'vitest';
import { QueryClient } from '@tanstack/react-query';

const fetched = vi.hoisted(() => ({ count: 0 }));
vi.mock('@/lib/trpc/client', () => ({
  trpc: {
    executions: {
      scratchpadGet: {
        queryOptions: ({ params }: { params: { id: string } }) => ({
          queryKey: ['pad', params.id],
          queryFn: async () => { fetched.count += 1; return { body: 'Plan the launch', updatedAt: 'v9' }; },
        }),
      },
    },
  },
}));

const { takePadCopy } = await import('./use-scratchpad');
const { sessionKey } = await import('@/lib/query/session-keys');

describe('takePadCopy', () => {
  it('starts loading the pad when a press finds it unloaded, so the next press shares it with its version', async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    qc.setQueryData(sessionKey('chat-1'), { executionId: 'exec-1' });
    expect(takePadCopy(qc, 'chat-1', null, 'Use [[scratchpad]]')).toBe('loading');
    await vi.waitFor(() => expect(fetched.count).toBe(1));
    await vi.waitFor(() => expect(qc.getQueryData(['pad', 'exec-1'])).toBeTruthy());
    expect(takePadCopy(qc, 'chat-1', null, 'Use [[scratchpad]]')).toEqual({ text: 'Plan the launch', version: 'v9' });
  });

  it('waits for the chat itself to load, and shares nothing from a chat with no workstream', () => {
    const qc = new QueryClient();
    expect(takePadCopy(qc, 'chat-unknown', null, 'Use [[scratchpad]]')).toBe('loading');
    qc.setQueryData(sessionKey('main-chat'), { executionId: null });
    expect(takePadCopy(qc, 'main-chat', null, 'Use [[scratchpad]]')).toBeUndefined();
    expect(takePadCopy(qc, 'main-chat', null, 'No mention')).toBeUndefined();
  });
});
