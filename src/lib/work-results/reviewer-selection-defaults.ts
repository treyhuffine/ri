import type { DefaultEffortLevel, HarnessSettingsRecord, UserStateRecord, WorkspaceReviewDefaults } from '@/db/types';
import type { ExplicitHarnessSelection } from '@/lib/harness/options';
import type { HarnessId } from '@/lib/harness/registry';
import { splitLegacyUltracode } from '@/lib/harness/ultracode';

type Overrides = Partial<{ harness: HarnessId; model: string | null; variant: ExplicitHarnessSelection['variant']; effort: DefaultEffortLevel | null }>;
type NormalDefaults = Pick<UserStateRecord, 'defaultHarness' | 'defaultModel' | 'defaultEffort'> & Partial<Pick<UserStateRecord, 'defaultServiceTier' | 'defaultUltracode'>>;
type HarnessDefaults = Pick<HarnessSettingsRecord, 'defaultModel' | 'defaultVariant' | 'defaultEffort'> & Partial<Pick<HarnessSettingsRecord, 'defaultServiceTier' | 'defaultUltracode'>>;

export function reviewerPreferenceHarness(overrides: Overrides, agent: WorkspaceReviewDefaults | null | undefined, normal: NormalDefaults | null | undefined): HarnessId {
  return overrides.harness ?? agent?.harness ?? normal?.defaultHarness ?? 'claude';
}

/** Only inherit settings from a tuple belonging to the chosen harness and model. */
export function preferredWorkResultReviewerSelection(
  overrides: Overrides, agent: WorkspaceReviewDefaults | null | undefined,
  normal: NormalDefaults | null | undefined, settings: HarnessDefaults,
) {
  const harness = reviewerPreferenceHarness(overrides, agent, normal);
  const agentHarness = agent?.harness ?? normal?.defaultHarness ?? 'claude';
  const agentTuple = harness === agentHarness ? agent : null;
  const normalTuple = harness === normal?.defaultHarness ? normal : null;
  const model = overrides.model ?? agentTuple?.model ?? normalTuple?.defaultModel ?? settings.defaultModel;
  const agentModel = agentTuple?.model ?? normalTuple?.defaultModel ?? settings.defaultModel;
  const sameAgentModel = agentModel === model;
  const sameNormalModel = !!normalTuple && (normalTuple.defaultModel ?? settings.defaultModel) === model;
  const sameSettingsModel = settings.defaultModel === model;
  // Ultracode comes from the same default the speed does. An agent's review
  // settings saved while it was still an effort level turn it on themselves.
  const inherited = sameNormalModel ? normalTuple?.defaultUltracode : sameSettingsModel ? settings.defaultUltracode : null;
  const { effort, ultracode } = splitLegacyUltracode(harness, {
    effort: overrides.effort !== undefined ? overrides.effort
      : (sameAgentModel ? agentTuple?.effort : null) ?? (sameNormalModel ? normalTuple?.defaultEffort : null)
        ?? (sameSettingsModel ? settings.defaultEffort : null),
    ultracode: inherited || null,
  });
  return {
    harness,
    model,
    variant: overrides.variant !== undefined ? overrides.variant
      : (sameAgentModel ? agentTuple?.variant : null) ?? (sameSettingsModel ? settings.defaultVariant : null),
    effort: effort ?? null,
    ultracode: ultracode ?? false,
    serviceTier: sameNormalModel ? normalTuple?.defaultServiceTier ?? null
      : sameSettingsModel ? settings.defaultServiceTier ?? null : null,
  };
}
