/**
 * Which harness the first run can set up without asking, from a sign-in
 * check of each one. Pure, so the choice is tested apart from the network.
 *
 * Asking nothing is right only when it costs nothing and needs no choice:
 * Codex on a subscription, then Claude Code on a subscription (or Bedrock).
 * Everything else goes to the person: a key-only setup bills per call and
 * needs their agreement, and Cursor, OpenCode and Antigravity need a model
 * picked (none ships a bundled catalog).
 */

import { DEFAULT_HARNESS, HARNESS_IDS, type HarnessId } from '@/lib/harness/registry';
import { canVerifyHarness } from '@/lib/harness/setup-auth';
import type { HarnessAuthResponse } from '@/lib/server/operations/harness/auth';

export type HarnessReports = Partial<Record<HarnessId, HarnessAuthResponse | null>>;

/** Each harness needs an explicit assessment before setup can skip the picker. */
const AUTO_SETUP_AUTH: Record<HarnessId, 'subscription' | 'subscription_or_bedrock' | null> = {
  codex: 'subscription',
  claude: 'subscription_or_bedrock',
  cursor: null,
  opencode: null,
  antigravity: null,
};

/** The ones that can be set up without asking, in the order they're tried. */
export const AUTO_HARNESSES: readonly HarnessId[] = HARNESS_IDS.filter((id) => AUTO_SETUP_AUTH[id] !== null);

/** The first eligible harness in registry order, or null when the person has to choose. */
export function autoHarness(reports: HarnessReports): HarnessId | null {
  return HARNESS_IDS.find((id) => {
    const report = reports[id];
    if (!report || !canVerifyHarness(id, report, false)) return false;
    const auth = AUTO_SETUP_AUTH[id];
    return auth !== null && (report.hasSubscription || (auth === 'subscription_or_bedrock' && report.hasBedrock));
  }) ?? null;
}

/**
 * Where the picker should start when the person has to choose: the first
 * enabled, installed harness in registry order, else the registry default.
 */
export function suggestedHarness(reports: HarnessReports): HarnessId {
  return HARNESS_IDS.find((id) => reports[id]?.binary.installed) ?? DEFAULT_HARNESS;
}
