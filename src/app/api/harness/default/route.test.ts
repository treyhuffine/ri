vi.mock('@/lib/home/settings-authority', () => ({ homeSettingsAdmission: () => null }));
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  resolveHarnessSelection: vi.fn(),
  setHomeDefaultSelection: vi.fn(),
}));

vi.mock('@/lib/harness/model-discovery', () => ({
  resolveHarnessSelection: mocks.resolveHarnessSelection,
}));

vi.mock('@/lib/db/queries', () => ({
  setHomeDefaultSelection: mocks.setHomeDefaultSelection,
}));

vi.mock('@/lib/config/paths', () => ({ getAppRoot: () => '/app' }));

import { PUT } from './route';

function request(body: Record<string, unknown>) {
  return new Request('http://localhost/api/harness/default', {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.resolveHarnessSelection.mockImplementation(async (providerId: string, preferred: Record<string, unknown>) => ({
    providerId,
    model: preferred.model,
    variant: preferred.variant ?? null,
    effort: preferred.effort ?? 'medium',
    serviceTier: preferred.serviceTier ?? null,
    ultracode: preferred.ultracode ?? false,
  }));
});

describe('PUT /api/harness/default', () => {
  it('saves the harness, model, variant and effort picked, exactly', async () => {
    const response = await PUT(request({ harness: 'claude', model: 'opus', effort: 'xhigh' }));

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ harness: 'claude', model: 'opus', variant: null, effort: 'xhigh', serviceTier: null, ultracode: false });
    // Validated against the live catalog with nothing swapped in.
    expect(mocks.resolveHarnessSelection).toHaveBeenCalledWith(
      'claude',
      { model: 'opus', variant: null, effort: 'xhigh', serviceTier: null, ultracode: false },
      { cwd: '/app' },
    );
    expect(mocks.setHomeDefaultSelection).toHaveBeenCalledWith({
      harness: 'claude',
      model: 'opus',
      variant: null,
      effort: 'xhigh',
      serviceTier: null,
      ultracode: false,
    });
  });

  it('saves Ultracode beside the effort, and reads the old ultra effort as both', async () => {
    expect(await (await PUT(request({ harness: 'claude', model: 'opus', effort: 'low', ultracode: true }))).json()).toMatchObject({ effort: 'low', ultracode: true });
    expect(await (await PUT(request({ harness: 'claude', model: 'opus', effort: 'ultra' }))).json()).toMatchObject({ effort: 'xhigh', ultracode: true });
    expect(mocks.setHomeDefaultSelection.mock.calls.map(([saved]) => saved)).toMatchObject([{ effort: 'low', ultracode: true }, { effort: 'xhigh', ultracode: true }]);
  });

  it('refuses Ultracode on a model that can’t use it instead of leaving it off', async () => {
    mocks.resolveHarnessSelection.mockResolvedValue({ providerId: 'claude', model: 'haiku', variant: null, effort: 'high', serviceTier: null, ultracode: false });
    const response = await PUT(request({ harness: 'claude', model: 'haiku', effort: 'high', ultracode: true }));
    expect(response.status).toBe(400);
    expect(mocks.setHomeDefaultSelection).not.toHaveBeenCalled();
  });

  it('refuses a model the harness does not offer', async () => {
    mocks.resolveHarnessSelection.mockRejectedValue(new Error('Model gpt-6.1-sol is unavailable for claude'));
    const response = await PUT(request({ harness: 'claude', model: 'gpt-6.1-sol' }));

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: 'Model gpt-6.1-sol is unavailable for claude' });
    expect(mocks.setHomeDefaultSelection).not.toHaveBeenCalled();
  });

  it('refuses an effort the model does not offer instead of picking another', async () => {
    mocks.resolveHarnessSelection.mockResolvedValue({ providerId: 'codex', model: 'gpt-6-luna', variant: null, effort: 'high' });
    const response = await PUT(request({ harness: 'codex', model: 'gpt-6-luna', effort: 'ultra' }));

    expect(response.status).toBe(400);
    expect(mocks.setHomeDefaultSelection).not.toHaveBeenCalled();
  });

  it('rejects an unknown harness', async () => {
    const response = await PUT(request({ harness: 'grok', model: 'grok-4.5' }));

    expect(response.status).toBe(400);
    expect(mocks.resolveHarnessSelection).not.toHaveBeenCalled();
  });
});
