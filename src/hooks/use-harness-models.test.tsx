import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, useEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { parseHTML } from 'linkedom';
import { trpc } from '@/lib/trpc/client';
import { useHarnessModels } from './use-harness-models';
import { VisibleModelOptions } from '@/components/settings/visible-model-options';

const fakes = vi.hoisted(() => ({
  query: vi.fn(),
  connected: new Set(['codex']),
}));
vi.mock('@/lib/trpc/client', async importOriginal => ({
  ...await importOriginal<typeof import('@/lib/trpc/client')>(),
  trpcClient: { harness: { modelsGet: { query: fakes.query } } },
}));
vi.mock('@/hooks/use-harness-connection', () => ({
  useHarnessConnection: (harness: string) => ({ connection: { connected: fakes.connected.has(harness) } }),
  useHarnessConnections: (harnesses: string[]) => harnesses.map(harness => ({ harness, connection: { connected: fakes.connected.has(harness) } })),
}));
vi.mock('@/hooks/use-model-favorites', () => ({ useModelFavorites: () => ({ favorites: [], setFavorite: vi.fn() }) }));
vi.mock('@/components/chat-ui/model-menu/model-menu-rows', () => ({ ModelMenuRows: () => null }));
vi.mock('@/hooks/use-harnesses', () => ({ useSaveHarnessModels: () => ({}) }));
vi.mock('@/components/home/execution-runtime-context', () => ({
  useExecutionRuntimeScope: () => ({ personalControls: true, canConfigureModels: true }),
}));

let root: Root;
let client: QueryClient;
let latest: ReturnType<typeof useHarnessModels>;
function Catalog() {
  const catalog = useHarnessModels('codex', { catalog: true });
  useEffect(() => { latest = catalog; }, [catalog]);
  return null;
}
async function render(children: React.ReactNode) {
  await act(async () => {
    root.render(<QueryClientProvider client={client}>{children}</QueryClientProvider>);
  });
  await act(async () => { await vi.advanceTimersByTimeAsync(1); });
}
beforeEach(() => {
  vi.useFakeTimers();
  const { window, document } = parseHTML('<html><body><main /></body></html>');
  vi.stubGlobal('window', window);
  vi.stubGlobal('document', document);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  root = createRoot(document.querySelector('main')!);
  fakes.connected.clear();
  fakes.connected.add('codex');
  fakes.query.mockReset().mockResolvedValue({
    source: 'provider', models: [{ id: 'model', label: 'Model', enabled: true }],
  });
});
afterEach(async () => {
  await act(async () => root.unmount());
  client.clear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('model reads in the browser', () => {
  it('only loads the current and connected harnesses when opening a menu', async () => {
    await render(<VisibleModelOptions currentProvider="claude" model="opus" onPick={() => {}} />);
    const queries = fakes.query.mock.calls.map(([input]) => input.query);
    expect(queries).toHaveLength(2);
    expect(queries.map(query => query.provider).sort()).toEqual(['claude', 'codex']);
    expect(queries.filter(query => query.scope === 'catalog')).toHaveLength(2);
    fakes.connected.add('opencode');
    await render(<VisibleModelOptions currentProvider="claude" model="opus" onPick={() => {}} />);
    expect(fakes.query.mock.calls.slice(2).map(([input]) => input.query.provider)).toEqual(['opencode']);
  });

  it('shows the retained catalog while rechecking after a six-minute absence', async () => {
    await render(<Catalog />);
    expect(latest.data?.models[0].id).toBe('model');
    await render(null);
    await act(async () => { await vi.advanceTimersByTimeAsync(6 * 60_000); });
    fakes.query.mockReturnValue(new Promise(() => {}));
    await render(<Catalog />);
    expect(latest.data?.models[0].id).toBe('model');
    expect(fakes.query).toHaveBeenCalledTimes(2);
    expect(latest.isLoading).toBe(false);
    expect(latest.isFetching).toBe(true);
  });

  it('rechecks a fallback catalog after thirty seconds', async () => {
    fakes.query.mockResolvedValue({ source: 'config', models: [] });
    await render(<Catalog />);
    await render(null);
    await act(async () => { await vi.advanceTimersByTimeAsync(31_000); });
    await render(<Catalog />);
    expect(fakes.query).toHaveBeenCalledTimes(2);
  });

  it('invalidates the picker projection when Settings refreshes the catalog', async () => {
    const pickerKey = trpc.harness.modelsGet.queryKey({ query: { provider: 'codex' } });
    client.setQueryData(pickerKey, {
      source: 'provider', customModelIds: [], models: [{ id: 'old', label: 'Old' }],
      enabledModelIds: ['old'], defaultModel: 'old', defaultVariant: null,
      defaultEffort: null, defaultServiceTier: null, catalogRefreshedAt: null,
      recentModelIds: [],
      catalogObservedAt: null, catalogRefreshing: false,
    });
    await render(<Catalog />);
    await act(async () => { await latest.refresh(); });
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(client.getQueryState(pickerKey)?.isInvalidated).toBe(true);
    expect(latest.data?.models[0].id).toBe('model');
  });

  it('keeps a manual refresh when an older background request finishes afterwards', async () => {
    let finish!: (data: unknown) => void;
    fakes.query.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    await render(<Catalog />);
    await act(async () => { await latest.refresh(); });
    await act(async () => { finish({ source: 'provider', models: [{ id: 'old', label: 'Old' }] }); await vi.advanceTimersByTimeAsync(1); });
    expect(latest.data?.models[0].id).toBe('model');
  });
});
