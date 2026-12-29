import { getRequestKey } from '@/lib/auth/request-key';
import { isTeamAuthority } from '@/lib/home/authority';
import { isInstallationOwner } from './owner-auth';

/**
 * This computer's own key, or any device the owner of the personal Home here paired
 * with it. For what's theirs to set up from wherever they are, like speech on this
 * computer. What software the computer runs takes more (update-rights.ts).
 */
export function isOwnDevice(request: Pick<Request, 'headers'>): boolean {
  if (isInstallationOwner(request)) return true;
  return !isTeamAuthority() && getRequestKey(request.headers as Headers)?.scope === 'viewer';
}
