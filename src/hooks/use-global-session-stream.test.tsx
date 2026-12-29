import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { parseHTML } from 'linkedom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useGlobalSessionStream } from './use-global-session-stream';
import { trpc } from '@/lib/trpc/client';

const stream = vi.hoisted(() => ({ listener: null as null | ((event: string, data: unknown) => void) }));
vi.mock('@/lib/realtime/page-stream', () => ({ pageStream: () => ({ subscribeGlobal: (listener: (event: string, data: unknown) => void) => { stream.listener = listener; return () => { stream.listener = null; }; } }) }));

let client: QueryClient;
beforeEach(() => {
  const { window, document } = parseHTML('<!doctype html><html><body></body></html>');
  vi.stubGlobal('window', window); vi.stubGlobal('document', document); vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  client = new QueryClient();
});
afterEach(() => { client.clear(); vi.unstubAllGlobals(); });

function Listens() { useGlobalSessionStream(); return null; }

it('refreshes personal favorites after another window changes them and after reconnect', async () => {
  const root = createRoot(document.createElement('div'));
  const key = trpc.harness.modelFavoritesGet.queryKey({});
  const catalog = trpc.harness.modelsGet.queryKey({ query: { provider: 'codex' } });
  try {
    await act(async () => root.render(createElement(QueryClientProvider, { client }, createElement(Listens))));
    client.setQueryData(key, { favorites: [] });
    client.setQueryData<unknown>(catalog, { models: [] });
    act(() => stream.listener!('model_favorites_updated', {}));
    expect(client.getQueryState(key)?.isInvalidated).toBe(true);
    expect(client.getQueryState(catalog)?.isInvalidated).toBe(false);
    client.setQueryData(key, { favorites: [] });
    act(() => stream.listener!('ready', {}));
    expect(client.getQueryState(key)?.isInvalidated).toBe(true);
  } finally { await act(async () => root.unmount()); }
});

it('updates both model projections for the changed harness and catches up on reconnect', async () => {
  const root = createRoot(document.createElement('div'));
  const codex = trpc.harness.modelsGet.queryKey({ query: { provider: 'codex' } });
  const catalog = trpc.harness.modelsGet.queryKey({ query: { provider: 'codex', scope: 'catalog' } });
  const claude = trpc.harness.modelsGet.queryKey({ query: { provider: 'claude' } });
  for (const key of [codex, catalog, claude]) client.setQueryData<unknown>(key, { models: [] });
  try {
    await act(async () => root.render(createElement(QueryClientProvider, { client }, createElement(Listens))));
    act(() => stream.listener!('harness_models_updated', { harness: 'codex' }));
    expect(client.getQueryState(codex)?.isInvalidated).toBe(true);
    expect(client.getQueryState(catalog)?.isInvalidated).toBe(true);
    expect(client.getQueryState(claude)?.isInvalidated).toBe(false);
    act(() => stream.listener!('ready', {}));
    expect(client.getQueryState(claude)?.isInvalidated).toBe(true);
  } finally { await act(async () => root.unmount()); }
});

it('refreshes the rows of chats archived or reopened anywhere, siblings included, and not their transcripts', async () => {
  const root = createRoot(document.createElement('div'));
  client.setQueryData(['session', 'archived-chat'], { id: 'archived-chat', executionId: 'execution-1' });
  client.setQueryData(['session', 'sibling-chat'], { id: 'sibling-chat', executionId: 'execution-1' });
  client.setQueryData(['session', 'other-chat'], { id: 'other-chat', executionId: 'execution-2' });
  client.setQueryData(['session', 'archived-chat', 'events'], []);
  try {
    await act(async () => root.render(createElement(QueryClientProvider, { client }, createElement(Listens))));
    act(() => stream.listener!('session_updated', { sessionId: 'archived-chat', executionId: 'execution-1', reason: 'lifecycle' }));
    const invalidated = (key: unknown[]) => client.getQueryState(key)?.isInvalidated;
    expect(invalidated(['session', 'archived-chat'])).toBe(true);
    expect(invalidated(['session', 'sibling-chat'])).toBe(true);
    expect(invalidated(['session', 'other-chat'])).toBe(false);
    expect(invalidated(['session', 'archived-chat', 'events'])).toBe(false);
  } finally { await act(async () => root.unmount()); }
});

it('reads the devices again on a device event and on every reconnect, since device events are not replayed', async () => {
  const root = createRoot(document.createElement('div'));
  const invalidated = () => client.getQueryState(['devices'])?.isInvalidated;
  const fresh = () => client.setQueryData(['devices'], [{ id: 'laptop', worker: { connected: true } }]);
  try {
    await act(async () => root.render(createElement(QueryClientProvider, { client }, createElement(Listens))));
    fresh();
    act(() => stream.listener!('session_updated', { sessionId: 'chat', reason: 'runtime' }));
    expect(invalidated()).toBe(false);
    // The laptop dropped while the stream was down: the event never came, so the reconnect must catch it.
    act(() => stream.listener!('ready', { resumed: true }));
    expect(invalidated()).toBe(true);
    fresh();
    act(() => stream.listener!('device_updated', { deviceId: 'laptop' }));
    expect(invalidated()).toBe(true);
  } finally { await act(async () => root.unmount()); }
});

it.each([['device_updated', { deviceId: 'laptop' }], ['ready', { resumed: true }]] as const)("reads every agent's Run on and folders again on %s: they say whether a computer is connected too", async (event, data) => {
  const root = createRoot(document.createElement('div'));
  const invalidated = (key: unknown[]) => client.getQueryState(key)?.isInvalidated;
  for (const key of [['workspaces', 'a', 'run-on'], ['workspaces', 'b', 'run-on'], ['workspaces', 'a', 'folders'], ['workspaces', 'a', 'setup-plan', 'laptop']]) client.setQueryData(key, {});
  try {
    await act(async () => root.render(createElement(QueryClientProvider, { client }, createElement(Listens))));
    act(() => stream.listener!(event, data));
    expect(invalidated(['workspaces', 'a', 'run-on'])).toBe(true);
    expect(invalidated(['workspaces', 'b', 'run-on'])).toBe(true);
    expect(invalidated(['workspaces', 'a', 'folders'])).toBe(true);
    // Nothing else about an agent depends on it.
    expect(invalidated(['workspaces', 'a', 'setup-plan', 'laptop'])).toBe(false);
  } finally { await act(async () => root.unmount()); }
});

it('refreshes recent chats and open search results when a chat gets its title, and not on every other change', async () => {
  const root = createRoot(document.createElement('div'));
  const lists = [['sessions', 'history'], ['sessions', 'history', 'agent-1'], ['sessions', 'search', 'login']];
  for (const key of lists) client.setQueryData(key, { sessions: [] });
  const stale = () => lists.map((key) => client.getQueryState(key)?.isInvalidated);
  try {
    await act(async () => root.render(createElement(QueryClientProvider, { client }, createElement(Listens))));
    act(() => stream.listener!('session_updated', { sessionId: 'c1', executionId: 'e1', reason: 'runtime' }));
    expect(stale()).toEqual([false, false, false]);
    act(() => stream.listener!('session_updated', { sessionId: 'c1', executionId: 'e1', reason: 'title' }));
    expect(stale()).toEqual([true, true, true]);
  } finally { await act(async () => root.unmount()); }
});
