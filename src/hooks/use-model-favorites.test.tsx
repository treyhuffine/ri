import { act, useEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { parseHTML } from 'linkedom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { trpc } from '@/lib/trpc/client';
import { useModelFavorites } from './use-model-favorites';
import type { ModelFavorite } from '@/db/types';

const fakes = vi.hoisted(() => ({ get: vi.fn(), put: vi.fn(), error: vi.fn() }));
vi.mock('@/lib/trpc/client', async original => ({
  ...await original<typeof import('@/lib/trpc/client')>(),
  trpcClient: { harness: { modelFavoritesGet: { query: fakes.get }, modelFavoritesPut: { mutate: fakes.put } } },
}));
vi.mock('sonner', () => ({ toast: { error: fakes.error } }));
let root: Root;
let client: QueryClient;
let latest: ReturnType<typeof useModelFavorites>;
function Favorites() { const state = useModelFavorites(); useEffect(() => { latest = state; }, [state]); return null; }
const key = trpc.harness.modelFavoritesGet.queryKey({});
async function mount() {
  await act(async () => { root.render(<QueryClientProvider client={client}><Favorites /></QueryClientProvider>); });
  await act(async () => { await vi.advanceTimersByTimeAsync(1); });
}
beforeEach(() => {
  vi.useFakeTimers();
  const { window, document } = parseHTML('<html><body><main /></body></html>');
  vi.stubGlobal('window', window); vi.stubGlobal('document', document); vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  root = createRoot(document.querySelector('main')!);
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  fakes.get.mockReset().mockResolvedValue({ favorites: [] });
  fakes.put.mockReset(); fakes.error.mockClear();
});
afterEach(async () => { await act(async () => root.unmount()); client.clear(); vi.useRealTimers(); vi.unstubAllGlobals(); });

it('shows an optimistic favorite before the save finishes', async () => {
  fakes.put.mockReturnValue(new Promise(() => {}));
  await mount();
  await act(async () => latest.setFavorite({ harness: 'codex', modelId: 'new-model', favorite: true }));
  expect(client.getQueryData(key)?.favorites).toEqual([{ harness: 'codex', modelId: 'new-model' }]);
  expect(fakes.put).toHaveBeenCalledWith({ body: { harness: 'codex', modelId: 'new-model', favorite: true } });
});

it('restores a failed removal without losing a different optimistic favorite', async () => {
  const first: ModelFavorite = { harness: 'codex', modelId: 'first' };
  fakes.get.mockResolvedValue({ favorites: [first] });
  let fail!: (error: Error) => void;
  fakes.put.mockReturnValueOnce(new Promise((_resolve, reject) => { fail = reject; })).mockReturnValue(new Promise(() => {}));
  await mount();
  await act(async () => latest.setFavorite({ ...first, favorite: false }));
  await act(async () => latest.setFavorite({ harness: 'claude', modelId: 'other', favorite: true }));
  await act(async () => { fail(new Error('Offline')); await vi.advanceTimersByTimeAsync(1); });
  expect(client.getQueryData(key)?.favorites).toEqual(expect.arrayContaining([first, { harness: 'claude', modelId: 'other' }]));
  expect(fakes.error).toHaveBeenCalledOnce();
});

it('reuses unchanged favorites when the picker reopens and reloads after an update notice', async () => {
  await mount();
  await act(async () => root.render(null));
  await mount();
  expect(fakes.get).toHaveBeenCalledTimes(1);
  fakes.get.mockResolvedValue({ favorites: [{ harness: 'opencode', modelId: 'fresh' }] });
  await act(async () => { await client.invalidateQueries({ queryKey: key }); await vi.advanceTimersByTimeAsync(1); });
  expect(latest.favorites).toEqual([{ harness: 'opencode', modelId: 'fresh' }]);
});

it('takes a second tap on a star while the first is saving, and sends them in order', async () => {
  let finish!: (value: unknown) => void;
  fakes.put.mockReturnValueOnce(new Promise(resolve => { finish = resolve; })).mockResolvedValue({ favorites: [] });
  await mount();
  const model: ModelFavorite = { harness: 'codex', modelId: 'quick' };
  await act(async () => latest.setFavorite({ ...model, favorite: true }));
  await act(async () => latest.setFavorite({ ...model, favorite: false }));
  expect(client.getQueryData(key)?.favorites).toEqual([]);
  expect(fakes.put).toHaveBeenCalledTimes(1);
  await act(async () => { finish({ favorites: [model] }); await vi.advanceTimersByTimeAsync(1); });
  expect(fakes.put.mock.calls.map(([input]) => input.body.favorite)).toEqual([true, false]);
  expect(client.getQueryData(key)?.favorites).toEqual([]);
});
