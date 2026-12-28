import type { EffortLevel } from '@/db/types';
import { ensureHarnessSettings, getUserState } from '@/lib/db/queries';
import { HarnessSelectionError, resolveHarnessSelection } from '@/lib/harness/model-discovery';
import type { ExplicitHarnessSelection, ProviderId } from '@/lib/harness/options';
import { DEFAULT_HARNESS } from '@/lib/harness/registry';
import { splitLegacyUltracode, ultracodeRefusal } from '@/lib/harness/ultracode';

/** What a start names. Anything left out comes from a default. */
export interface StartOverride {
  providerId?: ProviderId;
  model?: string | null;
  variant?: string | null;
  effort?: EffortLevel | null;
  serviceTier?: string | null;
  ultracode?: boolean | null;
}

/**
 * The harness, model, variant, effort and Ultracode a new chat or execution starts on
 * (docs/default-selection.md). What the start names wins, and the rest comes
 * from one of two defaults:
 *
 * - No harness named: the global default model (user state).
 * - A harness named: that harness's own default (its settings row), even when
 *   it's the global default's harness. Each harness's default is its own
 *   setting, so naming the harness asks for it.
 *
 * `repairInvalidModel` replaces a model the catalog no longer offers instead of
 * failing. It defaults to on only when the model came from a default, so a
 * model someone named that doesn't exist is an error, not a quiet swap.
 */
export async function resolveStartSelection(
  override: StartOverride,
  options: { cwd?: string; repairInvalidModel?: boolean } = {},
): Promise<ExplicitHarnessSelection> {
  const home = getUserState();
  const providerId = override.providerId ?? home?.defaultHarness ?? DEFAULT_HARNESS;
  const harness = ensureHarnessSettings(providerId);
  const global = !override.providerId && home?.defaultHarness === providerId && home.defaultModel ? home : null;
  const fallback = global
    ? { model: global.defaultModel, variant: global.defaultVariant ?? null, effort: global.defaultEffort ?? null, serviceTier: global.defaultServiceTier ?? null, ultracode: global.defaultUltracode }
    : { model: harness.defaultModel, variant: harness.defaultVariant, effort: harness.defaultEffort, serviceTier: harness.defaultServiceTier, ultracode: harness.defaultUltracode };
  const model = override.model ?? fallback.model;
  const named = splitLegacyUltracode(providerId, override);
  const selection = await resolveHarnessSelection(providerId, {
    model,
    // A variant belongs to its model, so a default's variant only rides along with that model.
    variant: override.variant ?? (model === fallback.model ? fallback.variant : null),
    effort: named.effort ?? fallback.effort,
    ultracode: named.ultracode ?? fallback.ultracode,
    serviceTier: override.serviceTier ?? (model === fallback.model ? fallback.serviceTier : null),
  }, {
    cwd: options.cwd,
    repairInvalidModel: options.repairInvalidModel ?? override.model == null,
  });
  // A default's Ultracode is dropped on a model that can't use it. One the start asked for isn't.
  if (named.ultracode && !selection.ultracode) throw new HarnessSelectionError(ultracodeRefusal(providerId, selection.model));
  return selection;
}
