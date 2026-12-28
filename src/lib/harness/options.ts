/**
 * Per-harness model + effort options surfaced in the composer dropdowns.
 *
 * This is the immediate UI fallback. Providers with model discovery replace
 * their list at runtime. Keeping a complete fallback means settings still work
 * when a CLI is missing, offline, or too old to expose model discovery.
 *
 * Effort levels mirror provider reasoning controls. Claude receives the
 * selected value through `--effort`, and Ultracode is a separate switch on top
 * of it (`./ultracode`). Codex receives it through Agentex's
 * per-turn app-server request. Antigravity receives it through `agy --effort`
 * when its process starts, so changing it needs a fresh chat.
 */

import type { DefaultEffortLevel, EffortLevel } from '@/db/types';
import type { ProviderServiceTier } from '@agentex/agent';
import { prettifyModelId } from '@/lib/executor/context-window';
import {
  HARNESS_IDS,
  HARNESS_REGISTRY,
  isKnownHarnessId,
  type HarnessId,
} from '@/lib/harness/registry';
import { harnessHasUltracode, splitLegacyUltracode, ultracodeForModel } from '@/lib/harness/ultracode';

/** Shared timing for the server's catalog freshness and visible-page reads. */
export const MODEL_CATALOG_REFRESH_MS = 5 * 60_000;
export const MODEL_CATALOG_RETRY_MS = 30_000;

export interface ModelOption {
  /** Provider id passed to agentex via `config.model`. */
  id: string;
  /** Display label in the composer dropdown. */
  label: string;
  /** Optional secondary line in the dropdown (e.g. "1M context"). */
  hint?: string;
  /** Reasoning effort values advertised by this exact model. */
  supportedEfforts?: EffortLevel[];
  /** Provider-recommended effort when no per-session override is selected. */
  defaultEffort?: DefaultEffortLevel;
  /** Only live discovery supplies speed choices. Unknown account access remains selectable. */
  serviceTiers?: ProviderServiceTier[];
  defaultServiceTier?: string;
  /** Whether Claude Code can run this model with Ultracode. Absent when it doesn't say. */
  supportsUltracode?: boolean;
  provider?: string;
  providerName?: string;
  variants?: Array<{
    id: string;
    name: string;
    description?: string;
    isDefault?: boolean;
    disabled?: boolean;
  }>;
  contextWindow?: number;
  maxOutputTokens?: number;
  inputCostPerMillion?: number;
  outputCostPerMillion?: number;
  supportsImages?: boolean;
  supportsTools?: boolean;
  availability?: 'available' | 'unavailable';
  availabilityReason?: string;
  enabled?: boolean;
  /** Typed in by the user (see `customModelOption`) rather than discovered. */
  custom?: boolean;
  /**
   * Bundled but off by default: a superseded model the provider still serves,
   * kept so it stays one toggle away, but not seeded into a fresh allowlist
   * and not auto-enabled when the catalog gains a new model. The curated
   * (non-legacy) entries are the ones we stand behind by default. A model the
   * provider has retired leaves the bundle instead: it cannot run anywhere.
   */
  legacy?: boolean;
}

/**
 * Exact-id pins the user typed in. Providers keep shipping models faster than
 * any catalog read can see them — and Claude's bundled entries are tier
 * aliases on purpose (`opus` = "the best current Opus") — so pegging a build
 * (`claude-opus-4-8`) is the one thing picking from a list cannot express.
 *
 * The id travels to the provider verbatim. Everything else about it is
 * cosmetic: the label is a best-effort prettify so the composer chip stays
 * short, and the raw id is always shown beside it.
 */
export function customModelOption(id: string): ModelOption {
  return {
    id,
    label: prettifyModelId(id),
    hint: id,
    custom: true,
    availability: 'available',
  };
}

/**
 * Accepted shape for a typed model id: what providers actually use in model
 * slugs (`anthropic/claude-opus-4-8`, `gpt-5.4-mini`, `qwen3:32b`). Anything
 * with whitespace or shell-flavored punctuation is a paste accident rather
 * than a model, so it is rejected at the input instead of failing later at the
 * provider boundary. Returns null when the value is unusable.
 */
export function normalizeCustomModelId(raw: string | null | undefined): string | null {
  const id = raw?.trim() ?? '';
  if (!id || id.length > 160) return null;
  return /^[A-Za-z0-9][A-Za-z0-9._:@/+-]*$/.test(id) ? id : null;
}

/**
 * Claude models use the CLI's tier *aliases* (`opus`/`sonnet`/`haiku`/`fable`)
 * rather than pinned version ids. The alias resolves to whatever the
 * installed Claude binary currently ships as that tier, so a model
 * upgrade (Opus 4.7 → 4.8 → …) requires zero changes here — the picker
 * always means "the best current Opus". The precise version is surfaced
 * after a turn from the model the CLI reports back (see
 * `resolveModelInfo` in ./executor/context-window) — the dropdown label
 * stays generic, the live chip upgrades to "Opus 4.8" once known.
 *
 * Codex model ids come from `codex debug models` at runtime. The entries below
 * mirror the current CLI catalog, in its priority order, and serve two jobs:
 * the fallback when discovery fails, and the release signal that folds a new
 * model into existing allowlists (see `reconcileEnabledModels`). OpenAI lists
 * a model only to CLI versions that can run it and retires old ids outright
 * (`gpt-5.4`, `gpt-5.4-mini` and `gpt-5.3-codex-spark` now fail with
 * "not supported when using Codex with a ChatGPT account"), so a bundled id
 * the installed CLI does not list is shown as unavailable, never sent
 * (see `withBundledFallback`).
 *
 * Cursor, OpenCode and Antigravity ship no bundled list (see
 * `discoversModelsOnly`): their catalogs depend on the account, its upstream
 * providers, or a sign-in, and Antigravity models carry per-model effort ranges
 * discovered from `agy models` that a static list would let rot.
 */
export const MODEL_OPTIONS: Record<HarnessId, ModelOption[]> = {
  claude: [
    { id: 'opus', label: 'Opus', hint: 'latest · top quality' },
    { id: 'sonnet', label: 'Sonnet', hint: 'latest · balanced' },
    { id: 'haiku', label: 'Haiku', hint: 'latest · fast + cheap' },
    { id: 'fable', label: 'Fable', hint: 'latest' },
  ],
  codex: [
    { id: 'gpt-6.1-sol', label: '6.1 Sol', hint: 'Latest workhorse for coding and everyday work' },
    { id: 'gpt-6-astra', label: '6 Astra', hint: 'Most capable model for complex, demanding work' },
    { id: 'gpt-6-sol', label: '6 Sol', hint: 'Previous workhorse for coding and everyday work' },
    { id: 'gpt-6-luna', label: '6 Luna', hint: 'Fast and affordable model for easier tasks' },
    { id: 'gpt-5.6-sol', label: '5.6 Sol', hint: 'Older generation workhorse', legacy: true },
    { id: 'gpt-5.6-terra', label: '5.6 Terra', hint: 'Older generation balanced model', legacy: true },
    { id: 'gpt-5.6-luna', label: '5.6 Luna', hint: 'Older generation fast model', legacy: true },
    { id: 'gpt-5.5', label: '5.5', hint: 'Legacy coding model', legacy: true },
  ],
  cursor: [],
  opencode: [],
  antigravity: [],
};

/**
 * Harnesses whose models are only known from live discovery: no bundled
 * fallback, so a model id is validated against the harness's own catalog
 * (asynchronously, before it reaches the synchronous selection boundary).
 */
export function discoversModelsOnly(id: ProviderId): boolean {
  return MODEL_OPTIONS[id].length === 0;
}

/** Where a catalog came from: the harness itself, or Ri's bundled fallback. */
export type HarnessModelSource = 'provider' | 'config';

export interface HarnessModelsResponse {
  models: ModelOption[];
  source: HarnessModelSource;
  enabledModelIds?: string[];
  /** Exact ids the user pinned by hand for this provider. */
  customModelIds?: string[];
  defaultModel?: string | null;
  defaultVariant?: string | null;
  defaultEffort?: DefaultEffortLevel | null;
  defaultServiceTier?: string | null;
  defaultUltracode?: boolean | null;
  catalogRefreshedAt?: string | null;
}

export interface EffortOption {
  id: EffortLevel;
  /** Full label shown inside the dropdown row. */
  label: string;
  /** Short label shown on the composer chip. */
  shortLabel: string;
  hint: string;
}

// Provider reasoning-effort values, weakest first. Codex and OpenCode models
// expose a subset through their live model catalog (OpenCode's through
// agentex, which reads them from the model's variants), while Claude currently
// uses the shared list without model-specific discovery.
export const EFFORT_OPTIONS: EffortOption[] = [
  { id: 'none', label: 'None', shortLabel: 'none', hint: 'No reasoning, fastest' },
  { id: 'minimal', label: 'Minimal', shortLabel: 'min', hint: 'Barely any thinking' },
  { id: 'low', label: 'Low', shortLabel: 'low', hint: 'Light thinking, fast' },
  { id: 'medium', label: 'Medium', shortLabel: 'med', hint: 'Balanced default' },
  { id: 'high', label: 'High', shortLabel: 'high', hint: 'More thinking budget' },
  { id: 'xhigh', label: 'Extra high', shortLabel: 'xhigh', hint: 'Heavy thinking budget' },
  { id: 'max', label: 'Max', shortLabel: 'max', hint: 'Maximum thinking budget' },
  {
    id: 'ultra',
    label: 'Ultra',
    shortLabel: 'ultra',
    hint: 'Maximum reasoning with automatic task delegation',
  },
  {
    // Not a rung above Ultra: the turn stays open while the agent works and
    // waits, for up to a day, and takes messages as they come. One chat's
    // choice, never a default (docs/persistent-mode.md).
    id: 'persistent',
    label: 'Persistent',
    shortLabel: 'persistent',
    hint: 'Keeps working on its own, for up to a day',
  },
];

const FALLBACK_EFFORTS: Record<HarnessId, readonly EffortLevel[]> = {
  claude: ['low', 'medium', 'high', 'xhigh', 'max'],
  codex: ['low', 'medium', 'high', 'xhigh'],
  cursor: [],
  opencode: [],
  // Antigravity discovers per-model efforts from `agy models` (agentex 0.0.55+),
  // omitting `supportedEfforts` on non-effort models such as orchestrators.
  antigravity: [],
};

const PRESERVE_EXTERNALLY_VALIDATED_EFFORT = new Set<HarnessId>(['codex', 'opencode', 'antigravity']);

const LEGACY_ANTIGRAVITY_EFFORT_SUFFIX_RE = /^(.+)-(none|minimal|low|medium|high|xhigh|max)$/;

/** Whether an Antigravity id may carry its effort, which only the live catalog can tell. */
export function isLegacyAntigravityModelId(modelId: string): boolean {
  return LEGACY_ANTIGRAVITY_EFFORT_SUFFIX_RE.test(modelId);
}

/**
 * Resolve a pre-0.0.55 effort-suffixed Antigravity model id (such as
 * `gemini-4-hydrogen-high`) against the live catalog. Matches only when the
 * exact id is absent from the catalog and the catalog contains the base model
 * (`gemini-4-hydrogen`) with that encoded effort (`high`) in
 * `supportedEfforts`. Preserves the encoded effort when no separate effort was
 * saved or when the saved effort is unsupported on that base model, and never
 * rewrites a custom or standalone id present verbatim in the catalog.
 */
export function resolveLegacyAntigravityModel(
  modelId: string | null | undefined,
  effort: EffortLevel | null | undefined,
  catalog: readonly ModelOption[],
): { model: string; effort: DefaultEffortLevel; migrated: true } | null {
  const trimmed = modelId?.trim();
  if (!trimmed || trimmed.includes('://')) return null;
  if (catalog.some((entry) => entry.id === trimmed)) return null;
  const match = LEGACY_ANTIGRAVITY_EFFORT_SUFFIX_RE.exec(trimmed);
  if (!match?.[1] || !match[2]) return null;
  const baseId = match[1];
  const encodedEffort = match[2] as DefaultEffortLevel;
  const base = catalog.find((entry) => entry.id === baseId);
  if (!base?.supportedEfforts?.includes(encodedEffort)) return null;
  const saved = lastingEffort(effort);
  const resolvedEffort = saved && base.supportedEfforts.includes(saved) ? saved : encodedEffort;
  return { model: base.id, effort: resolvedEffort, migrated: true };
}

export function effortOptionsForModel(
  harness: string | null,
  model: ModelOption | null,
): EffortOption[] {
  if (!isKnownHarnessId(harness)) return [];
  const providerId = harness;
  if (!HARNESS_REGISTRY[providerId].maximumCapabilities.reasoningEffort) return [];

  // A live model catalog wins. Static fallback ranges remain provider data,
  // while visibility is controlled by the registry capability above.
  const supported = new Set<EffortLevel>(
    model?.supportedEfforts?.length
      ? model.supportedEfforts
      : FALLBACK_EFFORTS[providerId] ?? [],
  );
  // A catalog saved before Ultracode was a switch, or from a connected device
  // on an older Ri, still lists it as an effort.
  if (harnessHasUltracode(providerId)) supported.delete('ultra');
  return EFFORT_OPTIONS.filter((option) => supported.has(option.id));
}

/** The efforts a model offers for a default, a schedule or a review. Persistent is a chat's alone. */
export function defaultEffortOptionsForModel(
  harness: string | null,
  model: ModelOption | null,
): (EffortOption & { id: DefaultEffortLevel })[] {
  return effortOptionsForModel(harness, model)
    .filter((option): option is EffortOption & { id: DefaultEffortLevel } => option.id !== 'persistent');
}

/** What a chat's effort leaves behind when something else starts from it. */
export function lastingEffort(effort: EffortLevel | null | undefined): DefaultEffortLevel | null {
  return !effort || effort === 'persistent' ? null : effort;
}

/** Explicit fallback used when a provider does not advertise a preference. */
export const DEFAULT_EFFORT: DefaultEffortLevel = 'medium';

/**
 * Where a model offers no Medium and names no default, the nearest level to
 * it, stronger first. Weakest-first would land on None for an OpenCode model
 * that offers only None and High.
 */
const EFFORT_FALLBACK_ORDER: readonly DefaultEffortLevel[] = ['medium', 'high', 'low', 'xhigh', 'max', 'minimal', 'none', 'ultra'];

/**
 * Narrow an untyped value (a request body, a query param) to a harness id,
 * or throw. Accepts every harness this build knows, including ones a rollout
 * flag switched off, so stored history always resolves. Values already typed
 * `HarnessId` (every chat, trigger and run row) don't need this.
 */
export function requireHarnessId(harness: string | null | undefined): ProviderId {
  if (!harness) throw new Error('A harness is required');
  if (!isKnownHarnessId(harness)) throw new Error(`Unknown harness: ${harness}`);
  return harness;
}

/**
 * Return whether a model id can safely be sent to a provider.
 *
 * The catalog is authoritative when the model is present. The prefix checks
 * cover discovered models that are newer than this app's bundled fallback,
 * while explicitly rejecting the other provider's namespace. Ids the user
 * pinned by hand pass through the catalog arm — the server merges them in
 * (see `getHarnessModelCatalog`), so they are catalog members here, not a
 * separate exemption.
 */
export function modelBelongsToProvider(
  providerId: ProviderId,
  modelId: string,
  models: readonly ModelOption[] = modelsForProvider(providerId),
): boolean {
  if (models.some((model) => model.id === modelId)) return true;
  if (providerId === 'claude') {
    return modelId.startsWith('claude-') || ['opus', 'sonnet', 'haiku', 'fable'].includes(modelId);
  }
  if (providerId === 'codex') return /^(?:gpt-|o\d(?:-|$)|codex(?:-|$))/i.test(modelId);
  return models.some((model) => model.id === modelId);
}

/**
 * Resolve a model to a concrete option for one provider. Invalid, empty, and
 * cross-provider values fall back to that provider's first configured model.
 */
export function explicitModelForProvider(
  providerId: ProviderId,
  preferred: string | null | undefined,
  models: readonly ModelOption[] = modelsForProvider(providerId),
): ModelOption {
  const catalog = models.length > 0 ? models : modelsForProvider(providerId);
  const modelId = preferred?.trim();
  // Discovery-only harnesses (Cursor, OpenCode, Antigravity) have no bundled
  // catalog. This branch preserves a tuple already validated by async
  // `resolveHarnessSelection`, or one the harness itself will refuse. It is
  // deliberately not standalone validation for user input.
  const externallyValidatedDynamicModel =
    modelId && catalog.length === 0 && discoversModelsOnly(providerId);
  if (modelId && (modelBelongsToProvider(providerId, modelId, catalog) || externallyValidatedDynamicModel)) {
    return catalog.find((model) => model.id === modelId) ?? { id: modelId, label: modelId };
  }

  return catalog[0] ?? {
    id: defaultModelFor(providerId),
    label: defaultModelFor(providerId),
  };
}

/**
 * Resolved effort for a model, or null when that model exposes no effort
 * levels. Persistent comes back only when it was asked for.
 */
export function effortForModel(harness: string | null, model: ModelOption | null, preferred: DefaultEffortLevel | null | undefined): DefaultEffortLevel | null;
export function effortForModel(harness: string | null, model: ModelOption | null, preferred: EffortLevel | null | undefined): EffortLevel | null;
export function effortForModel(
  harness: string | null,
  model: ModelOption | null,
  preferred: EffortLevel | null | undefined,
): EffortLevel | null {
  if (!harness || !model || effortOptionsForModel(harness, model).length === 0) return null;
  return explicitEffortForModel(harness, model, preferred);
}

/**
 * Resolve reasoning effort to a concrete provider-supported value. A model's
 * advertised default wins when the preferred value is absent or unsupported.
 */
export function explicitEffortForModel(harness: string, model: ModelOption, preferred: DefaultEffortLevel | null | undefined): DefaultEffortLevel;
export function explicitEffortForModel(harness: string, model: ModelOption, preferred: EffortLevel | null | undefined): EffortLevel;
export function explicitEffortForModel(
  harness: string,
  model: ModelOption,
  requested: EffortLevel | null | undefined,
): EffortLevel {
  const preferred = splitLegacyUltracode(harness, { effort: requested }).effort;
  const supported = new Set<EffortLevel>(effortOptionsForModel(harness, model).map((option) => option.id));
  // Unknown harnesses have no supported effort values.
  const providerId: HarnessId | null = isKnownHarnessId(harness) ? harness : null;
  // Some dynamic catalogs validate effort before reaching the synchronous DB
  // boundary but do not carry model metadata into that boundary.
  if (providerId
    && PRESERVE_EXTERNALLY_VALIDATED_EFFORT.has(providerId)
    && preferred
    && !model.supportedEfforts?.length) {
    return preferred;
  }
  if (preferred && supported.has(preferred)) return preferred;
  if (model.defaultEffort && supported.has(model.defaultEffort)) return model.defaultEffort;
  return EFFORT_FALLBACK_ORDER.find((level) => supported.has(level)) ?? DEFAULT_EFFORT;
}

export interface ExplicitHarnessSelection<Effort extends EffortLevel = EffortLevel> {
  providerId: ProviderId;
  model: string;
  variant: string | null;
  effort: Effort | null;
  serviceTier?: string | null;
  /** Claude Code's Ultracode, always off on another harness (`./ultracode`). */
  ultracode: boolean;
}

export function explicitVariantForModel(
  model: ModelOption,
  preferred: string | null | undefined,
): string | null {
  const variants = model.variants?.filter((variant) => !variant.disabled) ?? [];
  // Dynamic-only providers are validated against their live catalog before
  // reaching this synchronous boundary, and the harness refuses what it lacks.
  if (preferred && variants.length === 0) return preferred;
  if (preferred && variants.some((variant) => variant.id === preferred)) return preferred;
  return variants.find((variant) => variant.isDefault)?.id ?? null;
}

/** What a chat, default or schedule asks to run on, before a model's own limits. */
export interface HarnessPreference<Effort extends EffortLevel = EffortLevel> {
  model?: string | null;
  variant?: string | null;
  effort?: Effort | null;
  serviceTier?: string | null;
  ultracode?: boolean | null;
}

/** Resolve the atomic provider + model + effort + Ultracode tuple stored on a chat. */
export function explicitHarnessSelection(providerId: ProviderId, preferred?: HarnessPreference<DefaultEffortLevel>, models?: readonly ModelOption[]): ExplicitHarnessSelection<DefaultEffortLevel>;
export function explicitHarnessSelection(providerId: ProviderId, preferred: HarnessPreference, models?: readonly ModelOption[]): ExplicitHarnessSelection;
export function explicitHarnessSelection(
  providerId: ProviderId,
  preferred: HarnessPreference = {},
  models: readonly ModelOption[] = modelsForProvider(providerId),
): ExplicitHarnessSelection {
  const model = explicitModelForProvider(providerId, preferred.model, models);
  const { effort, ultracode } = splitLegacyUltracode(providerId, preferred);
  return {
    providerId,
    model: model.id,
    variant: explicitVariantForModel(model, preferred.variant),
    // Normal on a harness without speeds is how it runs anyway, so there is nothing to set.
    serviceTier: preferred.serviceTier === 'default' && !HARNESS_REGISTRY[providerId].maximumCapabilities.serviceTiers
      ? null : preferred.serviceTier ?? null,
    effort: modelHasEffort(providerId, model, effort, models.some((option) => option.id === model.id))
      ? explicitEffortForModel(providerId, model, effort)
      : null,
    ultracode: ultracodeForModel(providerId, model, ultracode),
  };
}

/** What a chat or schedule already runs on, as it was saved. */
export type SavedHarnessChoice = HarnessPreference & { model: string };

/**
 * A saved choice as a catalog of its own, for code that reads one to insert or
 * normalize a selection. It lists what was saved, so the choice comes back
 * unchanged. Only what Ri itself no longer uses is translated (`ultra`).
 */
export function savedChoiceCatalog(providerId: ProviderId, saved: SavedHarnessChoice): ModelOption[] {
  const { effort } = splitLegacyUltracode(providerId, saved);
  return [{ id: saved.model, label: saved.model, ...(effort ? { supportedEfforts: [effort] } : {}) }];
}

/**
 * The selection to run a saved choice on, without asking what the harness
 * offers. The choice was checked when it was picked, and only the agent knows
 * what it can run now: it refuses a model it doesn't have and says so. Checking
 * again before each message can only refuse one the agent would have taken,
 * which is what happened whenever the lookup failed.
 */
export function savedHarnessSelection(providerId: ProviderId, saved: SavedHarnessChoice): ExplicitHarnessSelection {
  return explicitHarnessSelection(providerId, saved, savedChoiceCatalog(providerId, saved));
}

/**
 * Whether a selection on this model carries an effort. Not on a harness
 * without one, nor on a model of a catalog-only harness that lists no levels
 * (an OpenCode model without reasoning), where any level would be refused.
 * An effort already validated against a live catalog is kept at a boundary
 * that only has the model's id.
 */
function modelHasEffort(providerId: ProviderId, model: ModelOption, preferred: EffortLevel | null | undefined, inCatalog: boolean): boolean {
  if (!harnessSupportsEffort(providerId)) return false;
  if (effortOptionsForModel(providerId, model).length > 0) return true;
  return !inCatalog && !!preferred && PRESERVE_EXTERNALLY_VALIDATED_EFFORT.has(providerId);
}

/**
 * Resolve a provider model id to its option metadata. Returns null when
 * the id isn't in the catalog (e.g. user typed a custom one or running
 * an old session pinned to a removed model).
 */
export function findModelOption(harness: string, modelId: string | null): ModelOption | null {
  if (!modelId) return null;
  if (!isKnownHarnessId(harness)) return null;
  const list = MODEL_OPTIONS[harness];
  return list.find((m) => m.id === modelId) ?? null;
}

export function harnessSupportsEffort(harness: string | null | undefined): boolean {
  return isKnownHarnessId(harness) && HARNESS_REGISTRY[harness].maximumCapabilities.reasoningEffort;
}

// ─── Providers ────────────────────────────────────────────────
// The selectable harnesses. One vocabulary everywhere: the `HarnessId` values
// stored on chats, triggers, runs and `user_state.default_harness`, which are
// also the agentex provider ids and the MODEL_OPTIONS keys. Single source of
// truth for the onboarding step, the settings selector, and the connection
// check.

/** A harness id under the name the provider-facing APIs use. */
export type ProviderId = HarnessId;

export interface ProviderOption {
  id: ProviderId;
  name: string;
  blurb: string;
  /** CLI login command shown when the provider isn't connected. */
  loginCmd: string;
  /** Env var that, if set, bills the API directly (metered). */
  apiKeyVar: string;
  installHint: string;
}

export const PROVIDERS: ProviderOption[] = [
  ...HARNESS_IDS.map((id) => {
    const harness = HARNESS_REGISTRY[id];
    return {
      id,
      name: harness.name,
      blurb: harness.description,
      loginCmd: harness.loginCommand ?? '',
      apiKeyVar: harness.apiKeyVar ?? '',
      installHint: harness.installHint,
    };
  }),
];

export function findProvider(id: string | null | undefined): ProviderOption | null {
  return PROVIDERS.find((p) => p.id === id) ?? null;
}

export function modelsForProvider(id: ProviderId): ModelOption[] {
  return MODEL_OPTIONS[id] ?? [];
}

/** The provider's flagship (first listed) model id — the sensible default pick. */
export function defaultModelFor(id: ProviderId): string {
  return modelsForProvider(id)[0]?.id ?? '';
}

/** Every bundled model id for a provider, curated and legacy alike. */
export function bundledModelIds(id: ProviderId): string[] {
  return modelsForProvider(id).map((model) => model.id);
}

/**
 * The bundled models we enable by default: everything except the legacy tail.
 * Drives both the fresh-install seed and which newly shipped models auto-join
 * an existing allowlist.
 */
export function curatedDefaultModelIds(id: ProviderId): string[] {
  return modelsForProvider(id).filter((model) => !model.legacy).map((model) => model.id);
}

/**
 * The bundled catalog as of the release that introduced known-model
 * reconciliation. A settings row created before then carries no `knownModels`,
 * so this frozen snapshot stands in as "what that row had already seen": a
 * bundled model absent from here shipped afterwards and auto-enables, while a
 * model present here but missing from the row's allowlist was the user's own
 * choice and stays off. This is a historical fact — never edit it. New models
 * are handled by the live reconcile, which advances `knownModels` forward.
 */
export const PRE_RECONCILE_BUNDLED_IDS: Record<HarnessId, string[]> = {
  claude: ['opus', 'sonnet', 'haiku', 'fable'],
  codex: [
    'gpt-5.5',
    'gpt-5.6-sol',
    'gpt-5.6-terra',
    'gpt-5.6-luna',
    'gpt-5.4',
    'gpt-5.4-mini',
    'gpt-5.3-codex-spark',
  ],
  cursor: [],
  opencode: [],
  antigravity: [],
};

export interface HarnessModelReconciliation {
  enabledModels: string[];
  knownModels: string[];
  /** True when either the allowlist or the known snapshot actually moved. */
  changed: boolean;
}

/**
 * Fold newly shipped bundled models into an existing allowlist without ever
 * re-enabling one the user turned off.
 *
 * `known` is the bundled catalog this row last reconciled against (null for a
 * row that predates the feature → the frozen pre-reconcile snapshot). A curated
 * bundled model that is absent from `known` shipped after the user last looked,
 * so it joins the allowlist. A model the user disabled is already in `known`,
 * so it is not "fresh" and is left off. `known` then advances to include the
 * current bundled set so the next release repeats the trick exactly once.
 */
export function reconcileEnabledModels(
  providerId: ProviderId,
  enabled: readonly string[],
  known: readonly string[] | null | undefined,
): HarnessModelReconciliation {
  const bundled = bundledModelIds(providerId);
  const curated = new Set(curatedDefaultModelIds(providerId));
  const seenBefore = known ?? PRE_RECONCILE_BUNDLED_IDS[providerId] ?? [];
  const baseline = new Set(seenBefore);
  const enabledSet = new Set(enabled);
  const fresh = bundled.filter(
    (id) => curated.has(id) && !baseline.has(id) && !enabledSet.has(id),
  );
  const knownModels = [...new Set([...seenBefore, ...bundled])];
  const knownChanged = known == null || knownModels.length !== known.length;
  return {
    enabledModels: fresh.length > 0 ? [...enabled, ...fresh] : [...enabled],
    knownModels,
    changed: fresh.length > 0 || knownChanged,
  };
}
