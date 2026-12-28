import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { ChatGoal } from '@/lib/goals/goal';
import { GoalStrip, goalStanding } from './goal-strip';

const NOW = Date.parse('2026-12-25T10:00:00.000Z');
const ago = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();
const goal = (more: Partial<ChatGoal> = {}): ChatGoal => ({
  objective: 'Every page loads in a second', typed: null, status: 'active', reason: null, blockedReason: null, startedAt: ago(64), statusAt: ago(64), activeMs: 0, ...more,
});
const standing = (more: Partial<ChatGoal> = {}, working = true, resumesAt: string | null = null) => goalStanding(goal(more), { working, now: NOW, resumesAt });

describe('goalStanding', () => {
  it('says how long it has worked and what the last check found missing', () => {
    expect(standing()).toEqual({ short: 'Goal · 1h 4m', line: 'Working for 1h 4m.', tone: 'working', action: 'pause' });
    expect(standing({ reason: 'Two pages are slow.' }).line).toBe('Working for 1h 4m. Not met yet: Two pages are slow.');
    expect(standing({ statusAt: ago(0) })).toMatchObject({ short: 'Goal', line: 'Working.' });
  });

  it('offers Resume wherever it stopped short', () => {
    expect(standing({}, false)).toMatchObject({ line: 'The agent stopped before it was met.', action: 'resume', tone: 'warning' });
    expect(standing({ status: 'paused', activeMs: 12 * 60_000 }, false)).toMatchObject({ line: 'Paused after 12m.', action: 'resume' });
    expect(standing({ status: 'blocked', blockedReason: 'needs_input', reason: 'Which service?' }, false)).toMatchObject({ line: 'Needs you to go on. Which service?', action: 'resume' });
  });

  it('says when a usage limit lets it go on', () => {
    const limited = { status: 'blocked', blockedReason: 'usage_limit' } as const;
    expect(standing(limited, false).line).toBe('Stopped by a usage limit.');
    const resumesAt = new Date(NOW + 30 * 60_000).toISOString();
    expect(standing(limited, false, resumesAt).line).toMatch(/^Waiting for the usage limit\. It goes on today at .+\.$/);
    // Claude Code doesn't say a limit stopped the goal: it's still on, with nobody working.
    expect(standing({}, false, resumesAt)).toMatchObject({ short: 'Goal waiting', line: expect.stringContaining('Waiting for the usage limit.'), action: 'resume' });
    expect(standing({}, true, resumesAt)).toMatchObject({ action: 'pause' });
    expect(standing({ status: 'paused' }, false, resumesAt)).toMatchObject({ short: 'Goal paused' });
  });

  it('has nothing left to do once it is met', () => {
    expect(standing({ status: 'met', activeMs: 90 * 60_000, reason: 'All 14 pages load in time.' }, false))
      .toEqual({ short: 'Goal met', line: 'Met in 1h 30m. All 14 pages load in time.', tone: 'success', action: null });
  });

  it('keeps to the copy rules', () => {
    for (const { short, line } of [standing(), standing({}, false), standing({ status: 'met' }), standing({ status: 'paused' }), standing({ status: 'blocked' })]) expect(short + line).not.toMatch(/[—;]/);
  });
});

describe('GoalStrip', () => {
  const handlers = { onPause: vi.fn(), onResume: vi.fn(), onEdit: vi.fn(), onClear: vi.fn() };
  const render = (value: ChatGoal | null, more: Partial<Parameters<typeof GoalStrip>[0]> = {}) => renderToStaticMarkup(<GoalStrip goal={value} working {...handlers} {...more} />);

  it('shows the goal in the words the person used, with its controls', () => {
    const html = render(goal({ typed: 'finish [[task:t1]] with [[skill:review]]' }));
    expect(html).toContain('finish @task with /review');
    expect(html).toContain('aria-label="Pause the goal"');
    expect(html).toContain('aria-label="Edit goal"');
    expect(html).toContain('aria-label="Clear goal"');
  });

  it('draws nothing without a goal, or for one the person cleared', () => {
    expect(render(null)).toBe('');
    expect(render(goal({ status: 'cleared' }))).toBe('');
  });

  it('offers only Dismiss on a met goal', () => {
    const html = render(goal({ status: 'met' }));
    expect(html).toContain('aria-label="Dismiss goal"');
    expect(html).not.toContain('Edit goal');
    expect(html).not.toContain('the goal"');
  });

  it('leaves Pause out where the chat cannot be stopped', () => {
    expect(render(goal(), { onPause: undefined })).not.toContain('Pause the goal');
  });

  it('is one pill on a phone', () => {
    const html = render(goal({ status: 'paused' }), { presentation: 'pill' });
    expect(html).toContain('Goal paused');
    expect(html).not.toContain('Every page loads');
  });
});
