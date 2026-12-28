import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { resetDb } from '@/lib/db';
import { getUserState, updateUserState } from '@/lib/db/queries';
import { GET } from './route';

// Codex's catalog comes from the installed CLI. Resolve against the bundled
// catalog so the default tuple does not depend on this machine's Codex.
vi.mock('@/lib/harness/model-discovery', async () => {
  const { explicitHarnessSelection } = await import('@/lib/harness/options');
  return {
    resolveHarnessSelection: async (
      providerId: Parameters<typeof explicitHarnessSelection>[0],
      preferred: Parameters<typeof explicitHarnessSelection>[1] = {},
    ) => explicitHarnessSelection(providerId, preferred),
  };
});

/**
 * New coordinator chats seed their model + effort from the user's saved
 * defaults (`user_state.defaultModel` / `defaultEffort`), which the
 * composer writes on every pick. This is what makes a selection "stick" across
 * new chats instead of snapping back to Default/Effort. Runs against a real
 * throwaway DB so the schema column, the seeding read, and persistence are all
 * exercised together. The first `resetDb()` pays the full migration cost — kept
 * in the hook (with generous timeouts) so cold-start under parallel workers
 * doesn't flake the first test body.
 */

const TEST_DB = path.join(os.tmpdir(), `ri-orch-seed-test-${process.pid}.db`);
vi.setConfig({ testTimeout: 20000, hookTimeout: 20000 });

function wipe() {
  for (const suffix of ['', '-wal', '-shm']) {
    const p = TEST_DB + suffix;
    if (fs.existsSync(p)) fs.unlinkSync(p);
  }
}

beforeEach(() => {
  wipe();
  process.env.RI_DB_PATH = TEST_DB;
  resetDb();
});

afterAll(wipe);

describe('GET /api/coordinator-chat — seeds model + effort from defaults', () => {
  it('a fresh chat inherits defaultModel + defaultEffort', async () => {
    updateUserState({
      defaultHarness: 'claude',
      defaultModel: 'opus',
      defaultEffort: 'high',
    });

    const { session } = await (await GET(new Request('http://localhost/api'))).json();
    expect(session.harness).toBe('claude');
    expect(session.model).toBe('opus');
    expect(session.effort).toBe('high');
  });

  it('null defaults resolve to the Codex tuple, without choosing one for the home', async () => {
    const { session } = await (await GET(new Request('http://localhost/api'))).json();
    expect(session.harness).toBe('codex');
    expect(session.model).toBe('gpt-6.1-sol');
    expect(session.effort).toBe('medium');
    // Starting a chat uses the default. It never sets it (docs/default-selection.md).
    expect(getUserState()).toMatchObject({
      defaultHarness: null,
      defaultModel: null,
      defaultEffort: null,
    });
  });

  it('does not send a saved Codex model to the Claude runner', async () => {
    updateUserState({
      defaultHarness: 'claude',
      defaultModel: 'gpt-5.5',
      defaultEffort: 'max',
      defaultUltracode: true,
    });

    const { session } = await (await GET(new Request('http://localhost/api'))).json();
    expect(session.model).toBe('opus');
    // Effort and Ultracode resolve against the provider, not the rejected
    // model, so repairing the model must not drag valid settings down with it.
    expect(session).toMatchObject({ effort: 'max', ultracode: true });
  });

  it('defaults only seed NEW chats — an existing active chat is returned untouched', async () => {
    // First GET creates the chat with the explicit defaults at that moment.
    const first = await (await GET(new Request('http://localhost/api'))).json();
    expect(first.session.effort).toBe('medium');

    // Changing the default later must not reach back into the live chat —
    // its per-session effort is the source of truth once created.
    updateUserState({ defaultEffort: 'max' });
    const second = await (await GET(new Request('http://localhost/api'))).json();
    expect(second.session.id).toBe(first.session.id);
    expect(second.session.effort).toBe('medium');
  });
});
