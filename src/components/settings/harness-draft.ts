import type { DefaultEffortLevel } from '@/db/types';
import { effortForModel, resolveLegacyAntigravityModel, type ModelOption, type ProviderId } from '@/lib/harness/options';

export interface HarnessPaneDraft {
  enabled: string[];
  defaultModel: string | null;
  defaultVariant: string | null;
  defaultEffort: DefaultEffortLevel | null;
  defaultServiceTier: string | null;
  defaultUltracode: boolean;
}

/**
 * Derive the authoritative server snapshot for a HarnessPane. Preserves
 * explicit `null` values from the live catalog response (such as a migrated
 * Orchestrator default whose stale effort was cleared to `null`) instead of
 * falling back to the pre-migration harness settings snapshot.
 */
export function harnessServerSnapshot(
  catalogData: {
    enabledModelIds?: string[];
    defaultModel?: string | null;
    defaultVariant?: string | null;
    defaultEffort?: DefaultEffortLevel | null;
    defaultServiceTier?: string | null;
    defaultUltracode?: boolean | null;
  } | undefined,
  fallback: {
    enabledModels: string[];
    defaultModel: string | null;
    defaultVariant: string | null;
    defaultEffort: DefaultEffortLevel | null;
    defaultServiceTier: string | null;
    defaultUltracode?: boolean | null;
  },
): HarnessPaneDraft {
  if (!catalogData) {
    return {
      enabled: fallback.enabledModels,
      defaultModel: fallback.defaultModel,
      defaultVariant: fallback.defaultVariant,
      defaultEffort: fallback.defaultEffort,
      defaultServiceTier: fallback.defaultServiceTier,
      defaultUltracode: fallback.defaultUltracode ?? false,
    };
  }
  return {
    enabled: catalogData.enabledModelIds ?? fallback.enabledModels,
    defaultModel: catalogData.defaultModel !== undefined ? catalogData.defaultModel : fallback.defaultModel,
    defaultVariant: catalogData.defaultVariant !== undefined ? catalogData.defaultVariant : fallback.defaultVariant,
    defaultEffort: catalogData.defaultEffort !== undefined ? catalogData.defaultEffort : fallback.defaultEffort,
    defaultServiceTier: catalogData.defaultServiceTier !== undefined ? catalogData.defaultServiceTier : fallback.defaultServiceTier,
    defaultUltracode: (catalogData.defaultUltracode !== undefined ? catalogData.defaultUltracode : fallback.defaultUltracode) ?? false,
  };
}

/**
 * Reconcile a HarnessPane draft when the live catalog response arrives (which
 * may have migrated legacy suffixed Antigravity ids on the server).
 *
 * - If the person has not edited the draft yet, adopt the server's migrated
 *   snapshot directly so the pane stays clean and never submits retired ids.
 * - If the person already made edits before the catalog arrived, preserve their
 *   edits while replacing any still-retired Antigravity slugs with their
 *   confirmed base ids.
 */
export function reconcileHarnessPaneDraft(
  harness: ProviderId,
  draft: HarnessPaneDraft,
  server: HarnessPaneDraft,
  catalog: readonly ModelOption[],
  edited: boolean,
): HarnessPaneDraft {
  if (!edited) {
    return {
      enabled: [...server.enabled],
      defaultModel: server.defaultModel,
      defaultVariant: server.defaultVariant,
      defaultEffort: server.defaultEffort,
      defaultServiceTier: server.defaultServiceTier,
      defaultUltracode: server.defaultUltracode,
    };
  }
  if (harness !== 'antigravity' || catalog.length === 0) return draft;
  const nextEnabled: string[] = [];
  const seen = new Set<string>();
  for (const id of draft.enabled) {
    const migrated = resolveLegacyAntigravityModel(id, null, catalog)?.model ?? id;
    if (!seen.has(migrated)) {
      seen.add(migrated);
      nextEnabled.push(migrated);
    }
  }
  let nextDefaultModel = draft.defaultModel;
  let nextDefaultEffort = draft.defaultEffort;
  if (nextDefaultModel) {
    const legacy = resolveLegacyAntigravityModel(nextDefaultModel, nextDefaultEffort, catalog);
    if (legacy) {
      nextDefaultModel = legacy.model;
      nextDefaultEffort = legacy.effort;
    } else {
      const model = catalog.find((entry) => entry.id === nextDefaultModel) ?? null;
      if (model) nextDefaultEffort = effortForModel(harness, model, nextDefaultEffort);
    }
  }
  return {
    ...draft,
    enabled: nextEnabled,
    defaultModel: nextDefaultModel,
    defaultEffort: nextDefaultEffort,
  };
}
