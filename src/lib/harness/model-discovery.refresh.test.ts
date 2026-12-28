/**
 * A cached catalog is not proof a model is gone. OpenCode answered every new
 * server's first request with no models, and Ri kept that answer for 15
 * minutes, so every OpenCode chat and schedule in that window was refused
 * (or quietly moved off its default model). These pin the rules that keep one
 * bad read from doing that without slowing anything else: a stand-in answer is
 * kept briefly and checked against the harness once before anything is refused
 * or replaced, while a live answer is trusted as it is.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ListModelsOptions, ProviderModel } from '@agentex/agent';

const listModels = vi.hoisted(() => vi.fn<(options: ListModelsOptions) => Promise<ProviderModel[]>>());

vi.mock('@agentex/agent', () => ({ getProvider: () => ({ listModels }) }));
vi.mock('./runtime', () => ({
  runtimeContextForHarness: async (_provider: string, options: { cwd?: string; refresh?: boolean }) => ({
    cwd: options.cwd ?? '/agent',
    ...(options.refresh ? { refresh: true } : {}),
  }),
  getHarnessRuntime: async () => ({
    binary: { status: 'supported', command: 'opencode', version: '2.4.1', protocolProfile: 'opencode-server-auth-v2' },
  }),
}));
vi.mock('@/lib/db/queries', () => ({
  getHarnessSettings: () => undefined,
  ensureHarnessSettings: vi.fn(),
  getUserState: vi.fn(),
  setHomeDefaultSelection: vi.fn(),
  upsertHarnessSettings: vi.fn(),
}));

const { clearHarnessModelCache, getHarnessModels, resolveHarnessSelection, HarnessSelectionError } = await import('./model-discovery');

const model = (id: string): ProviderModel => ({ id, name: id, provider: id.split('/')[0], providerName: id.split('/')[0] });
const OPUS = 'anthropic/claude-opus-5-5';
const SONNET = 'anthropic/claude-sonnet-5-5';
const T0 = Date.parse('2026-12-07T22:00:00.000Z');

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(T0);
  clearHarnessModelCache();
  listModels.mockReset();
});
afterEach(() => vi.useRealTimers());

describe('a stand-in catalog is checked again before a model is refused', () => {
  it('starts on a model once a fresh read offers it', async () => {
    listModels.mockResolvedValueOnce([]).mockResolvedValue([model(OPUS)]);
    const selection = await resolveHarnessSelection('opencode', { model: OPUS });
    expect(selection.model).toBe(OPUS);
    expect(listModels).toHaveBeenCalledTimes(2);
    expect(listModels.mock.calls[1]![0].cacheTtlMs).toBe(0);
  });

  it('keeps a default model instead of replacing it when a fresh read offers it', async () => {
    listModels.mockResolvedValueOnce([]).mockResolvedValue([model(SONNET), model(OPUS)]);
    const selection = await resolveHarnessSelection('opencode', { model: OPUS }, { repairInvalidModel: true });
    expect(selection.model).toBe(OPUS);
  });

  it('says no models are available only when a fresh read has none either', async () => {
    listModels.mockResolvedValue([]);
    await expect(resolveHarnessSelection('opencode', { model: OPUS })).rejects.toThrow('No models are available for opencode');
    expect(listModels).toHaveBeenCalledTimes(2);
  });

  it('keeps a model and speed only the harness knows when it cannot be read, named or default', async () => {
    listModels.mockRejectedValue(new Error('codex debug models timed out'));
    const asked = { model: 'gpt-newer-than-ri', effort: 'high', serviceTier: 'priority' } as const;
    for (const repairInvalidModel of [false, true]) {
      expect(await resolveHarnessSelection('codex', asked, { repairInvalidModel })).toMatchObject(asked);
    }
  });
});

describe('a live catalog is trusted as it is', () => {
  it('finds a newly released explicit model on the fresh check', async () => {
    listModels.mockResolvedValueOnce([model(SONNET)]).mockResolvedValue([model(SONNET), model(OPUS)]);
    expect((await resolveHarnessSelection('opencode', { model: OPUS })).model).toBe(OPUS);
    expect(listModels).toHaveBeenCalledTimes(2);
  });
  it('refreshes before refusing an explicitly selected model without substituting another', async () => {
    listModels.mockResolvedValue([model(SONNET)]);
    await expect(resolveHarnessSelection('opencode', { model: OPUS })).rejects.toThrow(HarnessSelectionError);
    await expect(resolveHarnessSelection('opencode', { model: OPUS })).rejects.toThrow(`Model ${OPUS} is unavailable for opencode`);
    expect(listModels).toHaveBeenCalledTimes(3);
  });

  it('replaces a retired default at once, so a stale default never costs a read per start', async () => {
    listModels.mockResolvedValue([model(SONNET)]);
    for (let start = 0; start < 3; start += 1) {
      const selection = await resolveHarnessSelection('opencode', { model: OPUS }, { repairInvalidModel: true });
      expect(selection.model).toBe(SONNET);
    }
    expect(listModels).toHaveBeenCalledTimes(1);
  });

  it('asks nothing more when it offers the model', async () => {
    listModels.mockResolvedValue([model(OPUS)]);
    await resolveHarnessSelection('opencode', { model: OPUS });
    await resolveHarnessSelection('opencode', { model: OPUS });
    await resolveHarnessSelection('opencode', {});
    expect(listModels).toHaveBeenCalledTimes(1);
  });
});

describe('how long a catalog is kept', () => {
  it('keeps a stand-in for an empty discovery 30 seconds, not 15 minutes', async () => {
    listModels.mockResolvedValueOnce([]).mockResolvedValue([model(OPUS)]);
    expect(await getHarnessModels('opencode')).toEqual({ models: [], source: 'config' });
    vi.setSystemTime(T0 + 29_000);
    expect((await getHarnessModels('opencode')).models).toEqual([]);
    vi.setSystemTime(T0 + 31_000);
    expect((await getHarnessModels('opencode')).models.map((entry) => entry.id)).toEqual([OPUS]);
    expect(listModels).toHaveBeenCalledTimes(2);
  });

  it('keeps a live answer for five minutes', async () => {
    listModels.mockResolvedValue([model(OPUS)]);
    await getHarnessModels('opencode');
    vi.setSystemTime(T0 + 4 * 60_000);
    await getHarnessModels('opencode');
    expect(listModels).toHaveBeenCalledTimes(1);
    vi.setSystemTime(T0 + 6 * 60_000);
    await getHarnessModels('opencode');
    expect(listModels).toHaveBeenCalledTimes(2);
  });
});

describe('sharing model discovery', () => {
  it('shares an unfinished discovery between enabled-list and catalog reads', async () => {
    let finish!: (models: ProviderModel[]) => void;
    listModels.mockReturnValue(new Promise(resolve => { finish = resolve; }));
    const calls = [getHarnessModels('opencode'), getHarnessModels('opencode')];
    await vi.waitFor(() => expect(listModels).toHaveBeenCalledTimes(1));
    finish([model(OPUS)]);
    const values = await Promise.all(calls);
    expect(values[0]).toBe(values[1]);
    expect(listModels).toHaveBeenCalledTimes(1);
  });

  it('starts the freshness window when discovery finishes', async () => {
    let finish!: (models: ProviderModel[]) => void;
    listModels.mockReturnValue(new Promise(resolve => { finish = resolve; }));
    const first = getHarnessModels('opencode');
    await vi.waitFor(() => expect(listModels).toHaveBeenCalledTimes(1));
    vi.setSystemTime(T0 + 20 * 60_000);
    const joined = getHarnessModels('opencode');
    finish([model(OPUS)]);
    await Promise.all([first, joined]);
    vi.setSystemTime(T0 + 24 * 60_000);
    await getHarnessModels('opencode');
    expect(listModels).toHaveBeenCalledTimes(1);
  });

  it('lets an explicit refresh update subsequent ordinary reads', async () => {
    listModels.mockResolvedValueOnce([model(OPUS)]).mockResolvedValue([model(SONNET)]);
    await getHarnessModels('opencode');
    await getHarnessModels('opencode', { refresh: true });
    expect((await getHarnessModels('opencode')).models.map(entry => entry.id)).toEqual([SONNET]);
    expect(listModels).toHaveBeenCalledTimes(2);
    expect(listModels.mock.calls[1]![0].cacheTtlMs).toBe(0);
  });

  it('keeps a refresh when an earlier discovery finishes afterwards', async () => {
    let finish!: (models: ProviderModel[]) => void;
    listModels.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }))
      .mockResolvedValue([model(SONNET)]);
    const old = getHarnessModels('opencode');
    await vi.waitFor(() => expect(listModels).toHaveBeenCalledTimes(1));
    await getHarnessModels('opencode', { refresh: true });
    finish([model(OPUS)]);
    await old;
    expect((await getHarnessModels('opencode')).models.map(entry => entry.id)).toEqual([SONNET]);
    expect(listModels).toHaveBeenCalledTimes(2);
  });

  it('shares the catalog and its invalidation across server module copies', async () => {
    listModels.mockResolvedValue([model(OPUS)]);
    await getHarnessModels('opencode');
    vi.resetModules();
    const other = await import('./model-discovery');
    await other.getHarnessModels('opencode');
    expect(listModels).toHaveBeenCalledTimes(1);
    other.clearHarnessModelCache('opencode');
    await getHarnessModels('opencode');
    expect(listModels).toHaveBeenCalledTimes(2);
  });

  it('keeps project-specific catalogs apart', async () => {
    listModels.mockResolvedValue([model(OPUS)]);
    await getHarnessModels('opencode', { cwd: '/a' });
    await getHarnessModels('opencode', { cwd: '/b' });
    await getHarnessModels('opencode', { cwd: '/a' });
    expect(listModels).toHaveBeenCalledTimes(2);
  });
});
