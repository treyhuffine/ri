import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTestHome, type TestHome } from '@/test/fixtures/home';
import type { CreateChatSessionInput } from '@/db/types';

let home: TestHome;
let q: typeof import('./queries');
let sequence = 0;
const now = new Date('2026-10-23T12:00:00Z');

beforeEach(async () => {
  home = await createTestHome({ prefix: 'ri-recent-models-' });
  q = await import('./queries');
});
afterEach(async () => { await home?.cleanup(); });

function used(harness: 'codex' | 'claude', model: string, at: string, overrides: Partial<CreateChatSessionInput> = {}) {
  return q.createChatSession({ harness, model, type: 'coordinator', externalSessionId: `native-${++sequence}`, lastActivityAt: at, ...overrides });
}

/** One provider's recent models, newest first. */
const recent = (harness: 'codex' | 'claude') => q.listRecentModels(now).filter(item => item.harness === harness).map(item => item.model);

describe('recent models', () => {
  it('retains choices across model switches and deletion without changing settings', async () => {
    const before = q.ensureHarnessSettings('claude');
    const chat = used('claude', 'opus', '2026-10-23T11:57:00Z');
    q.recordHarnessModelUse('claude', 'opus', new Date('2026-10-23T11:57:00Z'));
    q.updateChatSession(chat.id, { model: 'fable' });
    q.recordHarnessModelUse('claude', 'fable', new Date('2026-10-23T11:58:00Z'));
    expect(q.deleteChatSessionIfEmpty(chat.id)).toBe(true);
    expect(recent('claude')).toEqual(['fable', 'opus']);
    expect(q.getHarnessSettings('claude')).toEqual(before);
    const { getRawDb } = await import('@/lib/db');
    expect(getRawDb().prepare('SELECT count(*) AS n FROM harness_model_usage').get()).toEqual({ n: 2 });
  });

  it('upserts one choice per provider and model and never moves its recency backward', () => {
    q.recordHarnessModelUse('claude', 'opus', new Date('2026-10-23T11:59:00Z'));
    q.recordHarnessModelUse('claude', 'fable', new Date('2026-10-23T11:58:00Z'));
    q.recordHarnessModelUse('claude', 'opus', new Date('2026-10-01T12:00:00Z'));
    q.recordHarnessModelUse('codex', 'opus', new Date('2026-10-23T11:59:30Z'));
    q.recordHarnessModelUse('claude', 'sonnet', new Date('2026-09-01T12:00:00Z'));
    expect(recent('claude')).toEqual(['opus', 'fable']);
    expect(recent('codex')).toEqual(['opus']);
  });

  it('deduplicates and orders recent choices independently for each provider', () => {
    used('codex', 'gpt-6.1-sol', '2026-10-22T09:00:00Z');
    used('codex', 'gpt-6.1-sol', '2026-10-23T11:58:00Z');
    used('codex', 'gpt-6-astra', '2026-10-23T11:59:00Z');
    used('codex', 'gpt-6-sol', '2026-10-01T09:00:00Z');
    used('codex', 'gpt-6-luna', '2026-09-01T09:00:00Z');
    used('claude', 'opus', '2026-10-23T11:59:30Z');
    used('claude', 'fable', '2026-10-23T11:30:00Z');
    expect(recent('codex')).toEqual(['gpt-6-astra', 'gpt-6.1-sol', 'gpt-6-sol']);
    expect(recent('claude')).toEqual(['opus', 'fable']);
  });

  it('ignores blank drafts, scheduled chats and reviewer sessions while retaining archived work', () => {
    used('claude', 'sonnet', '2026-10-23T11:59:59Z', { externalSessionId: null });
    const run = q.createRun({ harness: 'claude', triggerKind: 'manual', status: 'completed' });
    used('claude', 'haiku', '2026-10-23T11:59:59Z', { createdByRunId: run.id });
    used('claude', 'sonnet', '2026-10-23T11:59:59Z', { surfaceKind: 'result_review' });
    used('claude', 'opus', '2026-10-23T11:58:00Z', { status: 'archived' });
    used('claude', 'fable', '2026-10-23T11:57:00Z');
    expect(recent('claude')).toEqual(['opus', 'fable']);
  });

  it('counts native history imports without reading or requiring transcript events', () => {
    const imported = used('claude', 'fable', '2026-10-23T11:59:00Z', { externalSessionId: null });
    q.createExternalSessionImport({ chatSessionId: imported.id, providerType: 'claude', externalSessionId: 'imported-native', sourceKind: 'file', status: 'current' });
    expect(recent('claude')).toEqual(['fable']);
  });

  it('compares ISO and legacy SQLite timestamps chronologically', () => {
    used('claude', 'fable', '2026-10-23 11:59:30');
    used('claude', 'opus', '2026-10-23T11:59:00Z');
    used('claude', 'sonnet', '2026-09-23 11:59:59');
    expect(recent('claude')).toEqual(['fable', 'opus']);
  });

  it('orders every provider together, by when each model last did work', () => {
    used('codex', 'gpt-6-astra', '2026-10-23T11:58:00Z');
    used('claude', 'opus', '2026-10-23T11:59:00Z');
    q.recordHarnessModelUse('codex', 'gpt-6-astra', new Date('2026-10-23T11:57:00Z'));
    used('claude', 'fable', '2026-10-01T09:00:00Z');
    expect(q.listRecentModels(now)).toEqual([
      { harness: 'claude', model: 'opus', usedAt: Date.parse('2026-10-23T11:59:00Z') },
      { harness: 'codex', model: 'gpt-6-astra', usedAt: Date.parse('2026-10-23T11:58:00Z') },
      { harness: 'claude', model: 'fable', usedAt: Date.parse('2026-10-01T09:00:00Z') },
    ]);
  });

  it('keeps every model used in the window, however many there are', () => {
    for (let i = 0; i < 40; i++) used('codex', `gpt-custom-${i}`, new Date(now.getTime() - i * 60_000).toISOString());
    expect(recent('codex')).toHaveLength(40);
  });

  it('answers the picker without changing settings', async () => {
    const { GET } = await import('@/lib/server/operations/harness/models/recent');
    const { operationContext } = await import('@/lib/server/operation');
    const at = Date.now() - 60_000;
    used('claude', 'opus', new Date(at).toISOString());
    const before = q.ensureHarnessSettings('claude');
    const response = await GET({}, operationContext(new Request('http://localhost/api/trpc'), {}, '/harness/models/recent'));
    expect(response).toMatchObject({ ok: true, data: { models: [{ harness: 'claude', model: 'opus', usedAt: at }] } });
    expect(q.getHarnessSettings('claude')).toEqual(before);
  });
});
