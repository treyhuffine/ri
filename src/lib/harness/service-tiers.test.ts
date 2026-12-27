import { describe, expect, it } from 'vitest';
import { assertServiceTier, serviceTierForModel, serviceTierOptions } from './service-tiers';
import type { ModelOption } from './options';

const model: ModelOption = {
  id: 'gpt-test', label: 'Test model', defaultServiceTier: 'priority',
  serviceTiers: [
    { id: 'default', name: 'Standard', availability: 'available' },
    { id: 'priority', name: 'Fast', availability: 'unknown' },
    { id: 'ultrafast', name: 'Ultrafast', availability: 'unavailable', reason: 'Disabled by the provider' },
    { id: 'future-speed', name: 'Future speed', availability: 'unknown' },
  ],
};

describe('model speed choices', () => {
  it('offers only provider metadata, retaining unknown entitlement and future tiers', () => {
    expect(serviceTierOptions({ id: 'opus', label: 'Opus' })).toEqual([]);
    expect(serviceTierOptions(model)).toMatchObject([
      { id: 'default', label: 'Normal', disabled: false },
      { id: 'priority', label: 'Fast', disabled: false },
      { id: 'ultrafast', disabled: true, hint: 'Disabled by the provider' },
      { id: 'future-speed', label: 'Future speed', disabled: false },
    ]);
  });

  it('never chooses a paid catalog default without an explicit preference', () => {
    expect(serviceTierForModel('codex', model)).toBe('default');
    expect(serviceTierForModel('codex', model, 'fast')).toBe('priority');
    expect(serviceTierForModel('codex', model, 'future-speed')).toBe('future-speed');
    expect(serviceTierForModel('codex', model, 'ultrafast')).toBe('default');
  });

  it('never refuses Normal, even for a model whose speeds are unknown', () => {
    expect(() => assertServiceTier('claude', { id: 'opus', label: 'Opus' }, 'default')).not.toThrow();
    expect(() => assertServiceTier('opencode', null, 'default')).not.toThrow();
  });

  it('keeps the speed asked for on a model nothing is known about, on a harness with speeds', () => {
    const unknown: ModelOption = { id: 'claude-opus-exact', label: 'claude-opus-exact' };
    for (const model of [unknown, null]) {
      expect(() => assertServiceTier('claude', model, 'fast')).not.toThrow();
      expect(serviceTierForModel('claude', model, 'fast')).toBe('fast');
      expect(serviceTierForModel('claude', model, 'default')).toBe('default');
      // Asking for nothing still never turns one on.
      expect(serviceTierForModel('claude', model)).toBeNull();
      expect(() => assertServiceTier('opencode', model, 'fast')).toThrow('does not offer Fast speed');
      expect(serviceTierForModel('opencode', model, 'fast')).toBeNull();
    }
    // One the harness lists as having none beyond Normal is known.
    expect(() => assertServiceTier('codex', { ...unknown, serviceTiers: model.serviceTiers!.slice(0, 1) }, 'priority')).toThrow('does not offer');
  });

  it('rejects unsupported or explicitly disabled selections without inventing entitlement', () => {
    expect(() => assertServiceTier('codex', model, 'priority')).not.toThrow();
    expect(() => assertServiceTier('codex', model, 'fast')).not.toThrow();
    expect(() => assertServiceTier('codex', model, 'ultrafast')).toThrow('Disabled by the provider');
    expect(() => assertServiceTier('codex', model, 'unknown')).toThrow('does not offer');
    expect(() => assertServiceTier('codex', null, null)).not.toThrow();
  });
});
