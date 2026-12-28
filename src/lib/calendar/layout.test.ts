import { describe, expect, it } from 'vitest';
import { normalizeGoogleEvent } from './events';
import {
  FULL_DAY_BOUNDS,
  eventTitleLines,
  eventWindowOnDate,
  eventWordsMinutes,
  hourMarks,
  minutePct,
  packColumns,
  landingTopMinute,
  stripSegments,
  trackHeight,
  windowPct,
} from './layout';
import type { CalendarDay, CalendarEvent } from './types';

const DATE = '2026-07-20';
const WORKDAY = { start: '09:00', end: '18:00' };

function ev(id: string, start: string, end: string, extra: Record<string, unknown> = {}): CalendarEvent {
  return normalizeGoogleEvent({ id, summary: id, start, end, ...extra }, 'c1')!;
}

function day(events: CalendarEvent[]): CalendarDay {
  return {
    date: DATE,
    allDay: [],
    events,
    gaps: [],
    freeMinutes: 0,
    largestGapMinutes: 0,
    busyMinutes: 0, eventsComplete: true, complete: true,
  };
}

describe('fractional time math (no pixels in JS)', () => {
  const bounds = { startMinute: 540, endMinute: 1080 }; // 9:00-18:00
  it('minutePct maps a minute to its percentage of the track', () => {
    expect(minutePct(540, bounds)).toBe(0);
    expect(minutePct(810, bounds)).toBe(50);
    expect(minutePct(1080, bounds)).toBe(100);
  });
  it('windowPct maps an interval to top/height percentages', () => {
    expect(windowPct({ startMinute: 600, endMinute: 660 }, bounds)).toEqual({
      topPct: minutePct(600, bounds),
      heightPct: (60 / 540) * 100,
    });
  });
  it('hourMarks lists the whole hours in range', () => {
    expect(hourMarks({ startMinute: 540, endMinute: 720 })).toEqual([540, 600, 660, 720]);
  });
  it('trackHeight defers the actual length to the CSS hour variable', () => {
    expect(trackHeight(bounds)).toBe('calc(9 * var(--hour-h))');
  });
});

describe('landingTopMinute (worked backward from the reading)', () => {
  const at = (h: number, m = 0) => new Date(2026, 6, 20, h, m);
  const VIEW = 600; // a 10h visible window

  it('an empty morning anchors the top row at 7 AM', () => {
    expect(
      landingTopMinute({ days: [day([])], today: DATE, now: at(8), viewportMinutes: VIEW }),
    ).toBe(420);
  });

  it('an event before 7 AM pulls the top up with a little runway', () => {
    const d = day([ev('flight', `${DATE}T06:30:00`, `${DATE}T08:00:00`)]);
    expect(
      landingTopMinute({ days: [d], today: '2026-07-25', now: at(9), viewportMinutes: VIEW }),
    ).toBe(375); // 6:15
  });

  it('today slides down only when now + 2h lookahead no longer fits', () => {
    // 14:00 now, 10h window from 7 AM reaches 17:00 — 16:00 fits, stay anchored.
    expect(
      landingTopMinute({ days: [day([])], today: DATE, now: at(14), viewportMinutes: VIEW }),
    ).toBe(420);
    // 16:00 now needs 18:00 visible → top slides to 8:00.
    expect(
      landingTopMinute({ days: [day([])], today: DATE, now: at(16), viewportMinutes: VIEW }),
    ).toBe(480);
  });

  it('an early riser never has now above the frame', () => {
    expect(
      landingTopMinute({ days: [day([])], today: DATE, now: at(5, 40), viewportMinutes: VIEW }),
    ).toBe(310); // 5:10 — thirty minutes of past, not a 7 AM anchor hiding now
  });

  it('a browsed evening-only day frames its first event, not an empty 7 AM', () => {
    const d = day([ev('dinner', `${DATE}T19:00:00`, `${DATE}T21:00:00`)]);
    expect(
      landingTopMinute({ days: [d], today: '2026-07-25', now: at(9), viewportMinutes: 360 }),
    ).toBe(1080); // 18:00 — an hour of context above the 19:00 dinner
  });

  it('the frame clamps to the end of the day', () => {
    expect(
      landingTopMinute({ days: [day([])], today: DATE, now: at(23, 30), viewportMinutes: 360 }),
    ).toBe(1080); // 24:00 - 6h window
  });

  it('the viewport itself is always the full day', () => {
    expect(FULL_DAY_BOUNDS).toEqual({ startMinute: 0, endMinute: 1440 });
  });
});

describe('eventWindowOnDate', () => {
  it('clamps multi-day events to the day', () => {
    const e = ev('x', `${DATE}T22:00:00`, '2026-07-21T02:00:00');
    expect(eventWindowOnDate(e, DATE)).toEqual({ startMinute: 1320, endMinute: 1440 });
    expect(eventWindowOnDate(e, '2026-07-21')).toEqual({ startMinute: 0, endMinute: 120 });
  });
  it('returns null off-day', () => {
    const e = ev('x', `${DATE}T10:00:00`, `${DATE}T11:00:00`);
    expect(eventWindowOnDate(e, '2026-07-22')).toBeNull();
  });
});

describe('packColumns', () => {
  it('non-overlapping events each get a full-width column', () => {
    const packed = packColumns(
      [ev('a', `${DATE}T09:00:00`, `${DATE}T10:00:00`), ev('b', `${DATE}T10:00:00`, `${DATE}T11:00:00`)],
      DATE,
    );
    expect(packed.overflow).toEqual([]);
    expect(packed.placed.map((p) => [p.event.id, p.column, p.columns])).toEqual([
      ['a', 0, 1],
      ['b', 0, 1],
    ]);
  });

  it('two overlapping events split into two columns', () => {
    const packed = packColumns(
      [ev('a', `${DATE}T09:00:00`, `${DATE}T10:00:00`), ev('b', `${DATE}T09:30:00`, `${DATE}T10:30:00`)],
      DATE,
    );
    expect(packed.placed.map((p) => [p.event.id, p.column, p.columns])).toEqual([
      ['a', 0, 2],
      ['b', 1, 2],
    ]);
  });

  it('a fourth simultaneous event collapses into an overflow chip', () => {
    const packed = packColumns(
      [
        ev('a', `${DATE}T09:00:00`, `${DATE}T10:00:00`),
        ev('b', `${DATE}T09:00:00`, `${DATE}T10:00:00`),
        ev('c', `${DATE}T09:00:00`, `${DATE}T10:00:00`),
        ev('d', `${DATE}T09:15:00`, `${DATE}T10:00:00`),
      ],
      DATE,
    );
    expect(packed.placed).toHaveLength(2); // columns 0 and 1 stay visible
    expect(packed.placed.every((p) => p.columns === 3)).toBe(true);
    expect(packed.overflow).toHaveLength(1);
    expect(packed.overflow[0].events.map((e) => e.id).sort()).toEqual(['c', 'd']);
  });

  it('an event spreads across the columns free for its whole time', () => {
    // a holds column 0 all morning; b and c are short; d starts after both
    // ended, so it takes column 1 and spreads over the free column 2.
    const packed = packColumns(
      [
        ev('a', `${DATE}T09:00:00`, `${DATE}T12:00:00`),
        ev('b', `${DATE}T09:00:00`, `${DATE}T09:30:00`),
        ev('c', `${DATE}T09:00:00`, `${DATE}T09:15:00`),
        ev('d', `${DATE}T10:00:00`, `${DATE}T11:00:00`),
      ],
      DATE,
    );
    expect(packed.placed.map((p) => [p.event.id, p.column, p.columns, p.span])).toEqual([
      ['a', 0, 3, 1],
      ['b', 1, 3, 1],
      ['c', 2, 3, 1],
      ['d', 1, 3, 2],
    ]);
  });

  it('a long block after a brief crowd spreads over the columns the crowd left', () => {
    // Two 15-minute meetings beside a half-hour one make the cluster three
    // wide. The block that starts as they end takes column 1 and, with
    // column 2 free for all of its time, spreads over it too.
    const packed = packColumns(
      [
        ev('a', `${DATE}T09:00:00`, `${DATE}T09:15:00`),
        ev('b', `${DATE}T09:00:00`, `${DATE}T09:15:00`),
        ev('half', `${DATE}T09:00:00`, `${DATE}T09:30:00`),
        ev('block', `${DATE}T09:15:00`, `${DATE}T12:00:00`),
      ],
      DATE,
    );
    expect(packed.placed.find((p) => p.event.id === 'block')).toMatchObject({ column: 1, columns: 3, span: 2 });
    expect(packed.placed.find((p) => p.event.id === 'half')).toMatchObject({ column: 0, span: 1 });
  });

  it('never spreads into the column the +N chip holds', () => {
    const packed = packColumns(
      [
        ev('a', `${DATE}T09:00:00`, `${DATE}T10:00:00`),
        ev('b', `${DATE}T09:00:00`, `${DATE}T10:00:00`),
        ev('c', `${DATE}T09:00:00`, `${DATE}T10:00:00`),
        ev('d', `${DATE}T09:15:00`, `${DATE}T10:00:00`),
      ],
      DATE,
    );
    // c and d fold into the chip, which keeps column 2 from 9:00 to 10:00.
    expect(packed.placed.map((p) => [p.event.id, p.column, p.span])).toEqual([
      ['a', 0, 1],
      ['b', 1, 1],
    ]);
  });

  it('a later separate cluster resets column packing', () => {
    const packed = packColumns(
      [
        ev('a', `${DATE}T09:00:00`, `${DATE}T10:00:00`),
        ev('b', `${DATE}T09:00:00`, `${DATE}T10:00:00`),
        ev('c', `${DATE}T14:00:00`, `${DATE}T15:00:00`),
      ],
      DATE,
    );
    const c = packed.placed.find((p) => p.event.id === 'c')!;
    expect([c.column, c.columns]).toEqual([0, 1]);
  });
});

describe('packColumns drawing a later meeting over an earlier one', () => {
  // The week grid's hour (2.75rem): an hour-long card's title and time fill its top 45 minutes.
  const WEEK = 2.75;
  const at = (events: CalendarEvent[]) => packColumns(events, DATE, WEEK);
  const find = (packed: ReturnType<typeof at>, id: string) => packed.placed.find((p) => p.event.id === id)!;

  it('knows how far down a card its words reach', () => {
    expect(eventWordsMinutes(180, WEEK)).toBeCloseTo(45);
    expect(eventWordsMinutes(30, WEEK)).toBeCloseTo(20.45, 1);
  });

  it('draws a meeting an hour into a long block over it, a step in, at full width', () => {
    const packed = at([ev('block', `${DATE}T09:00:00`, `${DATE}T12:00:00`), ev('meet', `${DATE}T10:00:00`, `${DATE}T11:00:00`)]);
    expect(find(packed, 'block')).toMatchObject({ column: 0, columns: 1, span: 1, depth: 0, coveredFrom: 10 * 60 });
    expect(find(packed, 'meet')).toMatchObject({ column: 0, columns: 1, span: 1, depth: 1, coveredFrom: null });
  });

  it('only ever covers a card below its words', () => {
    // Wherever nesting is allowed, the part left in view holds the covered
    // card's words: a title line and its time, or a short card's one line.
    for (let minutes = 15; minutes <= 600; minutes += 5) {
      const words = eventWordsMinutes(minutes, WEEK);
      const twoLines = eventTitleLines(minutes, WEEK) > 0;
      const shownLines = eventTitleLines(Math.ceil(words), WEEK, { covered: true });
      if (twoLines) expect(shownLines, `${minutes} minutes`).toBeGreaterThanOrEqual(1);
    }
  });

  it('keeps meetings that start together side by side, so neither title is covered', () => {
    const packed = at([ev('a', `${DATE}T09:00:00`, `${DATE}T12:00:00`), ev('b', `${DATE}T09:00:00`, `${DATE}T09:30:00`)]);
    expect(packed.placed.map((p) => [p.event.id, p.column, p.columns, p.depth])).toEqual([
      ['a', 0, 2, 0],
      ['b', 1, 2, 0],
    ]);
  });

  it('keeps a meeting beside a block when it would start over the block\'s words', () => {
    const packed = at([ev('block', `${DATE}T09:00:00`, `${DATE}T12:00:00`), ev('early', `${DATE}T09:30:00`, `${DATE}T10:00:00`)]);
    expect(find(packed, 'early')).toMatchObject({ column: 1, columns: 2, depth: 0 });
  });

  it('nests a step deeper inside a meeting that is itself drawn over a block', () => {
    const packed = at([
      ev('school', `${DATE}T08:00:00`, `${DATE}T15:00:00`),
      ev('blocked', `${DATE}T09:00:00`, `${DATE}T12:00:00`),
      ev('sync', `${DATE}T10:00:00`, `${DATE}T11:00:00`),
    ]);
    expect(packed.placed.map((p) => [p.event.id, p.column, p.depth])).toEqual([
      ['school', 0, 0],
      ['blocked', 0, 1],
      ['sync', 0, 2],
    ]);
  });

  it('draws a meeting over the block it happens during, never over a neighbor', () => {
    // In Day, Blocked sits in the middle column. The meetings inside it go in
    // its column a step in, so its bar stays in view down to noon, and
    // spread only into the column that is empty for their time.
    const DAY = 3;
    const packed = packColumns(
      [
        ev('eng', `${DATE}T08:00:00`, `${DATE}T08:30:00`),
        ev('medium', `${DATE}T08:20:00`, `${DATE}T09:20:00`),
        ev('blocked', `${DATE}T09:00:00`, `${DATE}T12:00:00`),
        ev('bounce', `${DATE}T09:00:00`, `${DATE}T09:15:00`),
        ev('insider', `${DATE}T10:00:00`, `${DATE}T11:15:00`),
      ],
      DATE,
      DAY,
    );
    const blocked = find(packed, 'blocked');
    const insider = find(packed, 'insider');
    expect(insider).toMatchObject({ column: blocked.column, depth: blocked.depth + 1 });
    expect(insider.column + insider.span).toBe(3);
    expect(blocked.coveredFrom).toBe(10 * 60);
  });

  it('lets a meeting drawn over a narrow block spread across the free columns', () => {
    // The crowded Wednesday morning: Blocked is a third wide because of the
    // meetings beside its start, and the later meetings inside it no longer are.
    const packed = at([
      ev('eng', `${DATE}T08:00:00`, `${DATE}T08:30:00`),
      ev('medium', `${DATE}T08:20:00`, `${DATE}T09:20:00`),
      ev('blocked', `${DATE}T09:00:00`, `${DATE}T12:00:00`),
      ev('bounce', `${DATE}T09:00:00`, `${DATE}T09:15:00`),
      ev('insider', `${DATE}T10:00:00`, `${DATE}T11:15:00`),
      ev('emails', `${DATE}T11:15:00`, `${DATE}T12:15:00`),
    ]);
    expect(find(packed, 'blocked')).toMatchObject({ column: 0, columns: 3, span: 1, depth: 0 });
    expect(find(packed, 'insider')).toMatchObject({ column: 0, span: 3, depth: 1 });
    expect(find(packed, 'emails')).toMatchObject({ column: 0, span: 3, depth: 1 });
    expect(find(packed, 'bounce')).toMatchObject({ column: 2, depth: 0 });
    // Drawn after what it covers, so it lands on top.
    const order = packed.placed.map((p) => p.event.id);
    expect(order.indexOf('insider')).toBeGreaterThan(order.indexOf('blocked'));
  });
});

describe('stripSegments', () => {
  it('renders busy events as percentage segments, skipping non-busy ones', () => {
    const d = day([
      ev('meet', `${DATE}T09:00:00`, `${DATE}T10:00:00`),
      ev('declined', `${DATE}T11:00:00`, `${DATE}T12:00:00`, { responseStatus: 'declined' }),
    ]);
    const segments = stripSegments(d, WORKDAY);
    expect(segments).toHaveLength(1);
    expect(segments[0].label).toBe('meet');
    expect(segments[0].startPct).toBeCloseTo(0);
    expect(segments[0].widthPct).toBeCloseTo((60 / 540) * 100);
  });

  it('clamps events spilling past workday edges and flags them', () => {
    const d = day([ev('early', `${DATE}T08:00:00`, `${DATE}T09:30:00`)]);
    const [seg] = stripSegments(d, WORKDAY);
    expect(seg.startPct).toBe(0);
    expect(seg.clamped).toBe(true);
  });
});

describe('packWindows (meetings and work together)', () => {
  it('packs any items into columns and folds a wide cluster into +N', async () => {
    const { packWindows } = await import('./layout');
    const w = (s: number, e: number) => ({ startMinute: s, endMinute: e });
    const packed = packWindows([
      { item: 'a', window: w(0, 60) },
      { item: 'b', window: w(30, 90) },
      { item: 'c', window: w(40, 50) },
      { item: 'd', window: w(45, 55) },
      { item: 'e', window: w(200, 230) },
    ]);
    expect(packed.placed.map((p) => [p.item, p.column, p.columns])).toEqual([
      ['a', 0, 3],
      ['b', 1, 3],
      ['e', 0, 1],
    ]);
    expect(packed.overflow).toEqual([{ startMinute: 40, endMinute: 55, items: ['c', 'd'] }]);
  });

  it('turns instants into a minute window on a local day, clamped', async () => {
    const { instantWindowOnDate } = await import('./layout');
    const at = (h: number, m = 0) => new Date(2026, 9, 1, h, m).toISOString();
    expect(instantWindowOnDate(at(9, 30), at(10, 15), '2026-10-01')).toEqual({ startMinute: 570, endMinute: 615 });
    // Started the evening before: clamped to midnight.
    expect(instantWindowOnDate(new Date(2026, 8, 30, 23).toISOString(), at(1), '2026-10-01')).toEqual({ startMinute: 0, endMinute: 60 });
    expect(instantWindowOnDate(at(9), at(9), '2026-10-01')).toBeNull();
  });
});
