import { afterEach, expect, it } from 'vitest';
import { createTestHome, type TestHome } from '@/test/fixtures/home';
import { createTeamExecutionFixture } from '@/test/fixtures/team-execution';
import * as q from './queries';
import { resetDb } from '@/lib/db';

let home: TestHome | undefined;
let team: Awaited<ReturnType<typeof createTeamExecutionFixture>> | undefined;
afterEach(async () => { if (team) { await team.cleanup(); team = undefined; } else await home?.cleanup(); home = undefined; });

it('stores favorites across database reopen without changing defaults or model visibility', async () => {
  home = await createTestHome();
  const defaults = q.getUserState();
  const harness = q.ensureHarnessSettings('codex');
  q.setModelFavorite({ harness: 'codex', modelId: 'same-model', favorite: true });
  resetDb();
  expect(q.getModelFavorites()).toEqual([{ harness: 'codex', modelId: 'same-model' }]);
  expect(q.getHarnessSettings('codex')).toEqual(harness);
  expect(q.getUserState()?.defaultModel).toBe(defaults?.defaultModel);
  expect(q.getUserState()?.defaultEffort).toBe(defaults?.defaultEffort);
});

it('keeps harness identity, preserves other picks and makes add/remove safe to retry', async () => {
  home = await createTestHome();
  q.setModelFavorite({ harness: 'codex', modelId: 'same-model', favorite: true });
  q.setModelFavorite({ harness: 'codex', modelId: 'same-model', favorite: true });
  q.setModelFavorite({ harness: 'opencode', modelId: 'same-model', favorite: true });
  expect(q.getModelFavorites()).toHaveLength(2);
  q.setModelFavorite({ harness: 'codex', modelId: 'same-model', favorite: false });
  q.setModelFavorite({ harness: 'codex', modelId: 'same-model', favorite: false });
  expect(q.getModelFavorites()).toEqual([{ harness: 'opencode', modelId: 'same-model' }]);
});

it('keeps each team member favorites separate from the owner and shared settings', async () => {
  team = await createTeamExecutionFixture();
  const owner = team.owner.member.id;
  const member = team.member.member.id;
  q.setModelFavorite({ harness: 'codex', modelId: 'owner-pick', favorite: true }, owner);
  q.setModelFavorite({ harness: 'claude', modelId: 'member-pick', favorite: true }, member);
  expect(q.getModelFavorites(owner)).toEqual([{ harness: 'codex', modelId: 'owner-pick' }]);
  expect(q.getModelFavorites(member)).toEqual([{ harness: 'claude', modelId: 'member-pick' }]);
  expect(q.getModelFavorites()).toEqual([]);
  expect(q.getMemberPreferences(member)?.voiceAutoSend).toBeNull();
});
