/** Who has to agree to pay before a tool gets even one short request. */
import { describe, expect, it } from 'vitest';
import type { HarnessAuthentication } from './authentication';
import { canVerifyHarness, needsApiKeyConsent } from './setup-auth';

const report = (more: Partial<HarnessAuthentication>): HarnessAuthentication => ({
  providerType: 'opencode', binary: { installed: true }, options: [], source: 'cli', authState: 'connected',
  hasSubscription: false, hasApiKey: false, hasBedrock: false, hasConfiguredUpstream: false,
  apiKeyVar: null, checkedAt: new Date().toISOString(), needsSignIn: false, revision: 1, ...more,
} as HarnessAuthentication);

describe('paying per use', () => {
  it('is asked about for a key, unless Codex has a plan to use first', () => {
    expect(needsApiKeyConsent('claude', report({ hasApiKey: true, hasSubscription: true }))).toBe(true);
    expect(needsApiKeyConsent('codex', report({ hasApiKey: true }))).toBe(true);
    expect(needsApiKeyConsent('codex', report({ hasApiKey: true, hasSubscription: true }))).toBe(false);
    expect(needsApiKeyConsent('claude', report({ hasSubscription: true }))).toBe(false);
  });

  it('is never asked about for OpenCode, which runs on what they connected in it', () => {
    for (const how of [{ hasConfiguredUpstream: true }, { hasApiKey: true }]) {
      expect(needsApiKeyConsent('opencode', report(how))).toBe(false);
      expect(canVerifyHarness('opencode', report(how), false)).toBe(true);
    }
  });
});
