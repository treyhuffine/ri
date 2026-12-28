vi.mock('@/lib/home/settings-authority', () => ({ homeSettingsAdmission: () => null }));
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  getHarnessModelCatalog: vi.fn(),
  ensureHarnessSettings: vi.fn(),
  setEnabledHarnessModels: vi.fn(),
  setHarnessDefaultSelection: vi.fn(),
}));

vi.mock('@/lib/harness/model-discovery', () => ({
  getHarnessModelCatalog: mocks.getHarnessModelCatalog,
}));

vi.mock('@/lib/db/queries', () => ({
  ensureHarnessSettings: mocks.ensureHarnessSettings,
  setEnabledHarnessModels: mocks.setEnabledHarnessModels,
  setHarnessDefaultSelection: mocks.setHarnessDefaultSelection,
}));

vi.mock('@/lib/config/paths', () => ({ getAppRoot: () => '/app' }));

import { PUT } from './route';

function settings(harness: 'claude' | 'codex' | 'cursor' | 'opencode', patch: Record<string, unknown> = {}) {
  return {
    harness,
    enabledModels: [],
    defaultModel: null,
    defaultVariant: null,
    defaultEffort: null,
    defaultServiceTier: null,
    defaultUltracode: null,
    isActive: false,
    catalogRefreshedAt: null,
    createdAt: '2026-07-13T00:00:00.000Z',
    updatedAt: '2026-07-13T00:00:00.000Z',
    ...patch,
  };
}

function request(body: Record<string, unknown>) {
  return new Request('http://localhost/api/harness/models/enabled', {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.ensureHarnessSettings.mockImplementation((harness: string) => settings(harness as 'cursor'));
  mocks.setEnabledHarnessModels.mockImplementation((harness: string, enabledModels: string[], defaultModel: string | null) => (
    settings(harness as 'cursor', { enabledModels, defaultModel })
  ));
  mocks.setHarnessDefaultSelection.mockImplementation((harness: string, selection: Record<string, unknown>) => (
    settings(harness as 'cursor', {
      enabledModels: [selection.model],
      defaultModel: selection.model,
      defaultVariant: selection.variant,
      defaultEffort: selection.effort,
      defaultServiceTier: selection.serviceTier,
      defaultUltracode: selection.ultracode,
    })
  ));
});

describe('PUT /api/harness/models/enabled', () => {
  it('accepts a Cursor-discovered Grok model without inventing a Grok harness', async () => {
    mocks.getHarnessModelCatalog.mockResolvedValue([{ id: 'grok-4.5', label: 'Grok 4.5' }]);
    const response = await PUT(request({
      harness: 'cursor',
      enabledModelIds: ['grok-4.5'],
      defaultModel: 'grok-4.5',
    }));

    expect(response.status).toBe(200);
    expect(mocks.setEnabledHarnessModels).toHaveBeenCalledWith('cursor', ['grok-4.5'], 'grok-4.5');
  });

  it('stores OpenCode variants separately from reasoning effort', async () => {
    mocks.getHarnessModelCatalog.mockResolvedValue([{
      id: 'xai/grok-4.5',
      label: 'Grok 4.5',
      variants: [{ id: 'fast', name: 'Fast' }],
    }]);
    const response = await PUT(request({
      harness: 'opencode',
      enabledModelIds: ['xai/grok-4.5'],
      defaultModel: 'xai/grok-4.5',
      defaultVariant: 'fast',
      defaultEffort: null,
    }));

    expect(response.status).toBe(200);
    expect(mocks.setHarnessDefaultSelection).toHaveBeenCalledWith('opencode', {
      model: 'xai/grok-4.5',
      variant: 'fast',
      effort: null,
      serviceTier: null,
      ultracode: false,
    });
  });

  it('only saves the harness: making it the global default model is another route', async () => {
    mocks.getHarnessModelCatalog.mockResolvedValue([{ id: 'grok-4.5', label: 'Grok 4.5' }]);
    const response = await PUT(request({
      harness: 'cursor',
      enabledModelIds: ['grok-4.5'],
      defaultModel: 'grok-4.5',
      makeActive: true,
    }));

    // `makeActive` is gone (PUT /api/harness/default sets the global default model).
    expect(response.status).toBe(400);
    expect(mocks.setEnabledHarnessModels).not.toHaveBeenCalled();
  });

  it('keeps a retained default that disappeared from discovery', async () => {
    mocks.ensureHarnessSettings.mockReturnValue(settings('cursor', {
      enabledModels: ['old-model'],
      defaultModel: 'old-model',
      defaultEffort: 'high',
    }));
    mocks.getHarnessModelCatalog.mockResolvedValue([{ id: 'new-model', label: 'New model' }]);
    const response = await PUT(request({
      harness: 'cursor',
      enabledModelIds: ['old-model'],
      defaultModel: 'old-model',
    }));

    expect(response.status).toBe(200);
    expect(mocks.setHarnessDefaultSelection).toHaveBeenCalledWith('cursor', {
      model: 'old-model',
      variant: null,
      effort: 'high',
      serviceTier: null,
      ultracode: false,
    });
  });

  it('saves Claude’s Ultracode, keeps it when the request says nothing, and refuses it where it can’t run', async () => {
    mocks.getHarnessModelCatalog.mockResolvedValue([
      { id: 'opus', label: 'Opus', supportsUltracode: true, supportedEfforts: ['high', 'xhigh'] }, { id: 'haiku', label: 'Haiku', supportsUltracode: false, supportedEfforts: ['high'] },
    ]);
    const put = (body: Record<string, unknown>) => PUT(request({ harness: 'claude', enabledModelIds: ['opus', 'haiku'], defaultModel: 'opus', ...body }));
    const saved = () => mocks.setHarnessDefaultSelection.mock.calls.at(-1)?.[1];
    expect((await put({ defaultEffort: 'high', defaultUltracode: true })).status).toBe(200);
    expect(saved()).toMatchObject({ effort: 'high', ultracode: true });
    expect((await put({ defaultEffort: 'ultra' })).status).toBe(200);
    expect(saved()).toMatchObject({ effort: 'xhigh', ultracode: true });

    // Adding a model to the visible list sends the default back without this field.
    mocks.ensureHarnessSettings.mockReturnValue(settings('claude' as 'cursor', { enabledModels: ['opus', 'haiku'], defaultModel: 'opus', defaultEffort: 'high', defaultUltracode: true }));
    expect((await put({ defaultEffort: 'high' })).status).toBe(200);
    expect(saved()).toMatchObject({ effort: 'high', ultracode: true });

    mocks.setHarnessDefaultSelection.mockClear();
    expect((await put({ defaultModel: 'haiku', defaultEffort: 'high', defaultUltracode: true })).status).toBe(400);
    expect(mocks.setHarnessDefaultSelection).not.toHaveBeenCalled();
  });

  it('rejects unknown model IDs instead of silently falling back', async () => {
    mocks.getHarnessModelCatalog.mockResolvedValue([{ id: 'known', label: 'Known' }]);
    const response = await PUT(request({
      harness: 'opencode',
      enabledModelIds: ['made-up'],
      defaultModel: 'made-up',
    }));

    expect(response.status).toBe(400);
    expect(mocks.setEnabledHarnessModels).not.toHaveBeenCalled();
  });
});
