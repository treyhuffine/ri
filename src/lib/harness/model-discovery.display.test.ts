import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProviderModel } from '@agentex/agent';
import { getAppRoot, getConfigDir } from '@/lib/config/paths';
import { globalSessionChannel, subscribe } from '@/lib/realtime/bus';

const fakes = vi.hoisted(() => ({ list: vi.fn(), runtime: vi.fn(), version: '1.0.0' }));
vi.mock('@agentex/agent', () => ({ getProvider: () => ({ listModels: fakes.list }) }));
vi.mock('./runtime', () => ({
  runtimeContextForHarness: async (_harness: string, options: { cwd?: string }) => ({ cwd: options.cwd }),
  getHarnessRuntime: fakes.runtime,
}));
vi.mock('@/lib/db/queries', () => ({ getHarnessSettings: () => undefined }));

const discovery = await import('./model-discovery');
const model = (id: string): ProviderModel => ({ id, name: id, serviceTiers: [{ id: 'default', name: 'Normal', availability: 'available' }] });
const ids = (result: { models: { id: string }[] }) => result.models.map(item => item.id);
const start = Date.parse('2026-12-21T20:00:00Z');
const resetProcessMemory = () => {
  const slots = globalThis as unknown as Record<symbol, unknown>;
  delete slots[Symbol.for('ri.process.harness.model-display')];
  delete slots[Symbol.for('ri.process.harness.models')];
};
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(start);
  discovery.clearHarnessModelCache(); resetProcessMemory();
  vi.stubEnv('CODEX_HOME', path.join(getAppRoot(), 'native-codex'));
  fakes.version = '1.0.0';
  fakes.runtime.mockReset().mockImplementation(async () => ({ binary: { status: 'supported', command: 'codex', version: fakes.version, protocolProfile: 'test' } }));
  fakes.list.mockReset().mockResolvedValue([model('old')]);
});
afterEach(() => { discovery.clearHarnessModelCache(); resetProcessMemory(); vi.useRealTimers(); vi.unstubAllEnvs(); });

describe('saved display catalogs', () => {
  it('returns the saved list without waiting for a background probe after a restart', async () => {
    await discovery.getHarnessModelsForDisplay('codex');
    resetProcessMemory(); vi.resetModules();
    const restarted = await import('./model-discovery');
    let finish!: (models: ProviderModel[]) => void;
    fakes.list.mockReturnValue(new Promise(resolve => { finish = resolve; }));
    const saved = await restarted.getHarnessModelsForDisplay('codex');
    expect(ids(saved)).toEqual(['old']); expect(saved.refreshing).toBe(true);
    await vi.waitFor(() => expect(fakes.list).toHaveBeenCalledTimes(2));
    finish([model('new')]);
    await vi.waitFor(async () => expect(ids(await restarted.getHarnessModelsForDisplay('codex'))).toEqual(['new']));
    expect((await restarted.getHarnessModelsForDisplay('codex')).models[0].serviceTiers?.[0].name).toBe('Normal');
  });

  it('shares one background discovery across menu projections and callers', async () => {
    await discovery.getHarnessModelsForDisplay('codex');
    vi.setSystemTime(start + 5 * 60_000);
    let finish!: (models: ProviderModel[]) => void;
    fakes.list.mockReturnValue(new Promise(resolve => { finish = resolve; }));
    const reads = await Promise.all(Array.from({ length: 5 }, () => discovery.getHarnessModelsForDisplay('codex')));
    expect(reads.every(read => ids(read)[0] === 'old' && read.refreshing)).toBe(true);
    await vi.waitFor(() => expect(fakes.list).toHaveBeenCalledTimes(2));
    finish([model('new')]);
    await vi.waitFor(async () => expect(ids(await discovery.getHarnessModelsForDisplay('codex'))).toEqual(['new']));
    expect(fakes.list.mock.calls[1][0].cacheTtlMs).toBe(0);
  });

  it('retains the last successful list and retries after a failed refresh', async () => {
    await discovery.getHarnessModelsForDisplay('codex');
    fakes.list.mockRejectedValue(new Error('offline'));
    await expect(discovery.getHarnessModelsForDisplay('codex', { refresh: true })).rejects.toThrow('last loaded list');
    expect(ids(await discovery.getHarnessModelsForDisplay('codex'))).toEqual(['old']);
    expect(fakes.list).toHaveBeenCalledTimes(2);
    vi.setSystemTime(start + 5 * 60_000);
    await discovery.getHarnessModelsForDisplay('codex');
    await vi.waitFor(() => expect(fakes.list).toHaveBeenCalledTimes(3));
  });

  it('forces actual discovery after the reported CLI version changes', async () => {
    await discovery.getHarnessModels('codex');
    fakes.version = '2.0.0'; fakes.list.mockResolvedValue([model('new')]);
    expect(ids(await discovery.getHarnessModels('codex'))).toEqual(['new']);
    expect(fakes.list.mock.calls[1][0].cacheTtlMs).toBe(0);
  });

  it('refreshes behind the saved list when the executable changes', async () => {
    const binary = path.join(getAppRoot(), 'codex-fixture');
    fs.writeFileSync(binary, 'old'); vi.stubEnv('CODEX_COMMAND', binary);
    await discovery.getHarnessModelsForDisplay('codex');
    fs.writeFileSync(binary, 'new version'); fakes.version = '2.0.0';
    fakes.list.mockResolvedValue([model('new')]);
    const shown = await discovery.getHarnessModelsForDisplay('codex');
    expect(ids(shown)).toEqual(['old']); expect(shown.refreshing).toBe(true);
    await vi.waitFor(async () => expect(ids(await discovery.getHarnessModelsForDisplay('codex'))).toEqual(['new']));
  });

  it('does not show another account\'s saved catalog after native credentials change', async () => {
    vi.stubEnv('OPENAI_API_KEY', 'private-key-for-catalog-test');
    const native = process.env.CODEX_HOME!; fs.mkdirSync(native, { recursive: true });
    fs.writeFileSync(path.join(native, 'auth.json'), 'first account');
    await discovery.getHarnessModelsForDisplay('codex');
    fs.writeFileSync(path.join(native, 'auth.json'), 'second account with another token');
    fakes.list.mockResolvedValue([model('other-account')]);
    expect(ids(await discovery.getHarnessModelsForDisplay('codex'))).toEqual(['other-account']);
    const dir = path.join(getConfigDir(), 'model-catalogs');
    const text = fs.readdirSync(dir).map(name => fs.readFileSync(path.join(dir, name), 'utf8')).join('');
    expect(text).not.toContain('second account');
    expect(text).not.toContain('another token');
    expect(text).not.toContain('private-key-for-catalog-test');
  });

  it('checks configuration changes before reusing the saved catalog', async () => {
    const native = process.env.CODEX_HOME!; fs.mkdirSync(native, { recursive: true });
    const config = path.join(native, 'config.toml'); fs.writeFileSync(config, 'model_provider="first"');
    await discovery.getHarnessModelsForDisplay('codex');
    fs.writeFileSync(config, 'model_provider="second"'); fakes.list.mockResolvedValue([model('configured')]);
    expect(ids(await discovery.getHarnessModelsForDisplay('codex'))).toEqual(['configured']);
  });

  it('discards malformed saved metadata and discovers a replacement', async () => {
    await discovery.getHarnessModelsForDisplay('codex');
    const dir = path.join(getConfigDir(), 'model-catalogs');
    const file = path.join(dir, fs.readdirSync(dir)[0]);
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    saved.value.models[0].serviceTiers = 'broken'; fs.writeFileSync(file, JSON.stringify(saved));
    resetProcessMemory(); vi.resetModules();
    const restarted = await import('./model-discovery'); fakes.list.mockResolvedValue([model('new')]);
    expect(ids(await restarted.getHarnessModelsForDisplay('codex'))).toEqual(['new']);
  });

  it('never treats a saved display catalog as a current launch-validation catalog', async () => {
    await discovery.getHarnessModelsForDisplay('codex');
    resetProcessMemory(); vi.resetModules();
    const restarted = await import('./model-discovery');
    fakes.list.mockResolvedValue([model('new')]);
    await expect(restarted.resolveHarnessSelection('codex', { model: 'old' })).rejects.toThrow('unavailable');
  });

  it('discards persisted data on explicit account/setup invalidation', async () => {
    await discovery.getHarnessModelsForDisplay('codex');
    const changed = vi.fn(); const stop = subscribe(globalSessionChannel, changed);
    try {
      discovery.clearHarnessModelCache('codex');
      expect(changed).toHaveBeenCalledWith({ kind: 'harness_models_updated', harness: 'codex' });
      fakes.list.mockResolvedValue([model('new')]);
      expect(ids(await discovery.getHarnessModelsForDisplay('codex'))).toEqual(['new']);
    } finally { stop(); }
  });
});
