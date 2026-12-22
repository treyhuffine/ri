import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, useEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { parseHTML } from 'linkedom';
import { trpc } from '@/lib/trpc/client';
import type { ModelFavorite } from '@/db/types';
import { usePickerRows, useShowModel } from './use-picker-rows';

const fakes = vi.hoisted(() => ({
  models: vi.fn(), recent: vi.fn(), favorites: [] as ModelFavorite[], save: vi.fn(),
  connected: new Set<string>(), checking: new Set<string>(), canConfigure: true, toast: vi.fn(),
}));
vi.mock('sonner', () => ({ toast: { error: fakes.toast } }));
vi.mock('@/lib/trpc/client', async original => ({
  ...await original<typeof import('@/lib/trpc/client')>(),
  trpcClient: { harness: {
    modelsGet: { query: fakes.models }, recentModelsGet: { query: fakes.recent },
    modelFavoritesGet: { query: async () => ({ favorites: fakes.favorites }) }, modelsEnabledPut: { mutate: fakes.save },
  } },
}));
vi.mock('@/hooks/use-harness-connection', () => ({
  useHarnessConnections: (harnesses: string[]) => harnesses.map(harness => ({ harness, checking: fakes.checking.has(harness), connection: { connected: fakes.connected.has(harness) } })),
}));
vi.mock('@/components/home/execution-runtime-context', () => ({
  useExecutionRuntimeScope: () => ({ personalControls: true, canConfigureModels: fakes.canConfigure }),
}));

const catalogs: Record<string, { models: { id: string; label: string; availability?: string }[]; enabledModelIds: string[] }> = {
  codex: { models: [{ id: 'sol', label: 'Sol' }, { id: 'luna', label: 'Luna' }], enabledModelIds: ['sol'] },
  claude: { models: [{ id: 'opus', label: 'Opus' }], enabledModelIds: ['opus'] },
  opencode: { models: [{ id: 'grok', label: 'Grok' }], enabledModelIds: ['grok'] },
};
let root: Root;
let client: QueryClient;
let latest: ReturnType<typeof usePickerRows>;
let show: ReturnType<typeof useShowModel>;
type Options = Parameters<typeof usePickerRows>[0];
function Rows(props: Options) {
  const state = usePickerRows(props);
  const add = useShowModel();
  useEffect(() => { latest = state; show = add; });
  return null;
}
async function render(props: Partial<Options> = {}) {
  await act(async () => {
    root.render(<QueryClientProvider client={client}><Rows current={{ harness: 'claude', model: 'opus' }} {...props} /></QueryClientProvider>);
  });
  await act(async () => { await vi.advanceTimersByTimeAsync(1); });
}
const ids = () => latest.rows.map(row => `${row.harness}:${row.model.id}`);
const asked = () => fakes.models.mock.calls.map(([input]) => input.query.provider).sort();

beforeEach(() => {
  vi.useFakeTimers();
  const { window, document } = parseHTML('<html><body><main /></body></html>');
  vi.stubGlobal('window', window);
  vi.stubGlobal('document', document);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  root = createRoot(document.querySelector('main')!);
  fakes.connected = new Set(['codex', 'claude']);
  fakes.checking = new Set();
  fakes.canConfigure = true;
  fakes.favorites = [];
  fakes.models.mockReset().mockImplementation(async ({ query }: { query: { provider: string } }) => ({
    source: 'provider', defaultModel: 'sol', defaultVariant: null, defaultEffort: 'high', ...catalogs[query.provider],
  }));
  fakes.recent.mockReset().mockResolvedValue({ models: [{ harness: 'codex', model: 'sol', usedAt: 20 }] });
  fakes.save.mockReset().mockResolvedValue({});
  fakes.toast.mockReset();
});
afterEach(async () => {
  await act(async () => root.unmount());
  client.clear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('what the model menu lists', () => {
  it('asks only the connected providers and the one in use', async () => {
    fakes.connected = new Set(['codex']);
    await render();
    expect(asked()).toEqual(['claude', 'codex']);
    expect(latest.providers).toEqual(['codex', 'claude']);
  });

  it('asks only the chat’s own provider where there is no other chat to start', async () => {
    await render({ currentProviderOnly: true });
    expect(asked()).toEqual(['claude']);
  });

  it('marks what is in the menu and when it was used, and keeps the model in use in Recent', async () => {
    await render();
    expect(latest.rows.map(({ harness, model, listed, usedAt }) => [harness, model.id, listed, usedAt])).toEqual([
      ['codex', 'sol', true, 20], ['codex', 'luna', false, null], ['claude', 'opus', true, Number.MAX_SAFE_INTEGER],
    ]);
    expect(latest.ready).toBe(true);
    expect(latest.loading).toBe(false);
  });

  it('keeps its order while it is open, though use elsewhere moves on', async () => {
    await render();
    fakes.recent.mockResolvedValue({ models: [{ harness: 'codex', model: 'luna', usedAt: 99 }] });
    await act(async () => { await client.invalidateQueries({ queryKey: trpc.harness.recentModelsGet.queryKey({}) }); await vi.advanceTimersByTimeAsync(1); });
    expect(fakes.recent).toHaveBeenCalledTimes(2);
    expect(latest.rows.find(row => row.model.id === 'luna')?.usedAt).toBeNull();
  });

  it('is ready before a slow provider answers, and says that one is still loading', async () => {
    const answer = fakes.models.getMockImplementation()!;
    fakes.models.mockImplementation(input => input.query.provider === 'codex' ? new Promise(() => {}) : answer(input));
    await render();
    expect(latest.ready).toBe(true);
    expect(latest.loading).toBe(true);
    expect(ids()).toEqual(['claude:opus']);
  });

  it('keeps a favorite its provider dropped, and says why it can’t run', async () => {
    fakes.favorites = [{ harness: 'codex', modelId: 'gone' }];
    await render();
    expect(latest.rows.find(row => row.model.id === 'gone')?.model).toMatchObject({ availability: 'unavailable', availabilityReason: 'This model is no longer listed by this provider.' });
  });

  it('keeps a favorite whose provider is signed out, without offering that provider', async () => {
    fakes.favorites = [{ harness: 'cursor', modelId: 'composer' }];
    await render();
    expect(latest.rows.find(row => row.harness === 'cursor')).toMatchObject({ listed: false, model: { id: 'composer', availability: 'unavailable', availabilityReason: 'Connect this provider to use this model.' } });
    expect(latest.providers).toEqual(['codex', 'claude']);
    expect(asked()).not.toContain('cursor');
  });

  it('doesn’t call a favorite unavailable before its provider has answered', async () => {
    fakes.favorites = [{ harness: 'cursor', modelId: 'composer' }];
    fakes.checking = new Set(['cursor']);
    await render();
    expect(ids()).not.toContain('cursor:composer');
  });

  it('leaves another provider’s favorite out where this chat’s provider is the only choice', async () => {
    fakes.favorites = [{ harness: 'cursor', modelId: 'composer' }];
    await render({ currentProviderOnly: true });
    expect(ids()).not.toContain('cursor:composer');
  });

  it('offers a team member only what the owner enabled, plus their own favorites', async () => {
    fakes.canConfigure = false;
    await render();
    expect(ids()).toEqual(['codex:sol', 'claude:opus']);
    fakes.favorites = [{ harness: 'codex', modelId: 'luna' }];
    await act(async () => { await client.invalidateQueries({ queryKey: trpc.harness.modelFavoritesGet.pathKey() }); await vi.advanceTimersByTimeAsync(1); });
    expect(latest.rows.find(row => row.model.id === 'luna')?.model).toMatchObject({ availability: 'unavailable', availabilityReason: 'The owner has not enabled this model.' });
  });
});

describe('picking a model Settings keeps out of the menu', () => {
  const luna = { id: 'luna', label: 'Luna' };
  const list = trpc.harness.modelsGet.queryKey({ query: { provider: 'codex' } });

  it('adds it to what is saved now, not to an older copy of the list', async () => {
    await render();
    fakes.models.mockImplementation(async () => ({ source: 'provider', defaultModel: 'sol', defaultVariant: null, defaultEffort: 'high', ...catalogs.codex, enabledModelIds: ['sol', 'terra'] }));
    await act(async () => { await show('codex', luna); });
    expect(fakes.save).toHaveBeenCalledExactlyOnceWith({ body: { harness: 'codex', enabledModelIds: ['sol', 'terra', 'luna'], defaultModel: 'sol', defaultVariant: null, defaultEffort: 'high' } });
  });

  it('knows its name and effort levels before that saves', async () => {
    await render();
    client.setQueryData(list, { source: 'provider', models: [{ id: 'sol', label: 'Sol' }], enabledModelIds: ['sol'] } as never);
    fakes.save.mockReturnValue(new Promise(() => {}));
    await act(async () => { void show('codex', luna); });
    expect(client.getQueryData(list)).toMatchObject({ models: [{ id: 'sol' }, luna] });
  });

  it('says so when it can’t be added', async () => {
    await render();
    fakes.save.mockRejectedValue(new Error('The Home is busy'));
    await act(async () => { await show('codex', luna); });
    expect(fakes.toast).toHaveBeenCalledExactlyOnceWith('Could not add Luna to your visible models', { description: 'The Home is busy' });
  });

  it('saves nothing for a model already there', async () => {
    await render();
    await act(async () => { await show('codex', { id: 'sol', label: 'Sol' }); });
    expect(fakes.save).not.toHaveBeenCalled();
  });
});
