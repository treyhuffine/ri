import { beforeEach, expect, it, vi } from 'vitest';
import { API_KEY_ID_HEADER, API_KEY_SCOPE_HEADER, MEMBER_ROLE_HEADER } from '@/lib/auth/request-key';
import { SESSION_CREDENTIAL_HEADER } from '@/lib/actions/session-credential';

const mocks = vi.hoisted(() => ({ owner: vi.fn(() => false), team: vi.fn(() => false) }));
vi.mock('./owner-auth', () => ({ isInstallationOwner: mocks.owner }));
vi.mock('@/lib/home/authority', () => ({ isTeamAuthority: mocks.team }));
vi.mock('@/lib/db/queries', () => ({ getMember: () => ({ id: 'member', status: 'active' }), TeamError: Error }));
vi.mock('@/lib/actions/session-credential', () => ({ SESSION_CREDENTIAL_HEADER: 'x-ri-session', verifySessionCredential: (value: string | null) => value }));
const { isOwnDevice } = await import('./own-device');

beforeEach(() => { mocks.owner.mockReturnValue(false); mocks.team.mockReturnValue(false); });
const request = (scope?: string, chat?: string) => ({ headers: new Headers({ ...(scope ? { [API_KEY_ID_HEADER]: 'key', [API_KEY_SCOPE_HEADER]: scope, [MEMBER_ROLE_HEADER]: 'owner' } : {}), ...(chat ? { [SESSION_CREDENTIAL_HEADER]: chat } : {}) }) });

it('is this computer’s own key, and the owner’s paired devices', () => {
  expect(isOwnDevice(request('viewer'))).toBe(true);
  mocks.owner.mockReturnValue(true);
  expect(isOwnDevice(request())).toBe(true);
});
it.each(['worker', 'session', 'ai_client', 'app_client', 'hub_app', 'team_ai', 'member', undefined])('is never a %s key', (scope) => {
  expect(isOwnDevice(request(scope))).toBe(false);
});
it('is never a chat, which carries this computer’s own key beside its name', () => {
  mocks.owner.mockReturnValue(true);
  expect(isOwnDevice(request('viewer', 'chat'))).toBe(false);
});
it('is nobody in a team, whatever key they have', () => {
  mocks.team.mockReturnValue(true);
  mocks.owner.mockReturnValue(true);
  for (const scope of ['member', 'viewer', 'host']) expect(isOwnDevice(request(scope))).toBe(false);
});
