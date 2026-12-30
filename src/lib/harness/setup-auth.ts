import type { HarnessAuthentication } from './authentication';
import type { HarnessId } from './registry';

/** A key overrides a Claude subscription. Codex uses its active subscription first. */
export function needsApiKeyConsent(harness: HarnessId, report: HarnessAuthentication): boolean {
  if (paysItsProviders(report)) return true;
  return report.hasApiKey && !(harness === 'codex' && report.hasSubscription);
}

/**
 * OpenCode running on the providers connected in it. It says which are
 * connected and not how each one bills, so any of them may charge per use.
 */
export function paysItsProviders(report: HarnessAuthentication): boolean {
  return report.hasConfiguredUpstream && !report.hasSubscription && !report.hasApiKey;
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
