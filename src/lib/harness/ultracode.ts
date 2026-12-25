import type { EffortLevel } from '@/db/types';
import type { ModelOption } from './options';
import { HARNESS_REGISTRY, isKnownHarnessId } from './registry';

/**
 * Claude Code's Ultracode: Claude plans and runs workflows of subagents by
 * itself, at whichever effort is set. It was the top rung of the effort list
 * until Claude Code 2.1.284 made it a switch of its own, so Ri stores it beside
 * effort. Codex's `ultra` is still a real effort level and isn't this.
 */

/** What the switch does, said the same way wherever it's offered. */
export const ULTRACODE_HINT = 'Claude splits bigger tasks across many subagents. Uses more of your plan.';

/** The harnesses with an Ultracode switch. */
export function harnessHasUltracode(harness: string | null | undefined): boolean {
  return isKnownHarnessId(harness) && HARNESS_REGISTRY[harness].maximumCapabilities.ultracode;
}

/**
 * Read an effort saved or sent before the switch existed. Claude's `ultra`
 * always ran as Extra high with Ultracode on, so that's what it becomes,
 * unless the same request says what the switch should be.
 */
export function splitLegacyUltracode<E extends EffortLevel | null | undefined>(
  harness: string | null | undefined,
  selection: { effort?: E; ultracode?: boolean | null },
): { effort: E | 'xhigh' | undefined; ultracode: boolean | null | undefined } {
  if (selection.effort !== 'ultra' || !harnessHasUltracode(harness)) {
    return { effort: selection.effort, ultracode: selection.ultracode };
  }
  return { effort: 'xhigh', ultracode: selection.ultracode ?? true };
}

/**
 * Whether a selection on this model runs with Ultracode. Dropped only where the
 * harness says the model can't use it. A model it said nothing about (an exact
 * id, or a read that failed) keeps what the person chose.
 */
export function ultracodeForModel(
  harness: string | null | undefined,
  model: ModelOption | null | undefined,
  preferred: boolean | null | undefined,
): boolean {
  return preferred === true && harnessHasUltracode(harness) && model?.supportsUltracode !== false;
}

/**
 * Whether to show the switch. Claude Code reports support per model from
 * 2.1.284, so on an older one nothing is reported and it stays hidden, except
 * where it's already on, so it can be turned off.
 */
export function offersUltracode(
  harness: string | null | undefined,
  model: ModelOption | null | undefined,
  on?: boolean | null,
): boolean {
  if (!harnessHasUltracode(harness) || !model) return false;
  return model.supportsUltracode ?? on === true;
}

/** Why asking for it here is refused, for every boundary that takes it from a caller. */
export function ultracodeRefusal(harness: string | null | undefined, modelName?: string | null): string {
  if (harnessHasUltracode(harness)) {
    return `${modelName ?? 'This model'} can't use Ultracode. Choose another model or leave it off.`;
  }
  const name = isKnownHarnessId(harness) ? HARNESS_REGISTRY[harness].name : 'This harness';
  return `${name} doesn't have Ultracode. It's a ${HARNESS_REGISTRY.claude.name} setting.`;
}

/** Refuse turning it on where it can't run. Turning it off is always fine. */
export function assertUltracode(
  harness: string | null | undefined,
  model: ModelOption | null | undefined,
  requested: boolean | null | undefined,
): void {
  if (requested && !ultracodeForModel(harness, model, true)) throw new Error(ultracodeRefusal(harness, model?.label));
}
