import { describe, expect, it } from 'vitest';
import { decodePlan, isPlanRow, planIsOpen, planProgress, visiblePlan, type PlanSnapshot } from './plan';

const steps = (under: number, titles = ['Find it', 'Fix it', 'Review it', 'Hand it over']) =>
  titles.map((title, i) => ({ id: String(i + 1), title, activeTitle: null, status: (i < under ? 'completed' : i === under ? 'in_progress' : 'pending') as 'completed' | 'in_progress' | 'pending' }));
const snapshot = (at: string, under: number): PlanSnapshot => ({ at, steps: steps(under), explanation: null });

describe('decodePlan', () => {
  it('reads the whole agentex event and the trimmed DTO alike', () => {
    const event = { type: 'plan', steps: steps(1), explanation: 'Found the cause', providerType: 'claude' };
    expect(decodePlan(event)).toEqual({ steps: steps(1), explanation: 'Found the cause' });
    expect(decodePlan({ steps: steps(1), explanation: null })).toEqual({ steps: steps(1), explanation: null });
  });

  it('drops untitled steps and reads an unknown status as pending', () => {
    expect(decodePlan({ steps: [{ id: '1', status: 'pending' }, { id: '2', title: 'Keep', status: 'weird' }] }))
      .toEqual({ steps: [{ id: '2', title: 'Keep', activeTitle: null, status: 'pending' }], explanation: null });
  });

  it('is null for anything that holds no plan', () => {
    expect(decodePlan(null)).toBeNull();
    expect(decodePlan({ type: 'background_task' })).toBeNull();
    expect(isPlanRow({ source: 'system', content: 'plan' })).toBe(true);
    expect(isPlanRow({ source: 'system', content: 'background_task' })).toBe(false);
  });
});

describe('visiblePlan', () => {
  const step = (id: string, title: string, status: 'pending' | 'in_progress' | 'completed' | 'cancelled') => ({ id, title, activeTitle: null, status });
  const latest = (id: string, list: ReturnType<typeof step>[]) => ({ id, at: '2026-12-08T10:00:00Z', steps: list, explanation: null });
  const firstWork = [step('1', 'Find it', 'completed'), step('2', 'Fix it', 'completed'), step('3', 'Hand it over', 'completed')];

  it('is the latest checklist while no work has finished', () => {
    expect(visiblePlan(latest('p1', steps(1)), null)?.steps).toEqual(steps(1));
    expect(visiblePlan(null, null)).toBeNull();
  });

  it('is nothing once finished work closed the latest checklist, forgotten steps included', () => {
    const forgotten = [...firstWork.slice(0, 2), step('3', 'Hand it over', 'in_progress')];
    expect(visiblePlan(latest('p1', forgotten), { id: 'p1', steps: forgotten })).toBeNull();
  });

  it("drops Claude's earlier steps from new work's checklist, which its session-long list carries along", () => {
    const next = [...firstWork, step('4', 'Update the docs', 'in_progress')];
    expect(visiblePlan(latest('p2', next), { id: 'p1', steps: firstWork })?.steps).toEqual([step('4', 'Update the docs', 'in_progress')]);
  });

  it('keeps an earlier step the new work changed, and leaves a forgotten one behind', () => {
    const closed = [step('1', 'Find it', 'completed'), step('2', 'Hand it over', 'in_progress')];
    expect(visiblePlan(latest('p2', [...closed, step('3', 'Rename it', 'pending')]), { id: 'p1', steps: closed })?.steps)
      .toEqual([step('3', 'Rename it', 'pending')]);
    expect(visiblePlan(latest('p3', [closed[0]!, step('2', 'Hand it over', 'completed'), step('3', 'Rename it', 'in_progress')]), { id: 'p1', steps: closed })?.steps)
      .toEqual([step('2', 'Hand it over', 'completed'), step('3', 'Rename it', 'in_progress')]);
  });

  it("shows a fresh list whole: Codex and OpenCode write one, numbered by position", () => {
    const fresh = [step('1', 'Read the report', 'in_progress'), step('2', 'Fix the parser', 'pending')];
    expect(visiblePlan(latest('p2', fresh), { id: 'p1', steps: firstWork })?.steps).toEqual(fresh);
  });

  it('is nothing when the new version holds only what finished work left', () => {
    expect(visiblePlan(latest('p2', firstWork), { id: 'p1', steps: firstWork })).toBeNull();
  });
});

describe('planIsOpen and planProgress', () => {
  it('is open while a step is to do or under way', () => {
    expect(planIsOpen(snapshot('t', 2))).toBe(true);
    expect(planIsOpen({ steps: steps(4) })).toBe(false);
    expect(planIsOpen(null)).toBe(false);
  });

  it('counts the steps the plan still has', () => {
    expect(planProgress(steps(0).slice(0, 1))).toBe('0 of 1 step done');
    expect(planProgress(steps(2))).toBe('2 of 4 steps done');
    expect(planProgress([...steps(1), { id: '5', title: 'Dropped', activeTitle: null, status: 'cancelled' }])).toBe('1 of 4 steps done');
  });
});
