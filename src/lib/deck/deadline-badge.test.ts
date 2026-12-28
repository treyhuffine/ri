import { describe, expect, it } from 'vitest';
import type { DeadlineTask } from '@/db/types';
import {
  applyDeadlinePatch,
  deadlineBadge,
  deadlineBadgeSummary,
  hideCovers,
  isSnoozedPastToday,
  nextBadgeChange,
  parseDeadlineBadgeHide,
  untilLabel,
} from './deadline-badge';

// Tuesday, Dec 15 2026, 4:30 PM local.
const now = new Date(2026, 11, 15, 16, 30);

function task(id: string, daysUntil: number, extra: Partial<DeadlineTask> = {}): DeadlineTask {
  return {
    id, title: id, status: 'todo', areaId: null, parentId: null, hardDeadline: '2026-12-15',
    daysUntil, overdue: daysUntil < 0, dueToday: daysUntil === 0, blocked: false, blockedOn: null,
    resurfaceAfter: null, ...extra,
  };
}

const at = (hours: number) => new Date(now.getTime() + hours * 3_600_000).toISOString();

describe('deadlineBadge', () => {
  it('counts overdue and due today, never upcoming', () => {
    const badge = deadlineBadge([task('a', -3), task('b', -1), task('c', 0), task('d', 1)], null, now);
    expect(badge).toMatchObject({ count: 3, overdue: 2, dueToday: 1, tone: 'late', hidden: false });
    expect(deadlineBadgeSummary(badge)).toBe('2 overdue, 1 due today');
  });

  it('is amber when only due-today tasks count, and empty with nothing urgent', () => {
    expect(deadlineBadge([task('a', 0)], null, now)).toMatchObject({ count: 1, tone: 'today' });
    expect(deadlineBadge([task('a', 2)], null, now)).toMatchObject({ count: 0, tone: null, hidden: false });
    expect(deadlineBadge(undefined, null, now)).toMatchObject({ count: 0, tone: null });
  });

  it('leaves out tasks snoozed past today, and counts them again on the day they come back', () => {
    const rows = [task('late', -2, { resurfaceAfter: '2026-12-18' }), task('today', 0)];
    const badge = deadlineBadge(rows, null, now);
    expect(badge.counted.map((t) => t.id)).toEqual(['today']);
    expect(badge.snoozed.map((t) => t.id)).toEqual(['late']);
    expect(badge).toMatchObject({ count: 1, tone: 'today' });
    expect(isSnoozedPastToday({ resurfaceAfter: '2026-12-15' }, now)).toBe(false);
    expect(isSnoozedPastToday({ resurfaceAfter: '2026-12-16' }, now)).toBe(true);
    expect(isSnoozedPastToday({ resurfaceAfter: '2026-12-16T00:00:00.000Z' }, now)).toBe(true);
  });

  it('hides for the tasks it covered until it ends', () => {
    const rows = [task('a', -1), task('b', 0)];
    const hide = { until: at(1), taskIds: ['a', 'b'] };
    expect(deadlineBadge(rows, hide, now)).toMatchObject({ hidden: true, count: 0, tone: 'late' });
    expect(deadlineBadge(rows, hide, new Date(now.getTime() + 3_600_001))).toMatchObject({ hidden: false, count: 2 });
  });

  it('comes back at once when another task comes due, even before the hide ends', () => {
    const hide = { until: at(5), taskIds: ['a'] };
    expect(deadlineBadge([task('a', -1), task('new', 0)], hide, now)).toMatchObject({ hidden: false, count: 2 });
  });

  it('stays hidden when a covered task is finished or snoozed', () => {
    const hide = { until: at(5), taskIds: ['a', 'b'] };
    expect(deadlineBadge([task('a', -1)], hide, now).hidden).toBe(true);
    expect(deadlineBadge([task('a', -1), task('b', 0, { resurfaceAfter: '2026-12-20' })], hide, now).hidden).toBe(true);
    expect(hideCovers(hide, [], now)).toBe(false);
  });
});

describe('parseDeadlineBadgeHide', () => {
  it('reads a stored hide and refuses anything else', () => {
    expect(parseDeadlineBadgeHide(JSON.stringify({ until: at(1), taskIds: ['a'] }))).toEqual({ until: at(1), taskIds: ['a'] });
    for (const raw of [null, '', 'nope', '[]', '{"until":"soon","taskIds":[]}', JSON.stringify({ until: at(1), taskIds: [1] })]) {
      expect(parseDeadlineBadgeHide(raw)).toBeNull();
    }
  });
});

describe('nextBadgeChange', () => {
  it('wakes when the hide ends, or at local midnight, whichever is first', () => {
    expect(nextBadgeChange({ until: at(1), taskIds: [] }, now).toISOString()).toBe(at(1));
    expect(nextBadgeChange(null, now)).toEqual(new Date(2026, 11, 16));
    expect(nextBadgeChange({ until: at(48), taskIds: [] }, now)).toEqual(new Date(2026, 11, 16));
    expect(nextBadgeChange({ until: at(-1), taskIds: [] }, now)).toEqual(new Date(2026, 11, 16));
  });
});

describe('untilLabel', () => {
  it.each([
    [new Date(2026, 11, 15, 17, 30), 'Until 5:30 PM today', 'Until 5:30 PM'],
    [new Date(2026, 11, 15, 18, 0), 'Until 6:00 PM today', 'Until 6 PM'],
    [new Date(2026, 11, 16), 'Until tomorrow', 'Until tomorrow'],
    [new Date(2026, 11, 16, 9, 0), 'Until tomorrow at 9:00 AM', 'Until tomorrow 9 AM'],
    [new Date(2026, 11, 18), 'Until Fri, Dec 18', 'Until Fri'],
    [new Date(2026, 11, 21, 9, 0), 'Until Mon, Dec 21 at 9:00 AM', 'Until Mon'],
    [new Date(2026, 11, 28), 'Until Mon, Dec 28', 'Until Dec 28'],
  ])('says when %s ends', (when, long, short) => {
    expect(untilLabel(when, now)).toBe(long);
    expect(untilLabel(when, now, { short: true })).toBe(short);
  });
});

describe('applyDeadlinePatch', () => {
  const rows = [task('a', -3, { hardDeadline: '2026-12-12' }), task('b', 0, { hardDeadline: '2026-12-15' }), task('c', 2, { hardDeadline: '2026-12-17' })];

  it('moves a deadline to its new distance and place', () => {
    const next = applyDeadlinePatch(rows, 'a', { hardDeadline: '2026-12-16' }, now);
    expect(next.map((t) => t.id)).toEqual(['b', 'a', 'c']);
    expect(next[1]).toMatchObject({ hardDeadline: '2026-12-16', daysUntil: 1, overdue: false, dueToday: false });
    expect(rows[0].daysUntil).toBe(-3);
  });

  it('drops a deadline that is cleared or moved past the window', () => {
    expect(applyDeadlinePatch(rows, 'b', { hardDeadline: null }, now).map((t) => t.id)).toEqual(['a', 'c']);
    expect(applyDeadlinePatch(rows, 'b', { hardDeadline: '2027-01-30' }, now).map((t) => t.id)).toEqual(['a', 'c']);
  });

  it('records a snooze and keeps the order', () => {
    const next = applyDeadlinePatch(rows, 'a', { resurfaceAfter: '2026-12-18' }, now);
    expect(next.map((t) => [t.id, t.resurfaceAfter])).toEqual([['a', '2026-12-18'], ['b', null], ['c', null]]);
    expect(applyDeadlinePatch(next, 'a', { resurfaceAfter: null }, now)[0].resurfaceAfter).toBeNull();
  });
});
