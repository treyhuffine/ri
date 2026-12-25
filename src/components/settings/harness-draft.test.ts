import { describe, expect, it } from 'vitest';
import type { ModelOption } from '@/lib/harness/options';
import { harnessServerSnapshot, reconcileHarnessPaneDraft, type HarnessPaneDraft } from './harness-draft';

const CATALOG: ModelOption[] = [
  { id: 'gemini-4-neon', label: 'Gemini 4 Neon', supportedEfforts: ['low', 'medium', 'high', 'xhigh'] },
  { id: 'gemini-4-hydrogen', label: 'Gemini 4 Hydrogen', supportedEfforts: ['low', 'medium', 'high'] },
  { id: 'gemini-pro-orchestrator-neon', label: 'Orchestrator (Neon)' },
];

describe('reconcileHarnessPaneDraft', () => {
  const preMigration: HarnessPaneDraft = {
    enabled: ['gemini-4-hydrogen-high', 'gemini-pro-orchestrator-neon'],
    defaultModel: 'gemini-4-hydrogen-high',
    defaultVariant: null,
    defaultEffort: null,
    defaultServiceTier: null,
    defaultUltracode: false,
  };

  const migratedServer: HarnessPaneDraft = {
    enabled: ['gemini-4-hydrogen', 'gemini-pro-orchestrator-neon'],
    defaultModel: 'gemini-4-hydrogen',
    defaultVariant: null,
    defaultEffort: 'high',
    defaultServiceTier: null,
    defaultUltracode: false,
  };

  it('adopts the migrated server snapshot when the draft has not been edited', () => {
    expect(reconcileHarnessPaneDraft('antigravity', preMigration, migratedServer, CATALOG, false))
      .toEqual(migratedServer);
  });

  it('preserves user edits while replacing retired legacy Antigravity ids when catalog arrives', () => {
    const edited: HarnessPaneDraft = {
      ...preMigration,
      enabled: [...preMigration.enabled, 'gemini-4-neon'],
    };
    expect(reconcileHarnessPaneDraft('antigravity', edited, migratedServer, CATALOG, true)).toEqual({
      enabled: ['gemini-4-hydrogen', 'gemini-pro-orchestrator-neon', 'gemini-4-neon'],
      defaultModel: 'gemini-4-hydrogen',
      defaultVariant: null,
      defaultEffort: 'high',
      defaultServiceTier: null,
      defaultUltracode: false,
    });
  });

  it('clears stale effort if an edited draft targets a non-effort model like Orchestrator', () => {
    const edited: HarnessPaneDraft = {
      enabled: ['gemini-pro-orchestrator-neon'],
      defaultModel: 'gemini-pro-orchestrator-neon',
      defaultVariant: null,
      defaultEffort: 'medium',
      defaultServiceTier: null,
      defaultUltracode: false,
    };
    expect(reconcileHarnessPaneDraft('antigravity', edited, migratedServer, CATALOG, true)).toEqual({
      enabled: ['gemini-pro-orchestrator-neon'],
      defaultModel: 'gemini-pro-orchestrator-neon',
      defaultVariant: null,
      defaultEffort: null,
      defaultServiceTier: null,
      defaultUltracode: false,
    });
  });

  it('preserves explicit nulls from migrated catalog data instead of falling back to stale effort', () => {
    const staleHarnessSettings = {
      enabledModels: ['gemini-pro-orchestrator-neon'],
      defaultModel: 'gemini-pro-orchestrator-neon',
      defaultVariant: null,
      defaultEffort: 'medium' as const,
      defaultServiceTier: null,
      defaultUltracode: false,
    };
    const migratedCatalog = {
      enabledModelIds: ['gemini-pro-orchestrator-neon'],
      defaultModel: 'gemini-pro-orchestrator-neon',
      defaultVariant: null,
      defaultEffort: null,
      defaultServiceTier: null,
      defaultUltracode: false,
    };
    expect(harnessServerSnapshot(undefined, staleHarnessSettings).defaultEffort).toBe('medium');
    expect(harnessServerSnapshot(migratedCatalog, staleHarnessSettings).defaultEffort).toBeNull();
  });
});
