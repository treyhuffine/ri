/**
 * Who can change a computer's updates (docs/always-on-spec.md 7.1). Those
 * settings decide what software the computer runs, so its own pairing key can do
 * everything, and exactly one step wider: the owner of the personal Home here,
 * from any of their paired devices, can turn automatic updates on or off and press
 * Update now. Both only ever move to a release the installation already trusts.
 */
import { getRequestKey } from '@/lib/auth/request-key';
import { isTeamAuthority } from '@/lib/home/authority';
import { hasTeamCapability } from '@/lib/team/capabilities';
import { isDefaultHomeTeam } from './home-lookup';
import { isInstallationOwner } from './owner-auth';
import type { ServiceStatus } from './client';
import type { UpdateAction } from './update-settings';

export interface UpdateRights {
  /** Everything: the channel, the origin, rollback and uninstalling. */
  manage: boolean;
  /** The automatic updates switch, Update now and Update when idle. */
  use: boolean;
}

export function updateRights(request: Pick<Request, 'headers'>): UpdateRights {
  if (isInstallationOwner(request)) return { manage: true, use: true };
  const key = getRequestKey(request.headers as Headers);
  if (!key) return { manage: false, use: false };
  // A team's Settings changes nothing when the computer also runs a personal Home,
  // since the switch belongs to the computer. On a team server, its owner has it.
  // The proxy sets a member's role from their live membership, so the key's role is current.
  if (isTeamAuthority()) return { manage: false, use: key.scope === 'member' && !!key.memberRole && hasTeamCapability({ role: key.memberRole, status: 'active' }, 'useUpdates') && isDefaultHomeTeam() };
  return { manage: false, use: key.scope === 'viewer' };
}

/**
 * What service status a caller sees. The computer's own recovery window can show redacted
 * Next.js startup diagnostics, so anyone else gets the state without local error
 * excerpts, including errors the updater kept after a release failed to boot. A
 * team's members get the update state and nothing about the computer hosting it.
 */
export function visibleServiceStatus(status: ServiceStatus | null, rights: UpdateRights) {
  if (!status || rights.manage) return status;
  const update = status.update && visibleUpdate(status.update, rights);
  if (isTeamAuthority()) return { phase: status.phase, version: status.version, ...(update ? { update } : {}) } as ServiceStatus;
  return { ...status, ...(status.error ? { error: GENERIC_ERROR } : {}), ...(update ? { update } : {}) };
}
const GENERIC_ERROR = 'Something went wrong. Open Ri on the computer it runs on to see what.';

/** The update alone, as `visibleServiceStatus` shows it: what an answer to one returns. */
export function visibleUpdate<T extends NonNullable<ServiceStatus['update']>>(update: T, rights: UpdateRights): T {
  if (rights.manage) return update;
  const visible = { ...update, ...(update.error ? { error: GENERIC_ERROR } : {}) };
  if (!isTeamAuthority()) return visible;
  for (const local of ['checkpoint', 'rollback', 'local'] as const) delete visible[local];
  return { ...visible, origin: { source: update.origin?.source } };
}

const PERSON_ACTIONS: readonly UpdateAction['action'][] = ['apply', 'apply-now', 'when-idle', 'later'];
/** The maintenance window is a setting of the computer's, so changing it takes its own key. */
export function mayRunUpdateAction(rights: UpdateRights, { action, window }: Pick<UpdateAction, 'action' | 'window'>) {
  return rights.manage || (rights.use && PERSON_ACTIONS.includes(action) && window === undefined);
}
