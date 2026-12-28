import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { NextRequest } from 'next/server';

const getChatSessionWithExecution = vi.fn();
const updateChatSession = vi.fn();
const updateUserState = vi.fn();
const recordHarnessModelUse = vi.fn();
const setExecutionPR = vi.fn();
const setExecutionLabel = vi.fn();
const isRunning = vi.fn();
const resolveCwd = vi.fn();
const recycleForModeChange = vi.fn<(id: string) => Promise<void>>().mockResolvedValue(undefined);
const getHarnessModelCatalog = vi.fn();
const getHarnessRuntime = vi.fn();
const syncSessionTitle = vi.fn<(id: string) => Promise<void>>().mockResolvedValue(undefined);

vi.mock('@/lib/db/queries', () => ({
  getHome: () => ({ kind: 'personal' }),
  isTeamError: () => false,
  isTeamChatError: () => false,
  getChatSessionWithExecution: (id: string) => getChatSessionWithExecution(id),
  updateChatSession: (id: string, input: unknown) => updateChatSession(id, input),
  updateUserState: (input: unknown) => updateUserState(input),
  recordHarnessModelUse: (harness: string, model: string) => recordHarnessModelUse(harness, model),
  setExecutionPR: (id: string, value: number | null) => setExecutionPR(id, value),
  setExecutionLabel: (id: string, value: string | null) => setExecutionLabel(id, value),
}));

vi.mock('@/lib/executor/adapter', () => ({
  isRunning: (id: string) => isRunning(id),
  resolveCwd: (session: unknown) => resolveCwd(session),
  recycleForModeChange: (id: string) => recycleForModeChange(id),
}));

vi.mock('@/lib/harness/model-discovery', () => ({
  getHarnessModelCatalog: (providerId: string, options: unknown) =>
    getHarnessModelCatalog(providerId, options),
}));

vi.mock('@/lib/harness/runtime', () => ({
  getHarnessRuntime: (providerId: string, options: unknown) =>
    getHarnessRuntime(providerId, options),
}));

// These selection tests exercise the human UI. Signed-agent authorization
// has its own real-credential regression in coordination/session-permissions.
vi.mock('@/lib/auth/actor', () => ({ actorFromRequest: () => ({ source: 'human', sessionId: null, apiKeyId: null }) }));

// A rename syncs the title in the background. The real sync loads the runner, which would finish
// loading after this file's tests had ended.
vi.mock('@/lib/sessions/derive-label', () => ({ syncSessionTitle: (id: string) => syncSessionTitle(id) }));

vi.mock('@/lib/config/paths', () => ({
  getAppRoot: () => '/tmp/ri-test',
}));

import { PATCH } from './route';

const SESSION_ID = 'session-1';
const existing = {
  id: SESSION_ID,
  harness: 'claude',
  executionId: null,
  execution: null,
  label: 'Chat',
  permissionMode: 'auto_all',
  prePlanMode: null,
  model: 'opus',
  modelVariant: null,
  effort: 'medium',
  serviceTier: null,
  prNumber: null,
};

function request(body: Record<string, unknown>): NextRequest {
  return new Request(`http://localhost/api/sessions/${SESSION_ID}`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  }) as unknown as NextRequest;
}

function params() {
  return { params: Promise.resolve({ id: SESSION_ID }) };
}

beforeEach(() => {
  getChatSessionWithExecution.mockReset().mockReturnValue(existing);
  updateChatSession.mockReset().mockImplementation((_id, input) => ({ ...existing, ...input }));
  updateUserState.mockReset();
  recordHarnessModelUse.mockReset();
  setExecutionPR.mockReset();
  setExecutionLabel.mockReset();
  isRunning.mockReset().mockReturnValue(false);
  resolveCwd.mockReset().mockReturnValue('/tmp/workspace');
  recycleForModeChange.mockClear();
  getHarnessModelCatalog.mockReset().mockResolvedValue([
    { id: 'opus', label: 'Opus' },
    { id: 'sonnet', label: 'Sonnet' },
  ]);
  getHarnessRuntime.mockReset().mockResolvedValue({
    capabilities: {
      planMode: { supported: true, status: 'supported' },
      permissionRequests: { supported: true, status: 'supported' },
      sessionModelChange: { supported: true, status: 'supported' },
      sessionVariantChange: { supported: false, status: 'missing' },
      sessionEffortChange: { supported: true, status: 'supported' },
    },
  });
});

describe('PATCH /api/sessions/[id] selection changes', () => {
  it('rejects a speed change during an active turn before saving or recycling', async () => {
    isRunning.mockReturnValue(true);
    getHarnessModelCatalog.mockResolvedValue([{ id: 'opus', label: 'Opus', serviceTiers: [
      { id: 'default', name: 'Standard' }, { id: 'fast', name: 'Fast', availability: 'unknown' },
    ] }]);
    const response = await PATCH(request({ serviceTier: 'fast' }), params());
    expect(response.status).toBe(409);
    expect(updateChatSession).not.toHaveBeenCalled();
    expect(recycleForModeChange).not.toHaveBeenCalled();
  });

  it.each([
    ['effort', { effort: 'xhigh' }],
    ['model', { model: 'sonnet' }],
    ['mode', { permissionMode: 'plan' }],
  ])('rejects a %s change while a turn is active', async (_label, body) => {
    isRunning.mockReturnValue(true);

    const response = await PATCH(request(body), params());

    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toEqual({
      error: 'selection_change_while_running',
      reason: 'Wait for the active turn to finish before changing its model, variant, effort, speed, or mode.',
    });
    expect(updateChatSession).not.toHaveBeenCalled();
    expect(updateUserState).not.toHaveBeenCalled();
    expect(recordHarnessModelUse).not.toHaveBeenCalled();
    expect(recycleForModeChange).not.toHaveBeenCalled();
  });

  it('persists and recycles an effort change after the active turn finishes, for this chat only', async () => {
    const response = await PATCH(request({ effort: 'xhigh' }), params());

    expect(response.status).toBe(200);
    // Their own choice, so a goal that ends has no level to put back.
    expect(updateChatSession).toHaveBeenCalledWith(SESSION_ID, { effort: 'xhigh', effortBeforeGoal: null });
    // The home's default is a choice of its own ("Make default"), never a
    // side effect of changing one chat (docs/default-selection.md).
    expect(updateUserState).not.toHaveBeenCalled();
    expect(recycleForModeChange).toHaveBeenCalledWith(SESSION_ID);
    expect(recordHarnessModelUse).not.toHaveBeenCalled();
  });

  it('requires a new chat when the runtime cannot change effort in place', async () => {
    getHarnessRuntime.mockResolvedValue({
      capabilities: {
        sessionModelChange: { supported: true, status: 'supported' },
        sessionVariantChange: { supported: false, status: 'missing' },
        sessionEffortChange: {
          supported: false,
          status: 'missing',
          reason: 'Effort changes require a new chat',
        },
      },
    });

    const response = await PATCH(request({ effort: 'xhigh' }), params());

    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toEqual({
      error: 'selection_requires_new_chat',
      reason: 'Effort changes require a new chat',
    });
    expect(updateChatSession).not.toHaveBeenCalled();
    expect(recycleForModeChange).not.toHaveBeenCalled();
  });

  it('still allows metadata-only updates while a turn is active', async () => {
    isRunning.mockReturnValue(true);

    const response = await PATCH(request({ label: 'Renamed' }), params());

    expect(response.status).toBe(200);
    expect(updateChatSession).toHaveBeenCalledWith(SESSION_ID, { label: 'Renamed' });
    expect(recycleForModeChange).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(syncSessionTitle).toHaveBeenCalledWith(SESSION_ID));
  });

  // A harness without a reasoning-effort axis (OpenCode) resolves effort to
  // null on the server. A model change must not be rejected just because the
  // request still carried the client's fallback 'medium' — effort is simply
  // irrelevant there, so it's ignored rather than reported as unsupported.
  it('switches an OpenCode model even when the body still carries an effort', async () => {
    getChatSessionWithExecution.mockReturnValue({
      ...existing,
      harness: 'opencode',
      model: 'opencode/grok-code',
      effort: null,
    });
    getHarnessModelCatalog.mockResolvedValue([
      { id: 'opencode/grok-code', label: 'Grok Code' },
      { id: 'opencode/grok-4.5', label: 'Grok 4.5' },
    ]);
    getHarnessRuntime.mockResolvedValue({
      capabilities: {
        planMode: { supported: true, status: 'supported' },
        permissionRequests: { supported: true, status: 'supported' },
        sessionModelChange: { supported: true, status: 'supported' },
        sessionVariantChange: { supported: true, status: 'supported' },
        sessionEffortChange: { supported: false, status: 'missing' },
      },
    });

    const response = await PATCH(
      request({ model: 'opencode/grok-4.5', effort: 'medium' }),
      params(),
    );

    expect(response.status).toBe(200);
    expect(updateChatSession).toHaveBeenCalledWith(SESSION_ID, { model: 'opencode/grok-4.5' });
    expect(recordHarnessModelUse).toHaveBeenCalledWith('opencode', 'opencode/grok-4.5');
    expect(updateUserState).not.toHaveBeenCalled();
  });
});


describe('Antigravity permission changes', () => {
  it.each(['ask', 'auto_edits'])('refuses %s without changing stored permissions', async (permissionMode) => {
    getChatSessionWithExecution.mockReturnValue({ ...existing, harness: 'antigravity' });
    const response = await PATCH(request({ permissionMode }), params());
    expect(response.status).toBe(409);
    expect(updateChatSession).not.toHaveBeenCalled();
    expect(recycleForModeChange).not.toHaveBeenCalled();
  });

  it('stores plan and preserves the previous explicit mode', async () => {
    getChatSessionWithExecution.mockReturnValue({ ...existing, harness: 'antigravity' });
    const response = await PATCH(request({ permissionMode: 'plan' }), params());
    expect(response.status).toBe(200);
    expect(updateChatSession).toHaveBeenCalledWith(SESSION_ID, { permissionMode: 'plan', prePlanMode: 'auto_all' });
  });
});
