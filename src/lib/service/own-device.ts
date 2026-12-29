import { actorFromRequest } from '@/lib/auth/actor';
import { getRequestKey } from '@/lib/auth/request-key';
import { isTeamAuthority } from '@/lib/home/authority';
import { isInstallationOwner } from './owner-auth';

/**
 * The person whose Home this is, on this computer or a device they paired with it. For
 * what's theirs to set up from wherever they are, like speech on this computer. Never a
 * team, and never a chat that says it's one, whatever key it holds. What software the
 * computer runs takes more (update-rights.ts).
 */
export function isOwnDevice(request: Pick<Request, 'headers'>): boolean {
  const headers = request.headers as Headers;
  if (isTeamAuthority() || (!isInstallationOwner(request) && getRequestKey(headers)?.scope !== 'viewer')) return false;
  return actorFromRequest(headers).source === 'human';
}
