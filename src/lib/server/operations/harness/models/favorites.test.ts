import { afterEach, expect, it } from 'vitest';
import { createTeamExecutionFixture } from '@/test/fixtures/team-execution';
import { API_KEY_ID_HEADER, API_KEY_SCOPE_HEADER, MEMBER_ID_HEADER, MEMBER_ROLE_HEADER } from '@/lib/auth/request-key';
import { lookupApiToken } from '@/lib/auth/api-token';
import { operationContext } from '@/lib/server/operation';
import { GET, PUT } from './favorites';
import { GET as userState } from '@/lib/server/operations/user-state';
import * as q from '@/lib/db/queries';

let team: Awaited<ReturnType<typeof createTeamExecutionFixture>> | undefined;
afterEach(async () => { await team?.cleanup(); team = undefined; });

function context(token: string, memberId: string, role: 'owner' | 'member', session = false) {
  const key = lookupApiToken(token)!.key;
  const headers = new Headers({ [API_KEY_ID_HEADER]: key.id, [API_KEY_SCOPE_HEADER]: session ? 'session' : 'member', [MEMBER_ID_HEADER]: memberId, [MEMBER_ROLE_HEADER]: role });
  return operationContext(new Request('http://test.local/api/trpc', { headers }), {}, '/harness/models/favorites');
}

it('lets an ordinary member save private favorites without changing shared model settings', async () => {
  team = await createTeamExecutionFixture();
  const member = context(team.member.token.plaintext, team.member.member.id, 'member');
  const owner = context(team.owner.token.plaintext, team.owner.member.id, 'owner');
  const settings = q.getHarnessSettings('codex');
  expect((await PUT({ body: { harness: 'codex', modelId: 'favorite', favorite: true } }, member)).ok).toBe(true);
  expect(await GET({}, member)).toMatchObject({ ok: true, data: { favorites: [{ harness: 'codex', modelId: 'favorite' }] } });
  expect(await GET({}, owner)).toMatchObject({ ok: true, data: { favorites: [] } });
  expect(await userState({}, member)).toMatchObject({ ok: true, data: { modelFavorites: [{ harness: 'codex', modelId: 'favorite' }] } });
  expect(q.getHarnessSettings('codex')).toEqual(settings);
});

it('refuses a session caller changing the person favorites', async () => {
  team = await createTeamExecutionFixture();
  const request = context(team.member.token.plaintext, team.member.member.id, 'member', true);
  expect((await PUT({ body: { harness: 'codex', modelId: 'favorite', favorite: true } }, request)).ok).toBe(false);
  expect(q.getModelFavorites(team.member.member.id)).toEqual([]);
});
