import { describe, expect, it } from 'vitest';
import { KNOWN_HARNESS_IDS } from '@/lib/harness/registry';
import { planInstructions } from './plan-instructions';

describe('planInstructions', () => {
  it('names the plan tool of each harness Ri gets plans from', () => {
    expect(planInstructions('claude')).toContain('select:TaskCreate,TaskUpdate');
    expect(planInstructions('codex')).toContain('`update_plan`');
    expect(planInstructions('opencode')).toContain('`todowrite`');
  });

  it('asks nothing of a harness with no plan to show', () => {
    expect(KNOWN_HARNESS_IDS.filter((id) => !planInstructions(id))).toEqual(['cursor', 'antigravity']);
  });

  it('keeps Claude\'s checklist apart from the person\'s tasks', () => {
    expect(planInstructions('claude')).toContain('separate from the person\'s tasks');
  });
});
