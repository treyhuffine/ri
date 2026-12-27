import { getAppRoot } from '@/lib/config/paths';
import { HARNESS_REGISTRY, type HarnessId } from '@/lib/harness/registry';
import { assertServiceTier, serviceTierForModel } from '@/lib/harness/service-tiers';
import { ultracodeForModel } from '@/lib/harness/ultracode';
import { explicitHarnessSelection, resolveLegacyAntigravityModel, savedChoiceCatalog, savedHarnessSelection, type ModelOption } from '@/lib/harness/options';
import type { DefaultEffortLevel, TriggerRecord } from '@/db/types';

function resolveTriggerCatalogModel(
  harness: HarnessId,
  model: string | null | undefined,
  effort: DefaultEffortLevel | null | undefined,
  catalog: readonly ModelOption[],
): { option: ModelOption | undefined; effort: DefaultEffortLevel | null | undefined } {
  if (model == null) return { option: catalog[0], effort };
  const exact = catalog.find(option => option.id === model);
  if (exact) return { option: exact, effort };
  if (harness === 'antigravity') {
    const legacy = resolveLegacyAntigravityModel(model, effort, catalog);
    if (legacy) {
      return {
        option: catalog.find(option => option.id === legacy.model),
        effort: legacy.effort,
      };
    }
  }
  return { option: undefined, effort };
}

/** Scheduled NULL models use the first runnable catalog entry at dispatch. */
export async function triggerSpeedModel(harness: HarnessId, model: string | null | undefined) {
  const { getHarnessModelCatalog } = await import('@/lib/harness/model-discovery');
  const catalog = await getHarnessModelCatalog(harness, { cwd: getAppRoot() });
  return resolveTriggerCatalogModel(harness, model, null, catalog).option;
}

/** Only new or changed selections initialize speed. Never retune an existing NULL row. */
export async function speedForTriggerModel(harness: HarnessId, model: string | null | undefined, preferred?: string | null) {
  if (!HARNESS_REGISTRY[harness].maximumCapabilities.serviceTiers) return null;
  return serviceTierForModel(await triggerSpeedModel(harness, model), preferred);
}

/** A schedule moving to another model keeps Ultracode only where that model can use it, like speed. */
export async function ultracodeForTriggerModel(harness: HarnessId, model: string | null | undefined, preferred: boolean | null | undefined) {
  return preferred ? ultracodeForModel(harness, await triggerSpeedModel(harness, model), preferred) : false;
}

/**
 * One model, effort, speed and Ultracode snapshot for every chat created by a
 * fire. A schedule saves what it was asked for, so the harness's list settles
 * the model it leaves open and the effort that model takes. A named model the
 * list doesn't have runs as saved: it may be gone or the lookup may have
 * failed, and the agent knows which.
 */
export async function resolveTriggerSelection(trigger: Pick<TriggerRecord, 'harness' | 'model' | 'effort' | 'serviceTier'> & Partial<Pick<TriggerRecord, 'ultracode'>>) {
  const { readRunnableModels } = await import('@/lib/harness/model-discovery');
  const { models: catalog, live } = await readRunnableModels(trigger.harness, { cwd: getAppRoot() });
  const { option: model, effort } = resolveTriggerCatalogModel(trigger.harness, trigger.model, trigger.effort, catalog);
  if (!model) {
    if (!trigger.model) throw new Error(`No models are available for ${trigger.harness}. Refresh models or choose one for this schedule.`);
    const saved = { ...trigger, model: trigger.model };
    return { selection: savedHarnessSelection(trigger.harness, saved), modelCatalog: savedChoiceCatalog(trigger.harness, saved) };
  }
  if (live) assertServiceTier(model, trigger.serviceTier);
  const modelCatalog = [model];
  const selection = explicitHarnessSelection(trigger.harness, { ...trigger, model: model.id, effort }, modelCatalog);
  // Dispatch never initializes a legacy NULL. An explicit tier is canonicalized
  // against this same model, without inheriting a provider's paid default.
  if (live) selection.serviceTier = trigger.serviceTier == null ? null : serviceTierForModel(model, trigger.serviceTier);
  return { selection, modelCatalog };
}
