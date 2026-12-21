import { harnessHasDependentWork } from '@/lib/db/queries';
import { listRunningSessions } from '@/lib/executor/status-snapshot';
import { hasConnectedBefore, type AuthProbeOptions, type HarnessAuthProbe } from './auth-probe';
import type { HarnessId } from './registry';
import { resolveHarnessAuth } from './runtime';

export { clearHarnessAuthenticationCache, type AuthenticationState } from './auth-probe';

export interface HarnessAuthentication extends HarnessAuthProbe {
  needsSignIn: boolean;
}

/** Only the Home can decide whether this sign-out affects current work.
 * Recompute on every read, even when the underlying probe is still fresh. */
export async function readHarnessAuthentication(
  harness: HarnessId,
  options: AuthProbeOptions = {},
): Promise<HarnessAuthentication> {
  const report = await resolveHarnessAuth(harness, options);
  const needsSignIn = report.binary.installed && report.authState === 'disconnected'
    && (hasConnectedBefore(harness) || harnessHasDependentWork(harness, listRunningSessions()));
  return { ...report, needsSignIn };
}
