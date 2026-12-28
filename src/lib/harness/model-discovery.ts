import { createHash } from 'node:crypto';
import {
  customModelOption,
  explicitHarnessSelection,
  modelsForProvider,
  resolveLegacyAntigravityModel,
  savedHarnessSelection,
  MODEL_CATALOG_REFRESH_MS,
  MODEL_CATALOG_RETRY_MS,
  type ExplicitHarnessSelection,
  type HarnessModelsResponse,
  type HarnessPreference,
  type ModelOption,
  type ProviderId,
} from '@/lib/harness/options';
import {
  clearChatEffort,
  ensureHarnessSettings,
  getHarnessSettings,
  getUserState,
  setHomeDefaultSelection,
  upsertHarnessSettings,
} from '@/lib/db/queries';
import { DEFAULT_EFFORT_LEVELS, EFFORT_LEVELS, type DefaultEffortLevel, type EffortLevel, type HarnessSettingsRecord } from '@/db/types';
import { getHarnessRuntime, runtimeContextForHarness } from '@/lib/harness/runtime';
import { assertHarnessEnabled, HARNESS_IDS, HARNESS_REGISTRY } from '@/lib/harness/registry';
import { getAppRoot } from '@/lib/config/paths';
import { CHEAP_MODEL_CANDIDATES } from '@/lib/executor/harness';
import type { ProviderRuntimeContext, UpstreamProvider } from '@agentex/agent';
import { assertServiceTier, serviceTierForModel } from './service-tiers';
import { processState } from '@/lib/process-state';
import { modelCatalogIdentity, readModelCatalog, writeModelCatalog, clearSavedModelCatalogs, type SavedModelCatalog } from './model-catalog-store';
import { perfScope } from '@/lib/perf/recorder';
import { globalSessionChannel, publish } from '@/lib/realtime/bus';

const CACHE_TTL_MS = MODEL_CATALOG_REFRESH_MS;
const FAILURE_TTL_MS = MODEL_CATALOG_RETRY_MS;

export class HarnessSelectionError extends Error {
  constructor(message: string, readonly code: 'invalid_params' | 'unsupported' = 'invalid_params') { super(message); }
}

interface CachedModels {
  expiresAt: number;
  value: Promise<HarnessModelsResponse>;
}

const cache = processState('harness.models', () => new Map<string, CachedModels>());

interface ModelDiscoveryContext {
  key: string;
  runtime: ProviderRuntimeContext;
  upstream: UpstreamProvider[] | null;
}

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .filter(([, entry]) => entry !== undefined)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, entry]) => [key, canonicalize(entry)]),
  );
}

/**
 * Produce a one-way cache identity. Runtime environment values can include a
 * Cursor API key, so raw context must never be stored in the key or logged.
 */
export function agentModelCacheFingerprint(value: unknown): string {
  return createHash('sha256')
    .update(JSON.stringify(canonicalize(value)))
    .digest('hex');
}

async function modelDiscoveryContext(
  providerId: ProviderId,
  options: { cwd?: string; refresh?: boolean },
): Promise<ModelDiscoveryContext> {
  const { getProvider } = await import('@agentex/agent');
  const provider = getProvider(providerId);
  const [runtime, report] = await Promise.all([
    runtimeContextForHarness(providerId, options),
    getHarnessRuntime(providerId, options),
  ]);
  let upstream: UpstreamProvider[] | null = null;
  if (providerId === 'opencode'
    && report.binary.status === 'supported'
    && provider.upstreamProviders) {
    try {
      // This small live read makes external OpenCode credential changes part
      // of the identity instead of relying only on route-level invalidation.
      upstream = await provider.upstreamProviders.list(runtime);
    } catch {
      // Discovery below remains fail closed. A catalog obtained without a
      // trustworthy connection report marks provider-owned models unavailable.
    }
  }
  const apiKeyVar = HARNESS_REGISTRY[providerId].apiKeyVar;
  const nativeIdentity = modelCatalogIdentity(providerId, options.cwd ?? runtime.cwd ?? getAppRoot(), runtime);
  const fingerprint = agentModelCacheFingerprint({
    // Refresh controls this read. It is not a different account or catalog.
    runtime: { ...runtime, refresh: undefined },
    ambientCredential: apiKeyVar ? process.env[apiKeyVar] ?? null : null,
    nativeIdentity: { account: nativeIdentity.account, binary: nativeIdentity.binary },
    binary: {
      status: report.binary.status,
      command: report.binary.command,
      version: report.binary.version,
      protocolProfile: report.binary.protocolProfile,
    },
    upstream: upstream?.map((entry) => ({
      id: entry.id,
      name: entry.name,
      connected: entry.connected,
      authMethodIds: [...entry.authMethodIds].sort(),
    })).sort((left, right) => left.id.localeCompare(right.id)) ?? null,
  });
  return {
    key: JSON.stringify([providerId, options.cwd ?? '', fingerprint]),
    runtime,
    upstream,
  };
}

function modelLabel(displayName: string): string {
  return displayName.replace(/^GPT-/i, '').replaceAll('-', ' ');
}

function parseDefaultEffort(value: unknown): DefaultEffortLevel | null {
  return typeof value === 'string' && DEFAULT_EFFORT_LEVELS.includes(value as DefaultEffortLevel)
    ? value as DefaultEffortLevel
    : null;
}

export function providerModelOption(
  providerId: ProviderId,
  model: import('@agentex/agent').ProviderModel,
): ModelOption {
  const supportedEfforts = (model.supportedEfforts ?? [])
    .filter((value): value is EffortLevel => EFFORT_LEVELS.includes(value as EffortLevel));
  const defaultEffort = parseDefaultEffort(model.defaultEffort);
  return {
    id: model.id,
    label: providerId === 'codex' ? modelLabel(model.name) : model.name,
    ...(model.description ? { hint: model.description } : {}),
    ...(model.provider ? { provider: model.provider } : {}),
    ...(model.providerName ? { providerName: model.providerName } : {}),
    ...(model.variants ? { variants: model.variants } : {}),
    ...(supportedEfforts.length > 0 ? { supportedEfforts } : {}),
    ...(defaultEffort ? { defaultEffort } : {}),
    ...(model.serviceTiers ? { serviceTiers: model.serviceTiers } : {}),
    ...(model.defaultServiceTier ? { defaultServiceTier: model.defaultServiceTier } : {}),
    ...(model.supportsUltracode !== undefined ? { supportsUltracode: model.supportsUltracode } : {}),
    ...(model.contextWindow !== undefined ? { contextWindow: model.contextWindow } : {}),
    ...(model.maxOutputTokens !== undefined ? { maxOutputTokens: model.maxOutputTokens } : {}),
    ...(model.inputCostPerMillion !== undefined ? { inputCostPerMillion: model.inputCostPerMillion } : {}),
    ...(model.outputCostPerMillion !== undefined ? { outputCostPerMillion: model.outputCostPerMillion } : {}),
    ...(model.supportsImages !== undefined ? { supportsImages: model.supportsImages } : {}),
    ...(model.supportsTools !== undefined ? { supportsTools: model.supportsTools } : {}),
    availability: 'available',
  };
}

export function applyOpenCodeProviderAvailability(
  models: ModelOption[],
  upstream: UpstreamProvider[],
): ModelOption[] {
  const connected = new Set(upstream.filter((entry) => entry.connected).map((entry) => entry.id));
  return models.map((model) => model.provider && !connected.has(model.provider)
    ? {
      ...model,
      availability: 'unavailable' as const,
      availabilityReason: `${model.providerName ?? model.provider} is not connected`,
    }
    : model);
}

async function discoverModels(
  providerId: ProviderId,
  context: ModelDiscoveryContext,
): Promise<HarnessModelsResponse> {
  const { getProvider } = await import('@agentex/agent');
  const provider = getProvider(providerId);
  if (provider.listModels) {
    try {
      const models = await provider.listModels({
        ...context.runtime,
        // Ri owns freshness. A second TTL here can hide an upgrade or release
        // even after Ri has invalidated its own catalog.
        cacheTtlMs: 0,
      });
      if (models.length > 0) {
        let mapped = models.map((model) => providerModelOption(providerId, model));
        if (providerId === 'opencode' && provider.upstreamProviders) {
          mapped = applyOpenCodeProviderAvailability(mapped, context.upstream ?? []);
        }
        return {
          source: 'provider',
          models: mapped,
        };
      }
    } catch (error) {
      // Fall through to the bundled catalog. Discovery throws rather than
      // returning an empty list when a provider's probe mechanism is broken,
      // so this catch is the intended landing spot for that case.
      console.warn(`[agent-models] ${providerId} discovery failed, using the bundled list: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  return { models: modelsForProvider(providerId), source: 'config' };
}

/** Catalog mapping for a supplied provider runtime context. */
export async function inspectHarnessModels(providerId: ProviderId, runtime: ProviderRuntimeContext): Promise<ModelOption[]> {
  const { getProvider } = await import('@agentex/agent');
  const provider = getProvider(providerId);
  const upstream = providerId === 'opencode' && provider.upstreamProviders
    ? await provider.upstreamProviders.list(runtime)
    : null;
  const discovery = await discoverModels(providerId, { key: '', runtime, upstream });
  return withBundledFallback(providerId, discovery).filter(model => model.availability !== 'unavailable');
}

export async function getHarnessModels(
  providerId: ProviderId,
  options: { cwd?: string; refresh?: boolean } = {},
): Promise<HarnessModelsResponse> {
  const context = await modelDiscoveryContext(providerId, options);
  const cached = cache.get(context.key);
  if (!options.refresh && cached && cached.expiresAt > Date.now()) return cached.value;

  // Enabled choices and the full catalog arrive together. Keep the promise
  // across server bundles so both wait on one discovery, including on a miss.
  const entry: CachedModels = {
    expiresAt: Number.POSITIVE_INFINITY,
    value: discoverModels(providerId, context).catch((error) => {
      console.warn(`[agent-models] ${providerId} discovery failed, using config fallback`, error);
      return { models: modelsForProvider(providerId), source: 'config' } as HarnessModelsResponse;
    }),
  };
  cache.set(context.key, entry);
  const value = await entry.value;
  // Only a live answer is kept for the full window. The bundled list stands
  // in when discovery had nothing to say yet, so that is asked again soon.
  const ttl = value.source === 'provider' ? CACHE_TTL_MS : FAILURE_TTL_MS;
  entry.expiresAt = Date.now() + ttl;
  return value;
}

interface DisplayCatalog {
  providerId: ProviderId;
  account: string;
  saved?: SavedModelCatalog;
  reading?: Promise<HarnessModelsResponse>;
  fallback?: HarnessModelsResponse;
  retryAt: number;
  needsCheck: boolean;
}
const displayCatalogs = () => processState('harness.model-display', () => new Map<string, DisplayCatalog>());

/** Fast display read. Runtime probes and provider discovery run behind a saved answer. */
export async function getHarnessModelsForDisplay(providerId: ProviderId, options: { cwd?: string; refresh?: boolean } = {}) {
  const cwd = options.cwd ?? getAppRoot();
  const runtime = await runtimeContextForHarness(providerId, { cwd });
  const identity = modelCatalogIdentity(providerId, cwd, runtime);
  const entries = displayCatalogs();
  let entry = entries.get(identity.file);
  if (!entry || entry.account !== identity.account) {
    entry = { providerId, account: identity.account, saved: readModelCatalog(identity), retryAt: 0, needsCheck: true };
    entries.set(identity.file, entry);
  }
  const current = entry;
  const read = () => {
    if (current.reading) return current.reading;
    const reading = perfScope(`timer:model-catalog:${providerId}`, async () => {
      const value = await getHarnessModels(providerId, { cwd, refresh: true });
      if (value.source !== 'provider') {
        current.retryAt = Date.now() + MODEL_CATALOG_RETRY_MS;
        current.fallback = value;
        if (current.saved || options.refresh) throw new Error(current.saved
          ? 'Could not refresh models. Your last loaded list is still available.'
          : 'Could not refresh models. Try again shortly.');
        return value;
      }
      // An account change or explicit invalidation while the probe ran must
      // not install that older account's result as the current display list.
      const latest = modelCatalogIdentity(providerId, cwd, runtime);
      if (entries.get(identity.file) === current && latest.account === identity.account) {
        if (providerId === 'antigravity') {
          migrateLegacyAntigravitySettings(withBundledFallback(providerId, value));
          // Chats once saved an effort on models without one (Orchestrator), which Antigravity refuses.
          clearChatEffort(providerId, value.models.filter((model) => !model.supportedEfforts?.length).map((model) => model.id));
        }
        current.saved = writeModelCatalog(identity, value);
        current.retryAt = 0;
        current.needsCheck = false;
      }
      return value;
    }).catch(error => {
      current.retryAt = Date.now() + MODEL_CATALOG_RETRY_MS;
      current.needsCheck = true;
      throw error;
    }).finally(() => {
      if (current.reading === reading) current.reading = undefined;
      if (entries.get(identity.file) === current) publish(globalSessionChannel, { kind: 'harness_models_updated', harness: providerId });
    });
    current.reading = reading;
    return reading;
  };
  if (!options.refresh && !current.saved && current.fallback && Date.now() < current.retryAt) {
    return { ...current.fallback, observedAt: null, refreshing: false };
  }
  if (options.refresh || !current.saved) {
    const value = await read();
    return { ...value, observedAt: current.saved?.observedAt ?? null, refreshing: false };
  }
  if (Date.now() >= current.retryAt && (current.needsCheck || current.saved.binary !== identity.binary || Date.now() - current.saved.observedAt >= CACHE_TTL_MS)) {
    void read().catch(() => { current.retryAt = Date.now() + MODEL_CATALOG_RETRY_MS; });
  }
  return { ...current.saved.value, observedAt: current.saved.observedAt, refreshing: Boolean(current.reading) };
}

/**
 * Harnesses whose discovery reads the provider's own full catalog, so an id
 * missing from it cannot run on this install. Codex prints what OpenAI serves
 * to that CLI version. Claude's discovery only probes Ri's own alias list, and
 * those aliases never go stale, so a probe that misses one is noise, not news.
 */
const LIVE_CATALOG_IS_AUTHORITATIVE: ReadonlySet<ProviderId> = new Set(['codex']);

/**
 * Discovered models followed by the bundled ones discovery did not return.
 *
 * Where the live catalog is authoritative, a bundled id it leaves out is
 * either newer than the installed CLI (OpenAI lists a model only to CLI
 * versions that can run it) or retired upstream, and sending it fails at the
 * provider. Those stay in the list so settings can say why, but as
 * unavailable, which keeps them out of the picker and out of every validator.
 * Otherwise, and with no live answer at all (`config`), the bundle stands.
 */
export function withBundledFallback(
  providerId: ProviderId,
  discovery: Pick<HarnessModelsResponse, 'models' | 'source'>,
): ModelOption[] {
  const discovered = new Set(discovery.models.map((model) => model.id));
  const missing = modelsForProvider(providerId).filter((model) => !discovered.has(model.id));
  if (discovery.source !== 'provider' || !LIVE_CATALOG_IS_AUTHORITATIVE.has(providerId)) {
    return [...discovery.models, ...missing];
  }
  const harness = HARNESS_REGISTRY[providerId].name;
  return [
    ...discovery.models,
    ...missing.map((model) => ({
      ...model,
      availability: 'unavailable' as const,
      availabilityReason: `The installed ${harness} does not offer this model. Update ${harness} to use it.`,
    })),
  ];
}

/**
 * What a pinned id takes from the discovered models. Discovery only asks about
 * the models a harness lists, so a pinned one offers Ultracode when they do,
 * the way it offers every effort. Opus 4.6 and older ignore the switch and run
 * at their effort. Hiding it would keep it from every newer exact id.
 */
export function pinnedModelOption(id: string, discovered: readonly ModelOption[]): ModelOption {
  return {
    ...customModelOption(id),
    ...(discovered.some((model) => model.supportsUltracode) ? { supportsUltracode: true } : {}),
    // Nothing offers a speed on an exact id, so a chat moved to one leaves Fast behind.
    ...(discovered.some((model) => model.serviceTiers) ? { serviceTiers: [] } : {}),
  };
}

/**
 * User-pinned exact model ids for one provider, as catalog entries.
 *
 * Read straight from settings rather than through the discovery cache: a pin
 * is a local decision, so it must be usable the moment it is saved and must
 * survive a provider being offline. A pin that collides with a real catalog id
 * keeps the discovered metadata (see the merge order in `getHarnessModelCatalog`).
 */
export function customModelCatalog(providerId: ProviderId, discovered: readonly ModelOption[] = []): ModelOption[] {
  return (getHarnessSettings(providerId)?.customModels ?? []).map((id) => pinnedModelOption(id, discovered));
}

/**
 * Catalog used when a model, effort or speed is picked: what this install can
 * run. Sending doesn't read it (`savedHarnessSelection`). Bundled
 * models stay alongside live discovery so stable aliases such as `opus` remain
 * valid whatever a probe says, except where the live catalog is authoritative
 * (see `withBundledFallback`): there a model the installed CLI does not offer
 * is refused here rather than at the provider. Pinned ids are added
 * unconditionally: a pin is the user's explicit "send this verbatim", and it
 * must be accepted by every validator instead of only the one that saved it.
 */
export async function getHarnessModelCatalog(
  providerId: ProviderId,
  options: { cwd?: string; refresh?: boolean } = {},
): Promise<ModelOption[]> {
  return (await validationCatalog(providerId, options)).models;
}

/** The validation catalog, and whether it came from the harness itself rather than the bundled stand-in. */
async function validationCatalog(
  providerId: ProviderId,
  options: { cwd?: string; refresh?: boolean },
): Promise<{ models: ModelOption[]; live: boolean }> {
  const discovered = await getHarnessModels(providerId, options);
  const runnable = withBundledFallback(providerId, discovered)
    .filter((model) => model.availability !== 'unavailable');
  const byId = new Map<string, ModelOption>();
  for (const model of [...runnable, ...customModelCatalog(providerId, runnable)]) {
    if (!byId.has(model.id)) byId.set(model.id, model);
  }
  return { models: [...byId.values()], live: discovered.source === 'provider' };
}

/**
 * The first of the harness's cheap models (`CHEAP_MODEL_CANDIDATES`) this
 * install can actually run, or undefined when it offers none of them. Callers
 * then use the user's own model or skip the call. Never a dead id: that turns
 * every background call into a provider error.
 */
export async function cheapModelFor(providerId: ProviderId): Promise<string | undefined> {
  const candidates = CHEAP_MODEL_CANDIDATES[providerId] ?? [];
  if (candidates.length === 0) return undefined;
  try {
    const catalog = await getHarnessModelCatalog(providerId, { cwd: getAppRoot() });
    return candidates.find((id) => catalog.some((model) => model.id === id));
  } catch {
    return undefined;
  }
}

/**
 * Migrate pre-0.0.55 effort-suffixed Antigravity ids saved in harness settings
 * and global home defaults against a live catalog. Preserves the encoded effort
 * (for example `gemini-4-hydrogen-high` -> `gemini-4-hydrogen` + `high`), clears
 * stale efforts saved on non-effort models (such as orchestrators), and writes
 * nothing once already normalized.
 */
export function migrateLegacyAntigravitySettings(catalog: readonly ModelOption[]): HarnessSettingsRecord {
  let settings = ensureHarnessSettings('antigravity');
  const nextEnabled: string[] = [];
  const seen = new Set<string>();
  for (const id of settings.enabledModels) {
    const migrated = resolveLegacyAntigravityModel(id, null, catalog)?.model ?? id;
    if (!seen.has(migrated)) {
      seen.add(migrated);
      nextEnabled.push(migrated);
    }
  }
  let nextDefaultModel = settings.defaultModel;
  let nextDefaultEffort = settings.defaultEffort;
  if (settings.defaultModel) {
    const legacy = resolveLegacyAntigravityModel(settings.defaultModel, settings.defaultEffort, catalog);
    if (legacy) {
      nextDefaultModel = legacy.model;
      nextDefaultEffort = legacy.effort;
    } else {
      const current = catalog.find((entry) => entry.id === settings.defaultModel);
      if (current && !current.supportedEfforts?.length && settings.defaultEffort != null) {
        nextDefaultEffort = null;
      }
    }
  }
  const enabledChanged = nextEnabled.length !== settings.enabledModels.length
    || nextEnabled.some((id, index) => id !== settings.enabledModels[index]);
  if (enabledChanged || nextDefaultModel !== settings.defaultModel || nextDefaultEffort !== settings.defaultEffort) {
    settings = upsertHarnessSettings({
      ...settings,
      enabledModels: nextEnabled,
      defaultModel: nextDefaultModel,
      defaultEffort: nextDefaultEffort,
    });
  }

  const state = getUserState();
  if (state?.defaultHarness === 'antigravity' && state.defaultModel) {
    const legacyHome = resolveLegacyAntigravityModel(state.defaultModel, state.defaultEffort, catalog);
    if (legacyHome) {
      setHomeDefaultSelection({
        harness: 'antigravity',
        model: legacyHome.model,
        variant: state.defaultVariant ?? null,
        effort: legacyHome.effort,
        serviceTier: state.defaultServiceTier ?? null,
        ultracode: false,
      });
    } else {
      const current = catalog.find((entry) => entry.id === state.defaultModel);
      if (current && !current.supportedEfforts?.length && state.defaultEffort != null) {
        setHomeDefaultSelection({
          harness: 'antigravity',
          model: state.defaultModel,
          variant: state.defaultVariant ?? null,
          effort: null,
          serviceTier: state.defaultServiceTier ?? null,
          ultracode: false,
        });
      }
    }
  }

  return settings;
}

/** Whether a catalog has models, and the requested one among them, before any repair. */
function catalogOffers(
  providerId: ProviderId,
  catalog: readonly ModelOption[],
  preferred: { model?: string | null; effort?: EffortLevel | null },
): boolean {
  if (catalog.length === 0) return false;
  const requested = preferred.model?.trim();
  if (!requested || catalog.some((model) => model.id === requested)) return true;
  return providerId === 'antigravity' && resolveLegacyAntigravityModel(requested, preferred.effort, catalog) !== null;
}

interface ResolveSelectionOptions { cwd?: string; refresh?: boolean; repairInvalidModel?: boolean }

/** Resolve and validate the explicit tuple used when a server creates a chat. */
export function resolveHarnessSelection(providerId: ProviderId, preferred?: HarnessPreference<DefaultEffortLevel>, options?: ResolveSelectionOptions): Promise<ExplicitHarnessSelection<DefaultEffortLevel>>;
export function resolveHarnessSelection(providerId: ProviderId, preferred: HarnessPreference, options?: ResolveSelectionOptions): Promise<ExplicitHarnessSelection>;
export async function resolveHarnessSelection(
  providerId: ProviderId,
  preferred: HarnessPreference = {},
  options: ResolveSelectionOptions = {},
): Promise<ExplicitHarnessSelection> {
  assertHarnessEnabled(providerId);
  const first = await validationCatalog(providerId, { cwd: options.cwd, refresh: options.refresh });
  let { models: catalog, live } = first;
  // A cached catalog can predate a release. Recheck before refusing an
  // explicit choice. Defaults retain their existing repair policy once a live
  // catalog is known, while a stand-in is checked again first.
  if (!options.refresh && (!first.live || !options.repairInvalidModel) && !catalogOffers(providerId, catalog, preferred)) {
    ({ models: catalog, live } = await validationCatalog(providerId, { cwd: options.cwd, refresh: true }));
  }
  if (catalog.length === 0) {
    throw new HarnessSelectionError(`No models are available for ${providerId}. Connect the harness and refresh its catalog.`, 'unsupported');
  }
  let requestedModel = preferred.model?.trim();
  if (providerId === 'antigravity' && requestedModel) {
    const legacy = resolveLegacyAntigravityModel(requestedModel, preferred.effort, catalog);
    if (legacy) {
      preferred = { ...preferred, model: legacy.model, effort: legacy.effort };
      requestedModel = legacy.model;
    }
  }
  if (requestedModel && !catalog.some((model) => model.id === requestedModel)) {
    // Only the harness's own list can say a model is gone. The stand-in lacks
    // plenty it can run, so the model goes along as asked, not swapped for another.
    if (!live) return savedHarnessSelection(providerId, { ...preferred, model: requestedModel });
    if (!options.repairInvalidModel) {
      throw new HarnessSelectionError(`Model ${requestedModel} is unavailable for ${providerId}`);
    }
    preferred = { ...preferred, model: null, variant: null };
  }
  const selection = explicitHarnessSelection(
    providerId,
    preferred,
    catalog,
  );
  if (preferred.variant && selection.variant !== preferred.variant) {
    throw new HarnessSelectionError(`Variant ${preferred.variant} is unavailable for model ${selection.model}`);
  }
  const selectedModel = catalog.find(model => model.id === selection.model);
  assertServiceTier(providerId, selectedModel, preferred.serviceTier);
  selection.serviceTier = serviceTierForModel(providerId, selectedModel, preferred.serviceTier);
  return selection;
}

export function clearHarnessModelCache(providerId?: ProviderId): void {
  clearSavedModelCatalogs(providerId);
  for (const [file, entry] of displayCatalogs()) {
    if (!providerId || entry.providerId === providerId) displayCatalogs().delete(file);
  }
  if (!providerId) {
    cache.clear();
  } else {
    for (const key of cache.keys()) {
      if (key.startsWith(`[\"${providerId}\"`)) cache.delete(key);
    }
  }
  for (const harness of providerId ? [providerId] : HARNESS_IDS) publish(globalSessionChannel, { kind: 'harness_models_updated', harness });
}
