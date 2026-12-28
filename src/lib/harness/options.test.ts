import { describe, expect, it } from 'vitest';
import {
  defaultEffortOptionsForModel,
  lastingEffort,
  EFFORT_OPTIONS,
  MODEL_OPTIONS,
  PROVIDERS,
  bundledModelIds,
  curatedDefaultModelIds,
  customModelOption,
  discoversModelsOnly,
  explicitHarnessSelection,
  explicitEffortForModel,
  explicitModelForProvider,
  effortForModel,
  effortOptionsForModel,
  harnessSupportsEffort,
  normalizeCustomModelId,
  resolveLegacyAntigravityModel,
  reconcileEnabledModels,
  type ModelOption,
} from './options';

describe('harness ordering', () => {
  it('offers Codex first in the provider controls', () => {
    expect(PROVIDERS.map(({ id }) => id)).toEqual(['codex', 'claude', 'cursor', 'opencode', 'antigravity']);
  });
});

describe('agent effort options', () => {
  it('shows effort for Claude, Codex, OpenCode and Antigravity harnesses', () => {
    expect(harnessSupportsEffort('claude')).toBe(true);
    expect(harnessSupportsEffort('codex')).toBe(true);
    expect(harnessSupportsEffort('antigravity')).toBe(true);
    expect(harnessSupportsEffort('opencode')).toBe(true);
    expect(harnessSupportsEffort('cursor')).toBe(false);
    expect(harnessSupportsEffort('other')).toBe(false);
  });

  it('filters choices to the selected model catalog capabilities', () => {
    const model: ModelOption = {
      id: 'gpt-test',
      label: 'GPT Test',
      supportedEfforts: ['low', 'high', 'ultra'],
    };

    expect(effortOptionsForModel('codex', model).map((option) => option.id)).toEqual([
      'low',
      'high',
      'ultra',
    ]);
  });

  it('uses conservative Codex choices when capability metadata is unavailable', () => {
    expect(effortOptionsForModel('codex', null).map((option) => option.id)).toEqual([
      'low',
      'medium',
      'high',
      'xhigh',
    ]);
    expect(
      effortOptionsForModel('codex', { id: 'custom', label: 'Custom' }).map(
        (option) => option.id,
      ),
    ).toEqual(['low', 'medium', 'high', 'xhigh']);
  });

  // Claude's old top rung is a switch of its own now (ultracode.test.ts).
  it('keeps Claude on its provider-supported levels', () => {
    expect(effortOptionsForModel('claude', null).map((option) => option.id)).toEqual([
      'low',
      'medium',
      'high',
      'xhigh',
      'max',
    ]);
    // Ultra is the top rung. Persistent comes after it because it isn't one.
    expect(EFFORT_OPTIONS.slice(-2).map((option) => option.id)).toEqual(['ultra', 'persistent']);
  });

  it('keeps Codex’s ultra as a level', () => {
    const codex = effortOptionsForModel('codex', {
      id: 'gpt-test',
      label: 'GPT Test',
      supportedEfforts: ['ultra'],
    }).at(-1);
    expect(codex).toMatchObject({ id: 'ultra', label: 'Ultra', shortLabel: 'ultra' });
  });

  it('resolves null values to an explicit model and effort', () => {
    expect(explicitHarnessSelection('claude')).toEqual({
      serviceTier: null, ultracode: false, providerId: 'claude',
      model: 'opus',
      variant: null,
      effort: 'medium',
    });
  });

  it('resolves an OpenCode model\'s own levels like any effort', () => {
    const catalog: ModelOption[] = [
      { id: 'anthropic/claude', label: 'Claude', supportedEfforts: ['low', 'medium', 'high', 'max'] },
      { id: 'opencode/flash', label: 'Flash', supportedEfforts: ['none', 'high'] },
      { id: 'opencode/plain', label: 'Plain' },
    ];
    expect(effortOptionsForModel('opencode', catalog[1]).map((option) => option.id)).toEqual(['none', 'high']);
    expect(explicitHarnessSelection('opencode', { model: 'anthropic/claude', effort: 'max' }, catalog)).toMatchObject({ effort: 'max', variant: null });
    expect(explicitHarnessSelection('opencode', { model: 'anthropic/claude' }, catalog).effort).toBe('medium');
    // No Medium and no default: the nearest level, not the weakest.
    expect(explicitHarnessSelection('opencode', { model: 'opencode/flash' }, catalog).effort).toBe('high');
    expect(explicitHarnessSelection('opencode', { model: 'opencode/flash', effort: 'xhigh' }, catalog).effort).toBe('high');
    // A model without levels carries none, so OpenCode is never sent one it would refuse.
    expect(explicitHarnessSelection('opencode', { model: 'opencode/plain', effort: 'high' }, catalog).effort).toBeNull();
    // At a boundary that only knows the model's id, a validated level is kept, and none is invented.
    expect(explicitHarnessSelection('opencode', { model: 'custom/model', effort: 'high' }, []).effort).toBe('high');
    expect(explicitHarnessSelection('opencode', { model: 'custom/model' }, []).effort).toBeNull();
  });

  it('keeps model variants independent from reasoning effort', () => {
    const catalog: ModelOption[] = [{
      id: 'anthropic/claude',
      label: 'Claude',
      variants: [
        { id: 'fast', name: 'Fast' },
        { id: 'deep', name: 'Deep', isDefault: true },
      ],
    }];
    expect(explicitHarnessSelection('opencode', {
      model: 'anthropic/claude',
      variant: 'fast',
    }, catalog)).toMatchObject({
      model: 'anthropic/claude',
      variant: 'fast',
      effort: null,
    });
    expect(explicitHarnessSelection('opencode', {
      model: 'anthropic/claude',
    }, catalog).variant).toBe('deep');
  });

  it('preserves a server-validated dynamic model and variant at the DB boundary', () => {
    expect(explicitHarnessSelection('opencode', {
      model: 'custom/model',
      variant: 'provider-native',
    })).toMatchObject({
      model: 'custom/model',
      variant: 'provider-native',
    });
  });

  it('rejects a model from the other provider namespace', () => {
    expect(explicitModelForProvider('claude', 'gpt-5.5').id).toBe('opus');
    expect(explicitModelForProvider('codex', 'sonnet').id).toBe('gpt-6.1-sol');
  });

  it('accepts the Claude Code Fable alias', () => {
    expect(explicitModelForProvider('claude', 'fable')).toMatchObject({
      id: 'fable',
      label: 'Fable',
    });
  });

  it('uses a model-supported explicit effort when the saved value is invalid', () => {
    const model: ModelOption = {
      id: 'gpt-test',
      label: 'GPT Test',
      supportedEfforts: ['low', 'ultra'],
      defaultEffort: 'ultra',
    };
    expect(explicitEffortForModel('codex', model, 'medium')).toBe('ultra');
  });
});

describe('Persistent', () => {
  const astra: ModelOption = {
    id: 'gpt-6.3-astra', label: 'GPT-6.3 Astra', supportedEfforts: ['low', 'medium', 'high', 'persistent'], defaultEffort: 'medium',
  };

  it('is a chat\'s to pick, after the other levels, on a model that has it', () => {
    expect(effortOptionsForModel('codex', astra).map((option) => option.id)).toEqual(['low', 'medium', 'high', 'persistent']);
    expect(effortOptionsForModel('codex', { ...astra, supportedEfforts: ['low', 'high'] }).map((option) => option.id)).toEqual(['low', 'high']);
    expect(effortOptionsForModel('codex', null).map((option) => option.id)).not.toContain('persistent');
  });

  it('is never offered for a default, a schedule or a review', () => {
    expect(defaultEffortOptionsForModel('codex', astra).map((option) => option.id)).toEqual(['low', 'medium', 'high']);
  });

  it('is only ever what was asked for', () => {
    expect(explicitEffortForModel('codex', astra, 'persistent')).toBe('persistent');
    expect(explicitEffortForModel('codex', astra, null)).toBe('medium');
    // A model that has it and nothing else to say still doesn't start on it.
    expect(explicitEffortForModel('codex', { id: 'x', label: 'X', supportedEfforts: ['persistent', 'ultra'] }, null)).toBe('ultra');
  });

  it('gives way to the model\'s own level on a model without it', () => {
    expect(explicitEffortForModel('codex', { ...astra, supportedEfforts: ['low', 'medium', 'high'], defaultEffort: 'high' }, 'persistent')).toBe('high');
    expect(explicitHarnessSelection('codex', { model: 'gpt-6.3-astra', effort: 'persistent' }, [astra]).effort).toBe('persistent');
  });

  it('leaves nothing behind for what starts from the chat', () => {
    expect(lastingEffort('persistent')).toBeNull();
    expect(lastingEffort('high')).toBe('high');
    expect(lastingEffort(null)).toBeNull();
  });
});

describe('Antigravity selection', () => {
  const catalog: ModelOption[] = [
    { id: 'gemini-4-neon', label: 'Gemini 4 Neon', supportedEfforts: ['low', 'medium', 'high', 'xhigh'] },
    { id: 'gemini-4-carbon', label: 'Gemini 4 Carbon', supportedEfforts: ['low', 'medium', 'high'] },
    { id: 'gemini-pro-orchestrator-neon', label: 'Orchestrator (Neon)' },
  ];

  it('offers only the per-model efforts discovery reports, and none for non-effort models', () => {
    expect(effortOptionsForModel('antigravity', null)).toEqual([]);
    expect(effortOptionsForModel('antigravity', catalog[0]!).map((option) => [option.id, option.label])).toEqual([
      ['low', 'Low'],
      ['medium', 'Medium'],
      ['high', 'High'],
      ['xhigh', 'Extra high'],
    ]);
    expect(effortOptionsForModel('antigravity', catalog[1]!).map((option) => option.id)).toEqual([
      'low', 'medium', 'high',
    ]);
    expect(effortOptionsForModel('antigravity', catalog[2]!)).toEqual([]);
    expect(effortForModel('antigravity', catalog[0]!, 'xhigh')).toBe('xhigh');
    expect(effortForModel('antigravity', catalog[1]!, 'xhigh')).toBe('medium');
    expect(effortForModel('antigravity', catalog[2]!, 'high')).toBeNull();
  });

  it('keeps supported efforts including xhigh, clears effort on non-effort models, and falls back to medium when unsupported', () => {
    expect(explicitHarnessSelection('antigravity', { model: 'gemini-4-neon', effort: 'xhigh' }, catalog))
      .toEqual({ serviceTier: null, ultracode: false, providerId: 'antigravity', model: 'gemini-4-neon', variant: null, effort: 'xhigh' });
    expect(explicitHarnessSelection('antigravity', { model: 'gemini-4-carbon', effort: 'xhigh' }, catalog).effort)
      .toBe('medium');
    expect(explicitHarnessSelection('antigravity', { model: 'gemini-4-neon', effort: 'ultra' }, catalog).effort)
      .toBe('medium');
    expect(explicitHarnessSelection('antigravity', { model: 'gemini-4-neon' }, catalog).effort).toBe('medium');
    expect(explicitHarnessSelection('antigravity', { model: 'gemini-pro-orchestrator-neon', effort: 'high' }, catalog))
      .toEqual({ serviceTier: null, ultracode: false, providerId: 'antigravity', model: 'gemini-pro-orchestrator-neon', variant: null, effort: null });
  });

  it('ships no bundled models and preserves a live-validated model and effort (including xhigh) at the DB boundary', () => {
    expect(MODEL_OPTIONS.antigravity).toEqual([]);
    expect(discoversModelsOnly('antigravity')).toBe(true);
    expect(discoversModelsOnly('cursor')).toBe(true);
    expect(discoversModelsOnly('opencode')).toBe(true);
    expect(discoversModelsOnly('claude')).toBe(false);
    expect(discoversModelsOnly('codex')).toBe(false);
    expect(explicitHarnessSelection('antigravity', { model: 'gemini-4-neon', effort: 'xhigh' })).toEqual({
      serviceTier: null, ultracode: false, providerId: 'antigravity',
      model: 'gemini-4-neon',
      variant: null,
      effort: 'xhigh',
    });
    expect(explicitHarnessSelection('antigravity', { model: 'gemini-pro-orchestrator-neon' })).toEqual({
      serviceTier: null, ultracode: false, providerId: 'antigravity',
      model: 'gemini-pro-orchestrator-neon',
      variant: null,
      effort: null,
    });
  });

  it('migrates legacy effort-suffixed Antigravity slugs against the live catalog while preserving encoded effort and custom ids', () => {
    const withCustom: ModelOption[] = [...catalog, { id: 'qwen-max', label: 'Qwen Max', custom: true }];
    // Encoded effort is preserved when no separate effort was saved.
    expect(resolveLegacyAntigravityModel('gemini-4-neon-xhigh', null, withCustom))
      .toEqual({ model: 'gemini-4-neon', effort: 'xhigh', migrated: true });
    expect(resolveLegacyAntigravityModel('gemini-4-carbon-high', null, withCustom))
      .toEqual({ model: 'gemini-4-carbon', effort: 'high', migrated: true });
    // Supported explicit effort wins; unsupported saved effort falls back to encoded effort.
    expect(resolveLegacyAntigravityModel('gemini-4-neon-high', 'xhigh', withCustom))
      .toEqual({ model: 'gemini-4-neon', effort: 'xhigh', migrated: true });
    expect(resolveLegacyAntigravityModel('gemini-4-neon-high', 'max', withCustom))
      .toEqual({ model: 'gemini-4-neon', effort: 'high', migrated: true });
    // Unlisted effort on Carbon does not silently rewrite to Carbon.
    expect(resolveLegacyAntigravityModel('gemini-4-carbon-xhigh', 'high', withCustom)).toBeNull();
    // Custom or exact catalog ids are never rewritten.
    expect(resolveLegacyAntigravityModel('qwen-max', 'high', withCustom)).toBeNull();
    expect(resolveLegacyAntigravityModel('gemini-4-neon', 'high', withCustom)).toBeNull();
    expect(resolveLegacyAntigravityModel('gemini-pro-orchestrator-neon', null, withCustom)).toBeNull();
  });

  it('never carries another harness model across, and never invents one', () => {
    expect(explicitModelForProvider('antigravity', 'opus', catalog).id).toBe('gemini-4-neon');
    expect(explicitModelForProvider('antigravity', 'gpt-5.5', catalog).id).toBe('gemini-4-neon');
    // No catalog and no model: nothing to fall back on, so nothing is chosen.
    expect(explicitModelForProvider('antigravity', null).id).toBe('');
  });

  it('has nothing to reconcile into an allowlist', () => {
    expect(curatedDefaultModelIds('antigravity')).toEqual([]);
    expect(reconcileEnabledModels('antigravity', ['gemini-4-neon'], null)).toEqual({
      enabledModels: ['gemini-4-neon'],
      knownModels: [],
      changed: true,
    });
    expect(reconcileEnabledModels('antigravity', ['gemini-3.1-pro-high'], []).changed).toBe(false);
  });
});

/**
 * A pinned id is user input that ends up on a provider command line, and the
 * only thing standing between "typed by hand" and "sent to the CLI" is this
 * normalizer. It has to accept the punctuation real model slugs use and
 * nothing that suggests the value was a paste accident.
 */
describe('pinned model ids', () => {
  it('accepts the shapes providers actually publish', () => {
    for (const id of [
      'claude-opus-4-8',
      'claude-haiku-4-5-20251001',
      'gpt-5.4-mini',
      'anthropic/claude-opus-4-8',
      'qwen3:32b',
      'openai/gpt-oss-120b',
    ]) {
      expect(normalizeCustomModelId(id)).toBe(id);
    }
    expect(normalizeCustomModelId('  claude-opus-4-8\n')).toBe('claude-opus-4-8');
  });

  it('rejects values that are not a model id', () => {
    for (const id of ['', '   ', 'claude opus 4 8', '--model=opus', '$(whoami)', 'a'.repeat(161)]) {
      expect(normalizeCustomModelId(id)).toBeNull();
    }
    expect(normalizeCustomModelId(null)).toBeNull();
  });

  it('labels a pin by version and keeps the exact id in view', () => {
    expect(customModelOption('claude-opus-4-8')).toMatchObject({
      id: 'claude-opus-4-8',
      label: 'Opus 4.8',
      hint: 'claude-opus-4-8',
      custom: true,
    });
    // Nothing to prettify — the id stands in for its own label.
    expect(customModelOption('my-finetune-v3').label).toBe('my-finetune-v3');
  });

  it('resolves a pin like any other catalog model once merged in', () => {
    const catalog = [...MODEL_OPTIONS.claude, customModelOption('claude-opus-4-8')];
    expect(explicitHarnessSelection('claude', { model: 'claude-opus-4-8' }, catalog)).toEqual({
      serviceTier: null, ultracode: false, providerId: 'claude',
      model: 'claude-opus-4-8',
      variant: null,
      effort: 'medium',
    });
    // And an id nobody pinned still falls back to the flagship rather than
    // being handed to the CLI.
    expect(explicitModelForProvider('claude', 'not-a-model', catalog).id).toBe('opus');
  });
});

describe('curated vs legacy bundled models', () => {
  it('curates the GPT-6 generation and keeps the older one bundled but off', () => {
    const curated = curatedDefaultModelIds('codex');
    const bundled = bundledModelIds('codex');
    expect(curated).toEqual([
      'gpt-6.1-sol',
      'gpt-6-astra',
      'gpt-6-sol',
      'gpt-6-luna',
    ]);
    for (const legacy of ['gpt-5.6-sol', 'gpt-5.6-terra', 'gpt-5.6-luna', 'gpt-5.5']) {
      expect(curated).not.toContain(legacy);
      expect(bundled).toContain(legacy);
    }
  });

  it('drops models OpenAI retired, since they cannot run on any CLI', () => {
    for (const retired of ['gpt-5.4', 'gpt-5.4-mini', 'gpt-5.3-codex-spark']) {
      expect(bundledModelIds('codex')).not.toContain(retired);
    }
  });

  it('treats every Claude tier alias as curated', () => {
    expect(curatedDefaultModelIds('claude')).toEqual(bundledModelIds('claude'));
  });
});

describe('reconcileEnabledModels', () => {
  it('adds a newly bundled curated model a pre-reconcile row never saw', () => {
    // known = null → the frozen pre-reconcile snapshot, which predates astra.
    const r = reconcileEnabledModels('codex', ['gpt-5.6-sol'], null);
    expect(r.enabledModels).toContain('gpt-6-astra');
    expect(r.enabledModels[0]).toBe('gpt-5.6-sol'); // appended, existing order kept
    expect(r.changed).toBe(true);
    expect(r.knownModels).toContain('gpt-6-astra');
  });

  it('leaves a model already in the known snapshot off (a deliberate user removal)', () => {
    const known = bundledModelIds('codex'); // already includes astra
    const r = reconcileEnabledModels('codex', ['gpt-5.6-sol'], known);
    expect(r.enabledModels).toEqual(['gpt-5.6-sol']);
    expect(r.changed).toBe(false);
  });

  it('never auto-enables a legacy model, even for a pre-reconcile row', () => {
    const r = reconcileEnabledModels('codex', ['gpt-5.6-sol'], null);
    expect(r.enabledModels).not.toContain('gpt-5.4');
    expect(r.enabledModels).not.toContain('gpt-5.3-codex-spark');
    expect(r.enabledModels).not.toContain('gpt-5.5');
  });

  it('folds the GPT-6 Sol and Luna release into an allowlist that already had Astra', () => {
    // A row as the previous release left it: Astra already reconciled in, the
    // retired 5.4 tail recorded as known.
    const enabled = ['gpt-5.5', 'gpt-5.6-sol', 'gpt-5.6-terra', 'gpt-5.6-luna', 'gpt-6-astra'];
    const known = [
      'gpt-5.5', 'gpt-5.6-sol', 'gpt-5.6-terra', 'gpt-5.6-luna',
      'gpt-5.4', 'gpt-5.4-mini', 'gpt-5.3-codex-spark', 'gpt-6-astra',
    ];
    const r = reconcileEnabledModels('codex', enabled, known);
    expect(r.enabledModels).toEqual([...enabled, 'gpt-6.1-sol', 'gpt-6-sol', 'gpt-6-luna']);
    expect(r.changed).toBe(true);
    // Retired ids stay known, so they can never come back as "new".
    expect(r.knownModels).toEqual(expect.arrayContaining([...known, 'gpt-6.1-sol', 'gpt-6-sol', 'gpt-6-luna']));
    // And the next pass is a no-op.
    expect(reconcileEnabledModels('codex', r.enabledModels, r.knownModels).changed).toBe(false);
  });

  it('is a no-op for a row already current with the catalog', () => {
    const r = reconcileEnabledModels(
      'codex',
      curatedDefaultModelIds('codex'),
      bundledModelIds('codex'),
    );
    expect(r.changed).toBe(false);
  });
});
