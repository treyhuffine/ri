import { describe, expect, it } from 'vitest';
import { effortForModel, effortOptionsForModel, explicitHarnessSelection, type ModelOption } from './options';
import { claudeUltracodeCapability } from './runtime';
import { assertUltracode, harnessHasUltracode, offersUltracode, splitLegacyUltracode, ultracodeForModel } from './ultracode';

const can: ModelOption = { id: 'opus', label: 'Opus', supportsUltracode: true };
const cannot: ModelOption = { id: 'small', label: 'Small', supportsUltracode: false };
/** A model from a Claude Code too old to say. */
const unknown: ModelOption = { id: 'opus', label: 'Opus' };

describe('where Ultracode exists', () => {
  it('is a Claude setting, not a Codex effort', () => {
    expect(harnessHasUltracode('claude')).toBe(true);
    for (const harness of ['codex', 'cursor', 'opencode', 'antigravity', 'grok', null, undefined]) expect(harnessHasUltracode(harness)).toBe(false);
  });

  it('needs Claude Code 2.1.284, and leaves a version nobody could read to Agentex', () => {
    for (const version of ['2.1.284', '2.1.354 (Claude Code)', '2.2.0', 'v3.0.0', null, 'nightly']) {
      expect(claudeUltracodeCapability(version), String(version)).toMatchObject({ supported: true });
    }
    for (const version of ['2.1.283', '2.0.999', '1.9.999 (Claude Code)']) {
      expect(claudeUltracodeCapability(version), version).toMatchObject({ supported: false, status: 'upgrade_required', reason: expect.stringContaining('2.1.284') });
    }
  });

  it('shows the switch where the model reports it, and where it’s on so it can be turned off', () => {
    expect(offersUltracode('claude', can)).toBe(true);
    expect(offersUltracode('claude', cannot, true)).toBe(false);
    expect(offersUltracode('claude', unknown)).toBe(false);
    expect(offersUltracode('claude', unknown, true)).toBe(true);
    expect(offersUltracode('codex', can, true)).toBe(false);
    expect(offersUltracode('claude', null, true)).toBe(false);
  });
});

describe('a selection’s Ultracode', () => {
  it('is dropped only where the model can’t run it', () => {
    expect(ultracodeForModel('claude', can, true)).toBe(true);
    expect(ultracodeForModel('claude', unknown, true)).toBe(true);
    expect(ultracodeForModel('claude', cannot, true)).toBe(false);
    expect(ultracodeForModel('codex', can, true)).toBe(false);
    for (const off of [false, null, undefined]) expect(ultracodeForModel('claude', can, off)).toBe(false);
  });

  it('is refused by name when asked for where it can’t run, and always free to turn off', () => {
    expect(() => assertUltracode('claude', can, true)).not.toThrow();
    expect(() => assertUltracode('claude', cannot, true)).toThrow('Small can\'t use Ultracode');
    expect(() => assertUltracode('codex', can, true)).toThrow('Codex doesn\'t have Ultracode');
    for (const off of [false, null, undefined]) expect(() => assertUltracode('codex', null, off)).not.toThrow();
  });
});

describe('Claude’s old ultra effort', () => {
  it('reads as Extra high with Ultracode on, unless the same request turns it off', () => {
    expect(splitLegacyUltracode('claude', { effort: 'ultra' })).toEqual({ effort: 'xhigh', ultracode: true });
    expect(splitLegacyUltracode('claude', { effort: 'ultra', ultracode: false })).toEqual({ effort: 'xhigh', ultracode: false });
    expect(splitLegacyUltracode('claude', { effort: 'max', ultracode: true })).toEqual({ effort: 'max', ultracode: true });
    expect(splitLegacyUltracode('codex', { effort: 'ultra' })).toEqual({ effort: 'ultra', ultracode: undefined });
  });

  it('is gone from Claude’s levels and still one of Codex’s', () => {
    const levels: ModelOption = { id: 'm', label: 'M', supportedEfforts: ['high', 'xhigh', 'max', 'ultra'] };
    expect(effortOptionsForModel('claude', levels).map(option => option.id)).toEqual(['high', 'xhigh', 'max']);
    expect(effortOptionsForModel('codex', levels).map(option => option.id)).toContain('ultra');
    // A level this browser remembered from before.
    expect(effortForModel('claude', levels, 'ultra')).toBe('xhigh');
  });

  it('resolves with the model, beside whichever effort was picked', () => {
    const catalog = [{ ...can, supportedEfforts: ['low', 'xhigh', 'max'] as const }, { ...cannot, supportedEfforts: ['low'] as const }].map(model => ({ ...model, supportedEfforts: [...model.supportedEfforts] }));
    expect(explicitHarnessSelection('claude', { model: 'opus', effort: 'ultra' }, catalog)).toMatchObject({ effort: 'xhigh', ultracode: true });
    expect(explicitHarnessSelection('claude', { model: 'opus', effort: 'low', ultracode: true }, catalog)).toMatchObject({ effort: 'low', ultracode: true });
    expect(explicitHarnessSelection('claude', { model: 'opus', effort: 'max' }, catalog)).toMatchObject({ effort: 'max', ultracode: false });
    expect(explicitHarnessSelection('claude', { model: 'small', effort: 'low', ultracode: true }, catalog)).toMatchObject({ effort: 'low', ultracode: false });
  });
});
