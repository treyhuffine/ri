import type { HarnessAuthentication } from './authentication';
import type { HarnessId } from './registry';

/**
 * Asked once, at setup, when a key would pay where someone expects their plan
 * to. A key overrides a Claude subscription. Codex uses its active
 * subscription first. OpenCode has no plan of its own: it runs on what they
 * connected in it, so choosing it is the choice.
 */
export function needsApiKeyConsent(harness: HarnessId, report: HarnessAuthentication): boolean {
  if (harness === 'opencode') return false;
  return report.hasApiKey && !(harness === 'codex' && report.hasSubscription);
}

/** Some CLIs confirm sign-in without identifying the account type. */
export function hasSetupMethod(report: HarnessAuthentication): boolean {
  return report.hasSubscription || report.hasApiKey || report.hasBedrock || report.hasConfiguredUpstream;
}

/** Verification itself sends a real request, so it follows the same billing choice as saving. */
export function canVerifyHarness(harness: HarnessId, report: HarnessAuthentication, acceptsApiKeyBilling: boolean): boolean {
  return report.binary.installed && report.authState === 'connected' && hasSetupMethod(report)
    && (!needsApiKeyConsent(harness, report) || acceptsApiKeyBilling);
}
