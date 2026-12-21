import { homeSettingsAdmission } from '@/lib/home/settings-authority';

import { getAppRoot } from '@/lib/config/paths';
import { ensureHarnessSettings, listRecentHarnessModelIds, upsertHarnessSettings } from '@/lib/db/queries';
import { getHarnessModelsForDisplay, withBundledFallback } from '@/lib/harness/model-discovery';
import { customModelOption, modelsForProvider, type ModelOption } from '@/lib/harness/options';
import { isHarnessId } from '@/lib/harness/registry';
import { reply, type OperationContext } from '@/lib/server/operation';
import { z as rpcZ } from 'zod/v4';

// Compressed when the body is JSON and over ~1KiB; a streamed or
// non-JSON response passes through untouched. See lib/api/compression.ts.

export async function GET(rpcInput: rpcZ.infer<typeof GETInput>, request: OperationContext) {
  const homeDenied = homeSettingsAdmission(request.headers, 'read');
  if (homeDenied) return homeDenied;
  const url = new URL(request.url);
  const provider = url.searchParams.get('provider');
  if (!isHarnessId(provider)) {
    return reply({ error: `unknown provider: ${provider ?? ''}` }, { status: 400 });
  }


  const refresh = url.searchParams.get('refresh') === 'true';
  const cwd = url.searchParams.get('cwd') || getAppRoot();
  const showCatalog = url.searchParams.get('scope') === 'catalog';
  const discovery = await getHarnessModelsForDisplay(provider, { cwd, refresh });
  // Discovery wins on everything the provider is authoritative about, but the
  // hint is picker copy, not provider data. A bundled hint answers "which of
  // these should I pick" ("latest · fast + cheap"); a provider description
  // answers "what is this" ("Always resolves to the newest Haiku release"),
  // which reads nearly identical across a tier family and stops helping anyone
  // choose. So the curated line wins where we have one, and the provider's
  // fills in everything we never wrote copy for.
  const bundledHints = new Map(
    modelsForProvider(provider).map((model) => [model.id, model.hint] as const),
  );
  // Where the live catalog is authoritative (Codex), a bundled model the
  // installed CLI does not list comes back unavailable, with the reason
  // settings shows in place of the hint (withBundledFallback).
  const catalogById = new Map<string, ModelOption>();
  for (const model of withBundledFallback(provider, discovery)) {
    if (catalogById.has(model.id)) continue;
    const curated = bundledHints.get(model.id);
    catalogById.set(model.id, curated ? { ...model, hint: curated } : model);
  }
  let settings = ensureHarnessSettings(provider);
  if (refresh) {
    settings = upsertHarnessSettings({
      ...settings,
      catalogRefreshedAt: new Date().toISOString(),
    });
  }
  // Pinned ids extend the catalog rather than replacing entries in it: one
  // that shadows a discovered model keeps that model's efforts, variants and
  // context window and only gains the badge that makes it removable. A pin
  // over an unavailable bundled entry wins, the same way the validation
  // catalog accepts it (getHarnessModelCatalog).
  const pinned = new Set(settings.customModels);
  for (const id of settings.customModels) {
    const existing = catalogById.get(id);
    if (existing && existing.availability !== 'unavailable') continue;
    catalogById.set(id, customModelOption(id));
  }
  const catalog = [...catalogById.values()];
  const byId = new Map(catalog.map((model) => [model.id, model]));
  const models: ModelOption[] = catalog.map((model) => ({
    ...model,
    enabled: settings.enabledModels.includes(model.id),
    availability: model.availability ?? 'available',
    ...(pinned.has(model.id) ? { custom: true } : {}),
  }));
  for (const id of settings.enabledModels) {
    if (!byId.has(id)) {
      models.push({
        id,
        label: id,
        enabled: true,
        availability: 'unavailable',
        availabilityReason: 'This model is not in the current provider catalog',
      });
    }
  }

  const enabledModels = models.filter((model) => model.enabled && model.availability !== 'unavailable');
  return reply({
    source: discovery.source,
    catalogObservedAt: discovery.observedAt,
    catalogRefreshing: discovery.refreshing,
    customModelIds: settings.customModels,
    models: showCatalog
      ? models
      : enabledModels,
    enabledModelIds: settings.enabledModels,
    defaultModel: settings.defaultModel,
    defaultVariant: settings.defaultVariant,
    defaultEffort: settings.defaultEffort,
    defaultServiceTier: settings.defaultServiceTier,
    catalogRefreshedAt: settings.catalogRefreshedAt,
    recentModelIds: showCatalog ? [] : listRecentHarnessModelIds(provider, { modelIds: enabledModels.map(model => model.id) }),
  });
}

export const GETInput = rpcZ.object({ query: rpcZ.object({ "provider": rpcZ.string().optional(), "refresh": rpcZ.string().optional(), "cwd": rpcZ.string().optional(), "scope": rpcZ.string().optional() }).strict().optional() }).strict().default({});
