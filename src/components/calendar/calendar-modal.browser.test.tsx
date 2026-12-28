/** Real calendar views and loading states, with bounded synthetic range data. */
import path from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { calendarBrowserFixture } from '@/test/fixtures/calendar-browser-fixture';
import { testTimeouts } from '@/test/fixtures/browser-timeouts';

let fixture: Awaited<ReturnType<typeof calendarBrowserFixture>>;
beforeAll(async () => {
  fixture = await calendarBrowserFixture();
}, 120_000);
afterAll(async () => {
  await fixture?.close();
});
for (const theme of ['light', 'dark'])
  for (const width of [360, 900]) {
    it(`remembers the tab but opens on Week after a reload (${width}px, ${theme})`, async () => {
      const page = await fixture.browser.newPage({
        viewport: { width, height: 844 },
        hasTouch: width === 360,
      });
      testTimeouts(page, 3000);
      try {
        await page.goto(`${fixture.url}/?theme=${theme}`);
        await page.getByRole('dialog').waitFor();
        const refresh = page.getByRole('button', { name: 'Refresh calendar' });
        expect(await refresh.evaluate((el) => el.getBoundingClientRect().width)).toBe(28);
        expect(await refresh.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe('rgba(0, 0, 0, 0)');
        const show = page.getByRole('tablist', { name: 'Show' });
        const calendar = show.getByRole('tab', { name: 'Calendar', exact: true }),
          list = show.getByRole('tab', { name: 'List', exact: true });
        await calendar.waitFor();
        await page.keyboard.press('Tab');
        await calendar.focus();
        await calendar.press('ArrowRight');
        await expect.poll(() => list.getAttribute('aria-selected')).toBe('true');
        const panel = page.getByRole('tabpanel');
        expect(await list.getAttribute('aria-controls')).toBe(await panel.getAttribute('id'));
        expect(await panel.getAttribute('aria-labelledby')).toBe(await list.getAttribute('id'));
        expect(await panel.innerText()).toContain('Calendar fixture meeting');
        expect(await list.evaluate((el) => getComputedStyle(el).outlineOffset)).toBe('-2px');
        await list.press('End');
        await expect
          .poll(() => show.getByRole('tab', { name: 'Report' }).getAttribute('aria-selected'))
          .toBe('true');
        expect(await page.evaluate(() => localStorage.getItem('ri.calendar.weekMode'))).toBe('report');
        const day = page
          .getByRole('group', { name: 'View' })
          .getByRole('button', { name: 'Day', exact: true });
        await day.click();
        expect(await day.getAttribute('aria-pressed')).toBe('true');
        await page.reload();
        await page.getByRole('dialog').waitFor();
        expect(await show.getByRole('tab', { name: 'Report' }).getAttribute('aria-selected')).toBe('true');
        expect(await day.getAttribute('aria-pressed')).toBe('false');
        expect(await page.getByRole('button', { name: 'Week', exact: true }).getAttribute('aria-pressed')).toBe('true');
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
        const close = await page.getByRole('button', { name: 'Close calendar' }).boundingBox();
        expect(close!.x + close!.width).toBeLessThanOrEqual(width);
      } finally {
        await page.close();
      }
    });
  }

it('ignores a previously saved Day view and reopens on Week after switching to Day', async () => {
  const page = await fixture.browser.newPage();
  try {
    await page.addInitScript(() => localStorage.setItem('ri.calendar.view', 'day'));
    await page.goto(fixture.url);
    const week = page.getByRole('button', { name: 'Week', exact: true });
    await expect.poll(() => week.getAttribute('aria-pressed')).toBe('true');
    await page.getByRole('button', { name: 'Day', exact: true }).click();
    expect(await page.getByRole('tabpanel').getByText('9 AM', { exact: true }).count()).toBe(1);
    await page.getByRole('button', { name: 'Close calendar' }).click();
    await page.getByRole('dialog').waitFor({ state: 'hidden' });
    await page.getByRole('button', { name: 'Open calendar', exact: true }).click();
    await expect.poll(() => week.getAttribute('aria-pressed')).toBe('true');
    expect(await page.getByRole('tabpanel').getByText('Calendar fixture meeting', { exact: true }).count()).toBe(1);
  } finally {
    await page.close();
  }
});

it('honors a link that explicitly opens a particular day', async () => {
  const page = await fixture.browser.newPage();
  try {
    await page.goto(`${fixture.url}/?view=day`);
    const day = page.getByRole('button', { name: 'Day', exact: true });
    await expect.poll(() => day.getAttribute('aria-pressed')).toBe('true');
    expect(await page.locator('[data-slot="calendar-date"]').innerText()).toContain('Oct 5');
    expect(await page.getByRole('tabpanel').getByText('Calendar fixture meeting', { exact: true }).count()).toBe(1);
  } finally {
    await page.close();
  }
});

for (const theme of ['light', 'dark']) {
  it(`shows real dates and hours before events arrive (${theme})`, async () => {
    const page = await fixture.browser.newPage({ viewport: { width: 1440, height: 860 } });
    try {
      await page.clock.install({ time: new Date(2026, 9, 5, 8, 51) });
      await page.goto(`${fixture.url}/?theme=${theme}&state=loading`);
      const panel = page.getByRole('tabpanel');
      const busy = panel.locator('[aria-busy]');
      await expect.poll(() => busy.getAttribute('aria-busy')).toBe('true');
      expect(await panel.locator('[data-slot="calendar-events-loading"]').count()).toBe(7);
      expect(await panel.getByRole('button', { name: /Oct \d+/ }).count()).toBe(7);
      expect(await panel.getByText('7 AM', { exact: true }).isVisible()).toBe(true);
      expect(await panel.getByText('11 PM', { exact: true }).count()).toBe(1);
      expect(await panel.getByRole('button', { name: 'Calendar fixture deadline' }).isVisible()).toBe(true);
      expect(await panel.innerText()).not.toContain(' open');
      expect(await panel.locator('[data-slot="skeleton"]').count()).toBe(0);
      if (process.env.CALENDAR_SHOTS) {
        await page.getByRole('dialog').screenshot({ animations: 'disabled', path: path.join(process.env.CALENDAR_SHOTS, `loading-week-${theme}.png`) });
      }

      await page.evaluate(() => window.dispatchEvent(new CustomEvent('calendar-test-state', { detail: 'ready' })));
      await expect.poll(() => busy.getAttribute('aria-busy')).toBe('false');
      expect(await panel.locator('[data-slot="calendar-events-loading"]').count()).toBe(0);
      expect(await panel.getByText('Calendar fixture meeting', { exact: true }).isVisible()).toBe(true);
      expect(await panel.getByRole('button', { name: /Oct \d+/ }).count()).toBe(7);
      expect(await panel.innerText()).toContain('9h open');
    } finally {
      await page.close();
    }
  });
}

it('keeps dates while changing views during loading, and never claims an empty day', async () => {
  const page = await fixture.browser.newPage({ viewport: { width: 900, height: 844 } });
  try {
    await page.clock.install({ time: new Date(2026, 9, 5, 8, 51) });
    await page.goto(`${fixture.url}/?state=loading`);
    const panel = page.getByRole('tabpanel');
    await page.getByRole('tab', { name: 'List', exact: true }).click();
    expect(await panel.getByRole('button', { name: /Oct \d+/ }).count()).toBe(7);
    expect(await panel.getByText('Loading events', { exact: true }).count()).toBe(7);
    expect(await panel.innerText()).not.toContain(' open');

    await panel.getByRole('button', { name: 'Mon, Oct 5' }).click();
    expect(await page.locator('[data-slot="calendar-date"]').innerText()).toContain('Oct 5');
    expect(await panel.getByText('Loading events', { exact: true }).count()).toBe(1);
    expect(await panel.innerText()).not.toContain('Nothing booked');
    expect(await panel.getByRole('button', { name: 'Calendar fixture deadline' }).isVisible()).toBe(true);
    await page.getByRole('tab', { name: 'Calendar', exact: true }).click();
    expect(await panel.getByText('Loading events', { exact: true }).count()).toBe(1);
    expect(await panel.getByText('7 AM', { exact: true }).isVisible()).toBe(true);

    await page.evaluate(() => window.dispatchEvent(new CustomEvent('calendar-test-state', { detail: 'ready' })));
    await expect.poll(() => panel.locator('[aria-busy]').getAttribute('aria-busy')).toBe('false');
    expect(await panel.getByText('Calendar fixture meeting', { exact: true }).isVisible()).toBe(true);
  } finally {
    await page.close();
  }
});

it('shows the day grid and loading indicator at phone width', async () => {
  const page = await fixture.browser.newPage({ viewport: { width: 360, height: 844 } });
  try {
    await page.goto(`${fixture.url}/?state=loading&view=day&theme=dark`);
    const panel = page.getByRole('tabpanel');
    await panel.getByText('Loading events', { exact: true }).waitFor();
    expect(await page.locator('[data-slot="calendar-date"]').innerText()).toContain('Oct 5');
    expect(await panel.getByText('7 AM', { exact: true }).isVisible()).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(360);
    if (process.env.CALENDAR_SHOTS) {
      await page.getByRole('dialog').screenshot({ animations: 'disabled', path: path.join(process.env.CALENDAR_SHOTS, 'loading-day-phone-dark.png') });
    }
  } finally {
    await page.close();
  }
});

for (const failure of ['provider-error', 'transport-error']) {
  it(`ends loading with a useful error when the calendar fails (${failure})`, async () => {
    const page = await fixture.browser.newPage();
    try {
      await page.goto(`${fixture.url}/?state=loading`);
      const panel = page.getByRole('tabpanel');
      await panel.getByText('Loading events', { exact: true }).first().waitFor();
      await page.evaluate((detail) => window.dispatchEvent(new CustomEvent('calendar-test-state', { detail })), failure);
      await panel.getByText(/Could not update your calendar/).waitFor();
      expect(await panel.getByText('Loading events', { exact: true }).count()).toBe(0);
    } finally {
      await page.close();
    }
  });
}

it('keeps known events visible in Calendar and List while checking for more', async () => {
  const page = await fixture.browser.newPage({ viewport: { width: 1440, height: 860 } });
  try {
    await page.clock.install({ time: new Date(2026, 9, 5, 8, 51) });
    await page.goto(`${fixture.url}/?state=checking&theme=dark`);
    const panel = page.getByRole('tabpanel');
    const event = panel.getByText('Calendar fixture meeting', { exact: true });
    await event.waitFor();
    expect(await panel.locator('[aria-busy]').getAttribute('aria-busy')).toBe('true');
    expect(await panel.getByText('Loading events', { exact: true }).count()).toBe(7);
    if (process.env.CALENDAR_SHOTS) {
      await page.getByRole('dialog').screenshot({ animations: 'disabled', path: path.join(process.env.CALENDAR_SHOTS, 'known-events-week-dark.png') });
    }
    await page.getByRole('tab', { name: 'List', exact: true }).click();
    expect(await event.isVisible()).toBe(true);
    await panel.getByRole('button', { name: 'Mon, Oct 5' }).click();
    expect(await event.isVisible()).toBe(true);
    expect(await page.getByRole('button', { name: 'Refresh calendar' }).getAttribute('aria-busy')).toBe('true');
    await page.getByRole('tab', { name: 'Calendar', exact: true }).click();
    expect(await event.isVisible()).toBe(true);

    await page.evaluate(() => window.dispatchEvent(new CustomEvent('calendar-test-state', { detail: 'ready-more' })));
    await expect.poll(() => panel.locator('[aria-busy]').getAttribute('aria-busy')).toBe('false');
    expect(await event.isVisible()).toBe(true);
    expect(await panel.getByText('Newly fetched meeting', { exact: true }).isVisible()).toBe(true);
  } finally {
    await page.close();
  }
});

it('warms neighboring weeks after the current week arrives', async () => {
  const page = await fixture.browser.newPage();
  try {
    await page.clock.install({ time: new Date(2026, 9, 5, 8, 51) });
    await page.goto(`${fixture.url}/?state=loading`);
    await page.getByRole('tabpanel').getByText('Loading events', { exact: true }).first().waitFor();
    const prefetches = () => page.evaluate(() => window.calendarTest.requests.slice(1).map(({start,days})=>[start,days]));
    expect(await prefetches()).toEqual([]);
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('calendar-test-state', { detail: 'ready' })));
    await expect.poll(prefetches).toEqual([['2026-09-28', 7], ['2026-10-12', 7]]);
    await page.getByRole('button', { name: 'Next week', exact: true }).click();
    expect(await page.locator('[data-slot="calendar-date"]').innerText()).toContain('Oct 12');
    const dates = page.getByRole('tabpanel').getByRole('button', { name: /Oct \d+/ });
    expect(await dates.first().getAttribute('aria-label')).toBe('Mon, Oct 12');
    await expect.poll(prefetches).toContainEqual(['2026-10-19', 7]);
  } finally {
    await page.close();
  }
});

it('uses a newer cancellation in an existing Day cache and reacts while mounted', async () => {
  const page = await fixture.browser.newPage();
  try {
    await page.clock.install({ time: new Date(2026, 9, 5, 8, 51) });
    await page.goto(`${fixture.url}/?state=held&view=day`);
    await page.getByRole('dialog').waitFor();
    await page.evaluate(() => {
      const t = window.calendarTest;
      t.seed('2026-10-05', 1, t.range('2026-10-05', 1, [t.meeting('2026-10-05', 'Cancelled meeting')], 30_000));
    });
    const event = page.getByRole('tabpanel').getByText('Cancelled meeting', { exact: true });
    await event.waitFor();
    await page.evaluate(() => window.calendarTest.seed('2026-10-05', 7, window.calendarTest.range('2026-10-05', 7)));
    await expect.poll(() => event.count()).toBe(0);
    await page.getByRole('button', { name: 'Week', exact: true }).click();
    expect(await event.count()).toBe(0);
    await page.getByRole('button', { name: 'Day', exact: true }).click();
    expect(await event.count()).toBe(0);
  } finally { await page.close(); }
});

it('shows Day events arriving while the Week request is still pending', async () => {
  const page = await fixture.browser.newPage();
  try {
    await page.clock.install({ time: new Date(2026, 9, 5, 8, 51) });
    await page.goto(`${fixture.url}/?state=held`);
    await page.getByRole('tabpanel').getByText('Loading events', { exact: true }).first().waitFor();
    await page.evaluate(() => {
      const t = window.calendarTest;
      t.seed('2026-10-05', 1, t.range('2026-10-05', 1, [t.meeting('2026-10-05', 'Arrived from Day')]));
    });
    await page.getByRole('tabpanel').getByText('Arrived from Day', { exact: true }).waitFor();
    expect(await page.evaluate(() => window.calendarTest.pending.some((read) => read.start === '2026-10-05' && read.days === 7))).toBe(true);
  } finally { await page.close(); }
});

it('preserves known events through partial reads and never calls incomplete days free', async () => {
  const page = await fixture.browser.newPage();
  try {
    await page.clock.install({ time: new Date(2026, 9, 5, 8, 51) });
    await page.goto(`${fixture.url}/?state=held`);
    await page.getByRole('dialog').waitFor();
    await page.evaluate(() => {
      const t = window.calendarTest;
      t.seed('2026-10-05', 7, t.range('2026-10-05', 7, [t.meeting('2026-10-05', 'Known meeting')], 3000));
    });
    await page.getByText('Known meeting', { exact: true }).waitFor();
    await page.evaluate(() => {
      const t = window.calendarTest, partial = t.range('2026-10-05', 7);
      partial.status = 'degraded';partial.days.forEach((day) => { day.complete = false; day.eventsComplete = false; });
      partial.coverage.calendars.forEach((read) => { read.status = 'partial'; });
      t.resolve('2026-10-05', 7, partial);
    });
    const panel = page.getByRole('tabpanel');
    await panel.getByText(/Some calendars could not be read/).waitFor();
    expect(await panel.getByText('Known meeting', { exact: true }).isVisible()).toBe(true);
    expect(await panel.getByText('Availability unknown', { exact: true }).count()).toBe(7);
    expect(await panel.innerText()).not.toMatch(/\d+h open/);
    await page.getByRole('tab', { name: 'List', exact: true }).click();
    expect(await panel.innerText()).not.toMatch(/\d+h open/);
    await panel.getByRole('button', { name: 'Tue, Oct 6' }).click();
    expect(await panel.getByText('Nothing booked.', { exact: true }).count()).toBe(0);
    expect(await panel.getByText('Availability unknown', { exact: true }).count()).toBe(1);
    expect(await page.evaluate(() => window.calendarTest.requests.filter((read) => read.start === '2026-10-06' && read.days === 1).length)).toBe(1);
  } finally { await page.close(); }
});

for (const surface of ['modal', 'panel']) for (const failure of ['transport', 'provider']) {
  it(`keeps known events with a visible ${failure} failure on the ${surface}`, async () => {
    const page = await fixture.browser.newPage({ viewport: { width: 360, height: 844 } });
    try {
      await page.clock.install({ time: new Date(2026, 9, 5, 8, 51) });
      await page.goto(`${fixture.url}/?state=held&view=day${surface === 'panel' ? '&panel=1' : ''}`);
      await page.getByText('Loading events', { exact: true }).waitFor();
      await page.evaluate(() => {
        const t = window.calendarTest;
        t.seed('2026-10-05', 1, t.range('2026-10-05', 1, [t.meeting('2026-10-05', 'Known meeting')], 3000));
      });
      await page.getByText('Known meeting', { exact: true }).waitFor();
      await page.evaluate((failure) => {
        const t = window.calendarTest;
        if (failure === 'transport') t.fail('2026-10-05', 1);
        else {
          const failed = t.range('2026-10-05', 1); failed.status = 'error';
          failed.coverage.calendars.forEach((read) => { read.status = 'error'; read.events = []; });
          t.resolve('2026-10-05', 1, failed);
        }
      }, failure);
      await page.getByText(/Could not update your calendar/).waitFor();
      expect(await page.getByText('Known meeting', { exact: true }).isVisible()).toBe(true);
      expect(await page.getByText('Nothing booked.', { exact: true }).count()).toBe(0);
      expect(await page.getByText('7 AM', { exact: true }).count()).toBe(1);
      if (process.env.CALENDAR_SHOTS && surface === 'panel' && failure === 'transport') {
        await page.screenshot({ animations: 'disabled', path: path.join(process.env.CALENDAR_SHOTS, 'phone-known-events-failure.png') });
      }
      await page.evaluate(() => { window.calendarTest.mode = 'ready-more'; });
      await page.getByRole('button', { name: 'Refresh calendar', exact: true }).click();
      await page.getByText('Newly fetched meeting', { exact: true }).waitFor();
      expect(await page.getByText(/Could not update your calendar/).count()).toBe(0);
    } finally { await page.close(); }
  });
}

for (const surface of ['modal', 'panel']) {
  it(`refreshes only the visible range after five minutes on the ${surface}`, async () => {
    const page = await fixture.browser.newPage();
    try {
      await page.clock.install({ time: new Date(2026, 9, 5, 8, 51) });
      await page.goto(`${fixture.url}/?${surface === 'panel' ? 'panel=1' : ''}`);
      const count = () => page.evaluate(() => window.calendarTest.requests.length);
      await expect.poll(count).toBeGreaterThanOrEqual(3);
      const before = await count();
      await page.clock.fastForward(300_001);
      await expect.poll(count).toBe(before + 1);
      const requests = await page.evaluate(() => window.calendarTest.requests);
      expect(requests.at(-1)?.start).toBe('2026-10-05');
      // Day can subscribe to the original Week response already warmed for its Week button.
      expect(surface === 'modal' ? [7] : [1, 7]).toContain(requests.at(-1)?.days);
    } finally { await page.close(); }
  });
}

for (const view of ['week', 'day']) {
  it(`preserves manual scroll when ${view} events arrive`, async () => {
    const page = await fixture.browser.newPage({ viewport: { width: 900, height: 600 } });
    try {
      await page.clock.install({ time: new Date(2026, 9, 5, 8, 51) });
      await page.goto(`${fixture.url}/?state=held${view === 'day' ? '&view=day' : ''}`);
      const scroll = page.locator('[data-slot="calendar-time-scroll"]');
      await scroll.waitFor();
      const before = await scroll.evaluate((element) => element.scrollTop);
      await scroll.hover();await page.mouse.wheel(0, 350);
      await expect.poll(() => scroll.evaluate((element) => element.scrollTop)).toBeGreaterThan(before + 150);
      const manual = await scroll.evaluate((element) => element.scrollTop);
      await page.evaluate((days) => {
        const t = window.calendarTest;
        t.resolve('2026-10-05', days, t.range('2026-10-05', days, [t.meeting('2026-10-05', 'Early meeting', { start: '2026-10-05T05:00:00', end: '2026-10-05T06:00:00' })]));
      }, view === 'day' ? 1 : 7);
      await page.getByRole('tabpanel').locator('[aria-busy="false"]').waitFor();
      expect(await scroll.evaluate((element) => element.scrollTop)).toBeCloseTo(manual, 0);
    } finally { await page.close(); }
  });
}

it('brings the first known early event into view before the full Week arrives', async () => {
  const page = await fixture.browser.newPage({ viewport: { width: 900, height: 600 } });
  try {
    await page.clock.install({ time: new Date(2026, 9, 5, 8, 51) });
    await page.goto(`${fixture.url}/?state=held`);
    const scroll = page.locator('[data-slot="calendar-time-scroll"]');
    await scroll.waitFor();
    const before = await scroll.evaluate((element) => element.scrollTop);
    await page.evaluate(() => {
      const t = window.calendarTest;
      t.seed('2026-10-05', 1, t.range('2026-10-05', 1, [t.meeting('2026-10-05', 'First early event', { start: '2026-10-05T05:00:00', end: '2026-10-05T06:00:00' })]));
    });
    await expect.poll(() => scroll.evaluate((element) => element.scrollTop)).toBeLessThan(before - 40);
    const eventBox = await page.getByText('First early event', { exact: true }).boundingBox();
    const scrollBox = await scroll.boundingBox();
    expect(eventBox!.y).toBeGreaterThanOrEqual(scrollBox!.y);
    expect(eventBox!.y).toBeLessThan(scrollBox!.y + scrollBox!.height);
    expect(await page.evaluate(() => window.calendarTest.pending.some((read) => read.days === 7))).toBe(true);
  } finally { await page.close(); }
});

it('does not display, copy or save a previous Report under the new dates', async () => {
  const page = await fixture.browser.newPage();
  try {
    await page.clock.install({ time: new Date(2026, 9, 5, 8, 51) });
    await page.goto(`${fixture.url}/?work=held`);
    await page.getByRole('dialog').waitFor();
    await page.evaluate(() => window.calendarTest.seedWork('2026-10-05', 7, window.calendarTest.workRange('2026-10-05', 7)));
    await page.getByRole('tab', { name: 'Report', exact: true }).click();
    const panel = page.getByRole('tabpanel');
    await panel.getByText('Report for 2026-10-05', { exact: true }).waitFor();
    await panel.getByRole('button', { name: 'Save as note', exact: true }).click();
    await page.getByRole('button', { name: 'Next week', exact: true }).click();
    expect(await page.locator('[data-slot="calendar-date"]').innerText()).toContain('Oct 12');
    expect(await panel.getByText('Report for 2026-10-05', { exact: true }).count()).toBe(0);
    expect(await panel.getByRole('button', { name: 'Save as note', exact: true }).count()).toBe(0);
    expect(await panel.getByRole('button', { name: 'Copy', exact: true }).count()).toBe(0);
    await panel.getByText('Loading agent work', { exact: true }).waitFor();
    await page.evaluate(() => window.calendarTest.resolveWork('2026-10-12', 7));
    await panel.getByText('Report for 2026-10-12', { exact: true }).waitFor();
    await panel.getByRole('button', { name: 'Save as note', exact: true }).click();
    expect(await page.evaluate(() => window.calendarTest.saves)).toEqual([{ start: '2026-10-05', days: 7 }, { start: '2026-10-12', days: 7 }]);
  } finally { await page.close(); }
});

it('warms neighboring event ranges only when Calendar or List is being used', async () => {
  const page = await fixture.browser.newPage();
  try {
    await page.clock.install({ time: new Date(2026, 9, 5, 8, 51) });
    await page.addInitScript(() => localStorage.setItem('ri.calendar.weekMode', 'report'));
    await page.goto(fixture.url);
    await page.getByRole('tabpanel').getByText('Report for 2026-10-05', { exact: true }).waitFor();
    await expect.poll(() => page.evaluate(() => window.calendarTest.requests.length)).toBe(1);
    await page.getByRole('tab', { name: 'Calendar', exact: true }).click();
    await expect.poll(() => page.evaluate(() => window.calendarTest.requests.length)).toBe(3);
  } finally { await page.close(); }
});

it('stops Week loading and shows a failure when only Monday has cached events', async () => {
  const page = await fixture.browser.newPage({ viewport: { width: 900, height: 844 } });
  try {
    await page.clock.install({ time: new Date(2026, 9, 5, 8, 51) });
    await page.goto(`${fixture.url}/?state=held`);
    await page.getByText('Loading events', { exact: true }).first().waitFor();
    await page.evaluate(() => {
      const t = window.calendarTest;
      t.seed('2026-10-05', 1, t.range('2026-10-05', 1, [t.meeting('2026-10-05', 'Known Monday')]));
      t.fail('2026-10-05', 7);
    });
    await page.getByText(/Could not update your calendar/).waitFor();
    expect(await page.getByText('Loading events', { exact: true }).count()).toBe(0);
    expect(await page.getByText('Known Monday', { exact: true }).isVisible()).toBe(true);
    expect(await page.getByText('Availability unknown', { exact: true }).count()).toBe(6);
    expect(await page.getByRole('button', { name: 'Refresh calendar' }).getAttribute('aria-busy')).toBe('false');
    if (process.env.CALENDAR_SHOTS) await page.screenshot({ animations: 'disabled', path: path.join(process.env.CALENDAR_SHOTS, 'week-failed-with-known-monday.png') });
  } finally { await page.close(); }
});

it('preloads only adjacent dates on a phone and keeps a two-day event available on both', async () => {
  const page = await fixture.browser.newPage({ viewport: { width: 360, height: 844 } });
  try {
    await page.clock.install({ time: new Date(2026, 9, 7, 8, 51) });
    await page.goto(`${fixture.url}/?state=held&panel=1`);
    await page.getByText('Loading events', { exact: true }).waitFor();
    expect(await page.getByRole('button', { name: 'Week', exact: true }).count()).toBe(0);
    const resolveDay = (date: string, age: number) => page.evaluate(({ date, age }) => {
      const t = window.calendarTest;
      const vacation = t.meeting('2026-10-07', 'Vacation', {
        allDay: true, start: '2026-10-07', end: '2026-10-09', countsAsBusy: false,
      });
      t.resolve(date, 1, t.range(date, 1, [vacation], age));
    }, { date, age });
    await resolveDay('2026-10-07', 5000);
    const requests = () => page.evaluate(() => window.calendarTest.requests.map(r => [r.start, r.days]));
    await expect.poll(async () => (await requests()).length).toBeGreaterThanOrEqual(3);
    expect(await requests()).toEqual([['2026-10-07', 1], ['2026-10-06', 1], ['2026-10-08', 1]]);
    await resolveDay('2026-10-08', 0);
    await page.getByText('Vacation', { exact: true }).waitFor();
    expect(await page.getByText(/Availability is unknown/).count()).toBe(0);
    await page.getByRole('button', { name: 'Next day' }).click();
    await page.getByText('Thu, Oct 8', { exact: true }).waitFor();
    expect(await page.getByText('Vacation', { exact: true }).isVisible()).toBe(true);
    expect(await page.getByText('Loading events', { exact: true }).count()).toBe(0);
    await expect.poll(requests).toEqual([['2026-10-07', 1], ['2026-10-06', 1], ['2026-10-08', 1], ['2026-10-09', 1]]);
    if (process.env.CALENDAR_SHOTS) await page.screenshot({ animations: 'disabled', path: path.join(process.env.CALENDAR_SHOTS, 'phone-next-day.png') });
  } finally { await page.close(); }
});

it('keeps successful Day availability when the wider panel preloads Week and that request fails', async () => {
  const page = await fixture.browser.newPage({ viewport: { width: 900, height: 844 } });
  try {
    await page.clock.install({ time: new Date(2026, 9, 5, 8, 51) });
    await page.goto(`${fixture.url}/?state=held&panel=1&view=day`);
    await page.getByText('Loading events', { exact: true }).waitFor();
    await page.evaluate(() => {
      const t = window.calendarTest;
      t.resolve('2026-10-05', 1, t.range('2026-10-05', 1, [t.meeting('2026-10-05', 'Known Day')]));
    });
    await page.getByText('Known Day', { exact: true }).waitFor();
    await expect.poll(() => page.evaluate(() => window.calendarTest.pending.some((read) => read.days === 7))).toBe(true);
    await page.evaluate(() => window.calendarTest.fail('2026-10-05', 7));
    expect(await page.getByText(/Could not update your calendar/).count()).toBe(0);
    expect(await page.getByText('Availability unknown', { exact: true }).count()).toBe(0);
    expect(await page.getByText('Known Day', { exact: true }).isVisible()).toBe(true);
  } finally { await page.close(); }
});

it('shows a successful sibling calendar even when the account reports an aggregate error', async () => {
  const page = await fixture.browser.newPage();
  try {
    await page.clock.install({ time: new Date(2026, 9, 5, 8, 51) });
    await page.goto(`${fixture.url}/?state=held&view=day`);
    await page.getByText('Loading events', { exact: true }).waitFor();
    await page.evaluate(() => {
      const t = window.calendarTest;
      const result = t.range('2026-10-05', 1, [], 0, [t.read('primary', [], 'error'), t.read('second', [t.meeting('2026-10-05', 'Successfully received')])]);
      result.status = 'error';
      t.resolve('2026-10-05', 1, result);
    });
    await page.getByText('Successfully received', { exact: true }).waitFor();
    await page.getByText(/Could not update your calendar/).waitFor();
    expect(await page.getByText('Loading events', { exact: true }).count()).toBe(0);
  } finally { await page.close(); }
});

it('updates healthy cancellations during a Holidays outage while keeping free-time totals', async () => {
  const page = await fixture.browser.newPage({ viewport: { width: 900, height: 844 } });
  try {
    await page.clock.install({ time: new Date(2026, 9, 5, 8, 51) });
    await page.goto(`${fixture.url}/?state=held&theme=dark`);
    await page.getByRole('dialog').waitFor();
    await page.evaluate(() => {
      const t = window.calendarTest;
      t.seed('2026-10-05', 7, t.range('2026-10-05', 7, [], 5000, [
        t.read('primary', [t.meeting('2026-10-05', 'Cancelled meeting')]),
        t.read('Holidays', [t.meeting('2026-10-05', 'Known holiday')], 'complete', false),
      ]));
    });
    await page.getByText('Cancelled meeting', { exact: true }).waitFor();
    await page.evaluate(() => {
      const t = window.calendarTest;
      t.resolve('2026-10-05', 7, t.range('2026-10-05', 7, [], 0, [t.read('primary'), t.read('Holidays', [], 'error', false)]));
    });
    await page.getByText(/Some events may be missing/).waitFor();
    expect(await page.getByText('Cancelled meeting', { exact: true }).count()).toBe(0);
    expect(await page.getByText('Known holiday', { exact: true }).isVisible()).toBe(true);
    expect(await page.getByText('Availability unknown', { exact: true }).count()).toBe(0);
    expect(await page.getByText('9h open', { exact: true }).count()).toBe(7);
    if (process.env.CALENDAR_SHOTS) await page.screenshot({ animations: 'disabled', path: path.join(process.env.CALENDAR_SHOTS, 'holidays-outage-known-availability.png') });
  } finally { await page.close(); }
});

it('checks the requested Day after an incomplete Week and polls that Day five minutes later', async () => {
  const page = await fixture.browser.newPage();
  try {
    await page.clock.install({ time: new Date(2026, 9, 5, 8, 51) });
    await page.goto(`${fixture.url}/?state=held`);
    await page.getByText('Loading events', { exact: true }).first().waitFor();
    await page.evaluate(() => {
      const t = window.calendarTest;
      t.resolve('2026-10-05', 7, t.range('2026-10-05', 7, [], 0, [t.read('primary', [t.meeting('2026-10-05', 'Week evidence')], 'partial')]));
    });
    await page.getByText('Week evidence', { exact: true }).waitFor();
    await page.getByRole('group', { name: 'View' }).getByRole('button', { name: 'Day', exact: true }).click();
    await expect.poll(() => page.evaluate(() => window.calendarTest.pending.some((read) => read.start === '2026-10-05' && read.days === 1))).toBe(true);
    await page.evaluate(() => {
      const t = window.calendarTest;
      t.resolve('2026-10-05', 1, t.range('2026-10-05', 1, [t.meeting('2026-10-05', 'Complete Day')]));
    });
    await page.getByText('Complete Day', { exact: true }).waitFor();
    expect(await page.getByText('Week evidence', { exact: true }).count()).toBe(0);
    const count = () => page.evaluate(() => window.calendarTest.requests.filter((read) => read.start === '2026-10-05' && read.days === 1).length);
    expect(await count()).toBe(1);
    await page.clock.fastForward(300_001);
    await expect.poll(count).toBe(2);
    expect(await page.evaluate(() => window.calendarTest.requests.filter((read) => read.start === '2026-10-05' && read.days === 7).length)).toBe(1);
  } finally { await page.close(); }
});

for (const surface of ['modal', 'panel']) {
  it(`shows a manual Day refresh failure while borrowing Week data on the ${surface}`, async () => {
    const page = await fixture.browser.newPage({ viewport: { width: surface === 'panel' ? 360 : 900, height: 844 } });
    try {
      await page.clock.install({ time: new Date(2026, 9, 5, 8, 51) });
      await page.goto(`${fixture.url}/?state=held&view=day&theme=dark${surface === 'panel' ? '&panel=1' : ''}`);
      await page.getByText('Loading events', { exact: true }).waitFor();
      await page.evaluate(() => {
        const t = window.calendarTest;
        const week = t.range('2026-10-05', 7, [t.meeting('2026-10-05', 'Borrowed Week event')], 1000);
        t.seed('2026-10-05', 7, week);
        t.resolve('2026-10-05', 7, week);
      });
      await page.getByText('Borrowed Week event', { exact: true }).waitFor();
      const refresh = page.getByRole('button', { name: 'Refresh calendar', exact: true });
      await expect.poll(() => refresh.getAttribute('aria-busy')).toBe('false');
      await refresh.click();
      await expect.poll(() => page.evaluate(() => window.calendarTest.requests.some(read => read.start === '2026-10-05' && read.days === 1 && read.fresh === '1'))).toBe(true);
      expect(await refresh.getAttribute('aria-busy')).toBe('true');
      await page.evaluate(() => window.calendarTest.fail('2026-10-05', 1));
      await page.getByText(/Could not update your calendar/).waitFor();
      await expect.poll(() => refresh.getAttribute('aria-busy')).toBe('false');
      expect(await page.getByText('Borrowed Week event', { exact: true }).isVisible()).toBe(true);
      expect(await page.getByText('Loading events', { exact: true }).count()).toBe(0);
      if (process.env.CALENDAR_SHOTS) await page.screenshot({ animations: 'disabled', path: path.join(process.env.CALENDAR_SHOTS, `manual-day-refresh-failed-${surface}.png`) });
      await page.evaluate(() => { window.calendarTest.mode = 'ready-more'; });
      await refresh.click();
      await page.getByText('Newly fetched meeting', { exact: true }).waitFor();
      expect(await page.getByText(/Could not update your calendar/).count()).toBe(0);
    } finally { await page.close(); }
  });
}
