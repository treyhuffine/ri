import { beforeEach, expect, it, vi } from 'vitest';
import { API_KEY_ID_HEADER, API_KEY_SCOPE_HEADER, MEMBER_ROLE_HEADER } from '@/lib/auth/request-key';

const mocks = vi.hoisted(() => ({ owner: vi.fn(() => false), team: vi.fn(() => false) }));
vi.mock('./owner-auth', () => ({ isInstallationOwner: mocks.owner }));
vi.mock('@/lib/home/authority', () => ({ isTeamAuthority: mocks.team }));
const { isOwnDevice } = await import('./own-device');

beforeEach(() => { mocks.owner.mockReturnValue(false); mocks.team.mockReturnValue(false); });
const request = (scope?: string) => ({ headers: new Headers(scope ? { [API_KEY_ID_HEADER]: 'key', [API_KEY_SCOPE_HEADER]: scope, [MEMBER_ROLE_HEADER]: 'owner' } : {}) });

it('is this computer’s own key, and the owner’s paired devices', () => {
  expect(isOwnDevice(request('viewer'))).toBe(true);
  mocks.owner.mockReturnValue(true);
  expect(isOwnDevice(request())).toBe(true);
});
it.each(['worker', 'session', 'ai_client', 'app_client', 'hub_app', 'team_ai', 'member', undefined])('is never a %s key', (scope) => {
  expect(isOwnDevice(request(scope))).toBe(false);
});
it('is nobody else in a team', () => {
  mocks.team.mockReturnValue(true);
  for (const scope of ['member', 'viewer', 'host']) expect(isOwnDevice(request(scope))).toBe(false);
});
