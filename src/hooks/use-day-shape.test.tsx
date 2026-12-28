import { act, createElement, useEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { notifyManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { parseHTML } from 'linkedom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { addDaysLocal } from '@/lib/calendar/dates';
import { cachedCalendarRange, retainCalendarRead } from '@/lib/calendar/cached-range';
import type { CalendarRangeResult } from '@/lib/calendar/types';
import { calendarMeeting as meeting, calendarRange as range, calendarRead as read } from '@/test/fixtures/calendar-data';
import { useDayShape, usePrefetchDayShape, useRefreshDayShape } from './use-day-shape';
import { useSourceMutations } from './use-integration-sources';

const server = vi.hoisted(() => ({ query: vi.fn(), setCalendarUse: vi.fn() }));
vi.mock('@/lib/trpc/client', () => ({
  trpc: { integrationSources: { pathKey: () => [['integrationSources']] } },
  trpcClient: {
    calendar: { list: { query: server.query } },
    integrationSources: { setCalendarUse: { mutate: server.setCalendarUse } },
  },
}));

const MONDAY = '2026-10-05';
let client: QueryClient;
let root: Root;
let latest: ReturnType<typeof useDayShape>;
let prefetch: ReturnType<typeof usePrefetchDayShape>;
let refresh: ReturnType<typeof useRefreshDayShape>;

function Harness({ start, days }: { start: string; days: number }) {
  const result = useDayShape(start, days);
  const warm = usePrefetchDayShape();
  const update = useRefreshDayShape();
  useEffect(() => { latest = result; prefetch = warm; refresh = update; }, [result, warm, update]);
  return null;
}

const render = (start: string, days: number) => act(async () => {
  root.render(createElement(QueryClientProvider, { client }, createElement(Harness, { start, days })));
});

beforeEach(() => {
  notifyManager.setScheduler(queueMicrotask);
  const { window, document } = parseHTML('<!doctype html><html><body></body></html>');
  vi.stubGlobal('window', window);
  vi.stubGlobal('document', document);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  root = createRoot(document.createElement('div'));
  server.query.mockReset();
  server.setCalendarUse.mockReset();
});

afterEach(async () => {
  await act(async () => root.unmount());
  client.clear();
  notifyManager.setScheduler((cb) => setTimeout(cb, 0));
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('shows a stale week immediately while checking for changed and additional events', async () => {
  const old = range(MONDAY, 7, [meeting(MONDAY, 'Known meeting'), meeting(MONDAY, 'Cancelled meeting')], 90_000);
  client.setQueryData(['calendar', MONDAY, 7], old, { updatedAt: Date.now() - 90_000 });
  let finish!: (result: CalendarRangeResult) => void;
  server.query.mockReturnValue(new Promise<CalendarRangeResult>((resolve) => { finish = resolve; }));
  await render(MONDAY, 7);
  expect(latest.data?.days[0].events.map((e) => e.title)).toEqual(['Known meeting', 'Cancelled meeting']);
  expect(latest.isFetching).toBe(true);
  expect(latest.isPending).toBe(false);

  await act(async () => finish(range(MONDAY, 7, [meeting(MONDAY, 'Known meeting'), meeting(MONDAY, 'New meeting')])));
  await vi.waitFor(() => expect(latest.isFetching).toBe(false));
  expect(latest.data?.days[0].events.map((e) => e.title)).toEqual(['Known meeting', 'New meeting']);
});

it('opens a day from a fresh cached week without waiting for another request', async () => {
  const tuesday = addDaysLocal(MONDAY, 1);
  const updatedAt = Date.now() - 20_000;
  client.setQueryData(['calendar', MONDAY, 7], range(MONDAY, 7, [meeting(tuesday, 'Tuesday meeting')], 20_000), { updatedAt });
  await render(tuesday, 1);
  expect(latest.data?.days.map((d) => d.date)).toEqual([tuesday]);
  expect(latest.data?.days[0].events[0].title).toBe('Tuesday meeting');
  expect(latest.isFetching).toBe(false);
  expect(server.query).not.toHaveBeenCalled();
  expect(client.getQueryState(['calendar', tuesday, 1])).toBeUndefined();
  expect(client.getQueryState(['calendar', MONDAY, 7])?.dataUpdatedAt).toBe(updatedAt);
});

it('shows known dates from a partial week while fetching the rest, without caching unknown days as read', async () => {
  const thursday = addDaysLocal(MONDAY, 3);
  client.setQueryData(['calendar', thursday, 1], range(thursday, 1, [meeting(thursday, 'Known Thursday')]));
  let finish!: (result: CalendarRangeResult) => void;
  server.query.mockReturnValue(new Promise<CalendarRangeResult>((resolve) => { finish = resolve; }));
  await render(MONDAY, 7);
  expect(latest.isPlaceholderData).toBe(true);
  expect(latest.isFetching).toBe(true);
  expect(latest.data?.days.map((d) => d.date)).toEqual(Array.from({ length: 7 }, (_, i) => addDaysLocal(MONDAY, i)));
  expect(latest.data?.days[3].events[0].title).toBe('Known Thursday');
  expect(latest.data?.days[0].complete).toBe(false);
  expect(client.getQueryData(['calendar', MONDAY, 7])).toBeUndefined();

  await act(async () => finish(range(MONDAY, 7, [meeting(MONDAY, 'Monday meeting'), meeting(thursday, 'Known Thursday')])));
  await vi.waitFor(() => expect(latest.isPlaceholderData).toBe(false));
  expect(latest.data?.days[0].events[0].title).toBe('Monday meeting');
});

it('changes to the requested week immediately instead of keeping events from the previous dates', async () => {
  client.setQueryData(['calendar', MONDAY, 7], range(MONDAY, 7, [meeting(MONDAY, 'Previous week')]));
  server.query.mockReturnValue(new Promise(() => {}));
  await render(MONDAY, 7);
  expect(latest.data?.days[0].events[0].title).toBe('Previous week');
  await render(addDaysLocal(MONDAY, 7), 7);
  expect(latest.data).toBeUndefined();
  expect(latest.isPending).toBe(true);
});

it('refreshes a day derived from an old week without making the old read look fresh', async () => {
  const updatedAt = Date.now() - 90_000;
  client.setQueryData(['calendar', MONDAY, 7], range(MONDAY, 7, [meeting(MONDAY, 'Known meeting')], 90_000), { updatedAt });
  server.query.mockReturnValue(new Promise(() => {}));
  await render(MONDAY, 1);
  expect(latest.data?.days[0].events[0].title).toBe('Known meeting');
  expect(latest.isFetching).toBe(true);
  expect(server.query).toHaveBeenCalledWith({ query: expect.objectContaining({ start: MONDAY, days: '1' }) });
  expect(client.getQueryState(['calendar', MONDAY, 7])?.dataUpdatedAt).toBe(updatedAt);
});

it('uses the newest snapshot of a date, including an event deletion', () => {
  client.setQueryData(['calendar', MONDAY, 7], range(MONDAY, 7, [meeting(MONDAY, 'Removed meeting')], 30_000));
  client.setQueryData(['calendar', MONDAY, 1], range(MONDAY, 1));
  const known = cachedCalendarRange(client, MONDAY, 7)!;
  expect(known.coversRange).toBe(true);
  expect(known.result!.days[0].events).toEqual([]);
  expect(known.result!.days).toHaveLength(7);
});

it('does not seed a newly fresh query from a range invalidated by Refresh', async () => {
  client.setQueryData(['calendar', MONDAY, 7], range(MONDAY, 7));
  await client.invalidateQueries({ queryKey: ['calendar'], refetchType: 'none' });
  server.query.mockReturnValue(new Promise(() => {}));
  await render(MONDAY, 1);
  expect(latest.data?.days[0].date).toBe(MONDAY);
  expect(latest.isFetching).toBe(true);
});

it('warms a day from its already fresh week without another provider read', async () => {
  const tuesday = addDaysLocal(MONDAY, 1);
  client.setQueryData(['calendar', MONDAY, 7], range(MONDAY, 7, [meeting(tuesday, 'Tuesday meeting')]));
  await render(MONDAY, 7);
  await act(async () => prefetch(tuesday, 1));
  expect(client.getQueryData(['calendar', tuesday, 1])).toBeUndefined();
  expect(client.getQueryData<CalendarRangeResult>(['calendar', MONDAY, 7])?.days[1].events[0].title).toBe('Tuesday meeting');
  expect(server.query).not.toHaveBeenCalled();
});

it('uses a newer Week cancellation even when the older Day entry is still fresh', async () => {
  client.setQueryData(['calendar', MONDAY, 1], range(MONDAY, 1, [meeting(MONDAY, 'Cancelled meeting')], 30_000));
  client.setQueryData(['calendar', MONDAY, 7], range(MONDAY, 7));
  await render(MONDAY, 1);
  expect(latest.data?.days[0].events).toEqual([]);
  expect(server.query).not.toHaveBeenCalled();
  // Raw responses remain unchanged. Neither view renders directly from this older entry.
  expect(client.getQueryData<CalendarRangeResult>(['calendar', MONDAY, 1])?.days[0].events[0].title).toBe('Cancelled meeting');
});

it('updates a still-loading Week as soon as a Day response becomes available', async () => {
  server.query.mockReturnValue(new Promise(() => {}));
  await render(MONDAY, 7);
  expect(latest.data).toBeUndefined();
  await act(async () => client.setQueryData(['calendar', MONDAY, 1], range(MONDAY, 1, [meeting(MONDAY, 'Now known')])));
  expect(latest.data?.days[0].events[0].title).toBe('Now known');
  expect(latest.isPlaceholderData).toBe(true);
  expect(latest.isFetching).toBe(true);
});

it('keeps an incomplete read visibly uncertain even when it is fresh', async () => {
  const partial = range(MONDAY, 7);
  partial.status = 'degraded';
  for (const day of partial.days) { day.complete = false; day.eventsComplete = false; }
  partial.coverage.calendars.forEach((source) => { source.status = 'partial'; });
  client.setQueryData(['calendar', MONDAY, 7], partial);
  server.query.mockReturnValue(new Promise(() => {}));
  await render(MONDAY, 1);
  expect(latest.data?.days[0]).toMatchObject({ complete: false, freeMinutes: 0, gaps: [] });
  expect(latest.data?.status).toBe('degraded');
  expect(latest.isFetching).toBe(true);
  expect(server.query).toHaveBeenCalledWith({ query: expect.objectContaining({ start: MONDAY, days: '1' }) });
});

it('preserves original complete evidence across partial refreshes without treating omissions as cancellations', async () => {
  const original = range(MONDAY, 7, [meeting(MONDAY, 'Known meeting')], 3000);
  server.query.mockResolvedValueOnce(original);
  await render(MONDAY, 7);
  await vi.waitFor(() => expect(latest.isFetching).toBe(false));
  const partial = range(MONDAY, 7, [meeting(MONDAY, 'New meeting')], 1000);
  partial.status = 'degraded';
  partial.days.forEach((day) => { day.complete = false; day.eventsComplete = false; });
  partial.coverage.calendars.forEach((source) => { source.status = 'partial'; });
  server.query.mockResolvedValueOnce(partial);
  await act(async () => { await latest.refetch(); });
  expect(latest.data?.days[0].events.map((event) => event.title)).toEqual(['Known meeting', 'New meeting']);
  expect(latest.data?.days[0].complete).toBe(false);
  expect(client.getQueryData(['calendar', MONDAY, 7])).toEqual(partial);
  expect(client.getQueryData(['calendar', 'read', MONDAY, 7, original.asOf])).toEqual(original);
  expect(client.getQueryData(['calendar', 'read', MONDAY, 7, partial.asOf])).toEqual(partial);
});

it('does not resurrect an older cancellation during a later partial read', async () => {
  const old = range(MONDAY, 7, [meeting(MONDAY, 'Cancelled meeting')], 30_000);
  retainCalendarRead(client, MONDAY, 7, old);
  const cancelled = range(MONDAY, 7, [], 10_000);
  retainCalendarRead(client, MONDAY, 7, cancelled);
  client.setQueryData(['calendar', MONDAY, 7], cancelled);
  const partial = range(MONDAY, 7, [], 1000);
  partial.status = 'degraded';
  partial.days.forEach((day) => { day.complete = false; day.eventsComplete = false; });
  partial.coverage.calendars.forEach((source) => { source.status = 'partial'; });
  server.query.mockResolvedValueOnce(partial);
  await render(MONDAY, 7);
  await act(async () => { await latest.refetch(); });
  expect(latest.data?.days[0].events).toEqual([]);
  expect(latest.data?.days[0].complete).toBe(false);
});

for (const failure of ['transport', 'provider']) {
  it(`keeps known events and marks availability unknown after a ${failure} failure`, async () => {
    const original = range(MONDAY, 7, [meeting(MONDAY, 'Known meeting')], 3000);
    server.query.mockResolvedValueOnce(original);
    await render(MONDAY, 7);
    await vi.waitFor(() => expect(latest.isFetching).toBe(false));
    if (failure === 'transport') server.query.mockRejectedValueOnce(new Error('offline'));
    else {
      const failed = range(MONDAY, 7, [], 0, [read('primary', [], 'error')]);
      failed.status = 'error';
      server.query.mockResolvedValueOnce(failed);
    }
    await act(async () => { await latest.refetch(); });
    expect(latest.data?.days[0].events[0].title).toBe('Known meeting');
    expect(latest.data?.days[0].complete).toBe(failure === 'transport');
    expect(latest.isError).toBe(true);
    expect(latest.isFetching).toBe(false);
  });
}

it('keeps a complete week when the next week also sees the same vacation', async () => {
  const next = addDaysLocal(MONDAY, 7);
  const vacation = meeting(MONDAY, 'Vacation', {
    allDay: true, start: '2026-10-10', end: '2026-10-14', countsAsBusy: false,
  });
  server.query.mockResolvedValueOnce(range(MONDAY, 7, [vacation], 5000));
  await render(MONDAY, 7);
  server.query.mockResolvedValueOnce(range(next, 7, [vacation]));
  await act(async () => prefetch(next, 7));
  await vi.waitFor(() => expect(client.getQueryData(['calendar', next, 7])).toBeDefined());
  expect(latest.data?.status).toBe('ok');
  for (const day of latest.data!.days.slice(5)) {
    expect(day).toMatchObject({ complete: true, eventsComplete: true, freeMinutes: 540, allDay: [vacation] });
  }
});

it('uses explicit event moves from newer partial reads without claiming the old date is free', async () => {
  const tuesday = addDaysLocal(MONDAY, 1);
  client.setQueryData(['calendar', MONDAY, 7], range(MONDAY, 7, [meeting(MONDAY, 'Moved meeting')], 30_000));
  await render(MONDAY, 7);
  const moved = range(tuesday, 1, [meeting(tuesday, 'Moved meeting')]);
  moved.status = 'degraded';
  moved.days[0].complete = false; moved.days[0].eventsComplete = false;
  moved.coverage.calendars.forEach((source) => { source.status = 'partial'; });
  await act(async () => client.setQueryData(['calendar', tuesday, 1], moved));
  expect(latest.data?.days[0].events).toEqual([]);
  expect(latest.data?.days[0].complete).toBe(false);
  expect(latest.data?.days[1].events[0].title).toBe('Moved meeting');
});

it('resets visible, preloaded and in-flight ranges only after a visibility change succeeds', async () => {
  let change!: ReturnType<typeof useSourceMutations>['setCalendarUse']['mutateAsync'];
  function Settings() {
    const { setCalendarUse } = useSourceMutations();
    useEffect(() => { change = setCalendarUse.mutateAsync; }, [setCalendarUse.mutateAsync]);
    return null;
  }
  const next = addDaysLocal(MONDAY, 7);
  const prev = addDaysLocal(MONDAY, -7);
  const appointment = (date: string) => range(date, 7, [meeting(date, date)]);
  server.query.mockResolvedValueOnce(appointment(MONDAY)).mockResolvedValueOnce(appointment(next));
  await act(async () => root.render(createElement(QueryClientProvider, { client },
    createElement(Harness, { start: MONDAY, days: 7 }), createElement(Settings))));
  await act(async () => prefetch(next, 7));
  await vi.waitFor(() => expect(cachedCalendarRange(client, next, 7).result?.days[0].events).toHaveLength(1));
  const input = { connectionId: 'fixture', enabled: false };
  server.setCalendarUse.mockRejectedValueOnce(new Error('Could not save'));
  await act(async () => { await expect(change(input)).rejects.toThrow('Could not save'); });
  expect(latest.data?.days[0].events).toHaveLength(1);
  expect(server.query).toHaveBeenCalledTimes(2);

  let finish!: (data: CalendarRangeResult) => void;
  server.query.mockReturnValueOnce(new Promise<CalendarRangeResult>((resolve) => { finish = resolve; }));
  await act(async () => prefetch(prev, 7));
  const empty = range(MONDAY, 7, [], 0, []);
  server.query.mockResolvedValueOnce(empty);
  await act(async () => { await change(input); });
  expect(latest.data?.status).toBe('no_providers');
  expect(cachedCalendarRange(client, next, 7).result).toBeUndefined();
  await act(async () => finish(appointment(prev)));
  expect(cachedCalendarRange(client, prev, 7).result).toBeUndefined();
  expect(server.query).toHaveBeenCalledTimes(4);
});

it('does not let an older request finishing late override a newer complete read', async () => {
  server.query.mockReturnValue(new Promise(() => {}));
  await render(MONDAY, 7);
  const newer = range(MONDAY, 1);
  await act(async () => client.setQueryData(['calendar', MONDAY, 1], newer));
  const older = range(MONDAY, 7, [meeting(MONDAY, 'Cancelled meeting')], 30_000);
  await act(async () => client.setQueryData(['calendar', MONDAY, 7], older));
  expect(latest.data?.days[0].events).toEqual([]);
});

it('keeps original evidence while a visible view needs it, then expires it after leaving', async () => {
  vi.useFakeTimers();
  const original = range(MONDAY, 7, [meeting(MONDAY, 'Known meeting')], 3000);
  server.query.mockResolvedValueOnce(original);
  await render(MONDAY, 7);
  const partial = range(MONDAY, 7, [], 1000);
  partial.status = 'degraded';partial.days.forEach((day) => { day.complete = false; day.eventsComplete = false; });
  partial.coverage.calendars.forEach((source) => { source.status = 'partial'; });
  server.query.mockResolvedValueOnce(partial);
  await act(async () => { await latest.refetch(); });
  await act(async () => { await vi.advanceTimersByTimeAsync(31 * 60_000); });
  expect(latest.data?.days[0].events[0].title).toBe('Known meeting');
  expect(client.getQueryData(['calendar', 'read', MONDAY, 7, original.asOf])).toEqual(original);
  await act(async () => { root.render(null); });
  await vi.advanceTimersByTimeAsync(31 * 60_000);
  expect(client.getQueryData(['calendar', 'read', MONDAY, 7, original.asOf])).toBeUndefined();
});

it('preserves successful observations under an aggregate account error', async () => {
  const result = range(MONDAY, 7, [], 0, [read('primary', [], 'error'), read('second', [meeting(MONDAY, 'Received meeting')])]);
  result.status = 'error';
  server.query.mockResolvedValue(result);
  await render(MONDAY, 7);
  await vi.waitFor(() => expect(latest.isFetching).toBe(false));
  expect(latest.data?.days[0].events.map((event) => event.title)).toEqual(['Received meeting']);
  expect(latest.data?.days[0]).toMatchObject({ complete: false, eventsComplete: false });
  expect(latest.isError).toBe(true);
});

it('applies healthy calendar cancellations while preserving a failed non-blocking feed and known availability', async () => {
  const old = range(MONDAY, 7, [], 5000, [
    read('primary', [meeting(MONDAY, 'Cancelled personal meeting')]),
    read('Holidays', [meeting(MONDAY, 'Known holiday')], 'complete', false),
  ]);
  retainCalendarRead(client, MONDAY, 7, old);
  client.setQueryData(['calendar', MONDAY, 7], old);
  await render(MONDAY, 7);
  const next = range(MONDAY, 7, [], 0, [read('primary'), read('Holidays', [], 'error', false)]);
  server.query.mockResolvedValueOnce(next);
  await act(async () => { await latest.refetch(); });
  expect(latest.data?.days[0].events.map((event) => event.title)).toEqual(['Known holiday']);
  expect(latest.data?.days[0]).toMatchObject({ complete: true, eventsComplete: false, freeMinutes: 540 });
  expect(latest.isError).toBe(false);
  server.query.mockResolvedValueOnce(range(MONDAY, 7, [], 0, [read('primary'), read('Holidays', [], 'complete', false)]));
  await act(async () => { await latest.refetch(); });
  expect(latest.data?.days[0].events).toEqual([]);
  expect(latest.data?.days[0].eventsComplete).toBe(true);
});

it('only preserves omissions for the failed busy calendar, including after another partial refresh', async () => {
  const old = range(MONDAY, 7, [], 6000, [
    read('primary', [meeting(MONDAY, 'Keep until primary recovers')]),
    read('second', [meeting(MONDAY, 'Confirmed cancelled')]),
  ]);
  retainCalendarRead(client, MONDAY, 7, old);
  client.setQueryData(['calendar', MONDAY, 7], old);
  await render(MONDAY, 7);
  for (const age of [3000, 1000]) {
    server.query.mockResolvedValueOnce(range(MONDAY, 7, [], age, [read('primary', [], 'error'), read('second', [meeting(MONDAY, 'New second meeting')])]));
    await act(async () => { await latest.refetch(); });
    expect(latest.data?.days[0].events.map((event) => event.title)).toEqual(['Keep until primary recovers', 'New second meeting']);
    expect(latest.data?.days[0].complete).toBe(false);
  }
});

it('retains raw source copies so removing the representative does not hide a failed calendar copy or block time', () => {
  const old = range(MONDAY, 7, [], 5000, [
    read('primary', [meeting(MONDAY, 'Owned copy', { uid: 'same' })]),
    read('shared', [meeting(MONDAY, 'Shared copy', { uid: 'same' })], 'complete', false),
  ]);
  retainCalendarRead(client, MONDAY, 7, old);
  expect(old.days[0].events).toHaveLength(1);
  const next = range(MONDAY, 1, [], 0, [read('primary'), read('shared', [], 'error', false)]);
  retainCalendarRead(client, MONDAY, 1, next);
  const projected = cachedCalendarRange(client, MONDAY, 1).result!;
  expect(projected.days[0].events.map((event) => event.title)).toEqual(['Shared copy']);
  expect(projected.days[0]).toMatchObject({ complete: true, eventsComplete: false, freeMinutes: 540 });
});

it('reports a stopped Week failure independently of incomplete cached date coverage', async () => {
  client.setQueryData(['calendar', MONDAY, 1], range(MONDAY, 1, [meeting(MONDAY, 'Known Monday')]));
  server.query.mockRejectedValue(new Error('offline'));
  await render(MONDAY, 7);
  await vi.waitFor(() => expect(latest.isError).toBe(true));
  expect(latest.isFetching).toBe(false);
  expect(latest.isPending).toBe(false);
  expect(latest.isPlaceholderData).toBe(true);
  expect(latest.data?.days[0]).toMatchObject({ complete: true, eventsComplete: true });
  expect(latest.data?.days[1]).toMatchObject({ complete: false, eventsComplete: false });
});

it('does not let a failed speculative Week prefetch poison a successful Day', async () => {
  client.setQueryData(['calendar', MONDAY, 1], range(MONDAY, 1, [meeting(MONDAY, 'Known Monday')]));
  await render(MONDAY, 1);
  server.query.mockRejectedValue(new Error('offline'));
  await act(async () => prefetch(MONDAY, 7));
  await vi.waitFor(() => expect(client.getQueryState(['calendar', MONDAY, 7])?.status).toBe('error'));
  expect(latest.isError).toBe(false);
  expect(latest.data?.days[0]).toMatchObject({ complete: true, eventsComplete: true, freeMinutes: 480 });
});

it('retries the requested Day rather than an incomplete covering Week', async () => {
  client.setQueryData(['calendar', MONDAY, 7], range(MONDAY, 7, [], 0, [read('primary', [meeting(MONDAY, 'Week evidence')], 'partial')]));
  server.query.mockImplementation(({ query }) => Promise.resolve(range(query.start, Number(query.days), [], 0, [read('primary', [], 'partial')])));
  await render(MONDAY, 1);
  expect(server.query).toHaveBeenCalledTimes(1);
  expect(server.query.mock.calls[0][0].query).toMatchObject({ start: MONDAY, days: '1' });
  // A second check follows the same subscribed original request.
  await act(async () => { await latest.refetch(); });
  expect(server.query.mock.calls.map(([input]) => input.query.days)).toEqual(['1', '1']);
});

it('retains only contributing originals through 96 unchanged incomplete refreshes', async () => {
  const original = range(MONDAY, 7, [meeting(MONDAY, 'Keep this event')], 100_000);
  retainCalendarRead(client, MONDAY, 7, original);
  client.setQueryData(['calendar', MONDAY, 7], original);
  for (let i = 96; i > 0; i--) {
    const partial = range(MONDAY, 7, [], i * 100, [read('primary', [], 'partial')]);
    retainCalendarRead(client, MONDAY, 7, partial);
    client.setQueryData(['calendar', MONDAY, 7], partial);
  }
  const projected = cachedCalendarRange(client, MONDAY, 7);
  expect(projected.result?.days[0].events.map((event) => event.title)).toEqual(['Keep this event']);
  expect(projected.keepKeys).toHaveLength(2);
  expect(client.getQueryCache().findAll({ queryKey: ['calendar', 'read'] })).toHaveLength(2);
});

it('retains different partial contributions and deletion proofs until a complete read replaces them', () => {
  const original = range(MONDAY, 7, [meeting(MONDAY, 'Deleted')], 7000);
  retainCalendarRead(client, MONDAY, 7, original);
  const cancelled = range(MONDAY, 1, [], 6000);
  retainCalendarRead(client, MONDAY, 1, cancelled);
  for (const [age, title] of [[5000, 'First partial'], [4000, 'Second partial'], [3000, 'Second partial']] as const) {
    retainCalendarRead(client, MONDAY, 1, range(MONDAY, 1, [meeting(MONDAY, title)], age, [read('primary', [meeting(MONDAY, title)], 'partial')]));
  }
  const projected = cachedCalendarRange(client, MONDAY, 7);
  expect(projected.result?.days[0].events.map((event) => event.title)).toEqual(['First partial', 'Second partial']);
  expect(projected.keepKeys).toHaveLength(4); // Week's other dates, Day deletion proof, two event versions.
  retainCalendarRead(client, MONDAY, 7, range(MONDAY, 7));
  expect(cachedCalendarRange(client, MONDAY, 7).result?.days[0].events).toEqual([]);
  expect(client.getQueryCache().findAll({ queryKey: ['calendar', 'read'] })).toHaveLength(1);
});

it('keeps a deselection proof through partial inventories and prunes it once newer evidence replaces it', () => {
  const seed = (value: CalendarRangeResult) => {
    retainCalendarRead(client, MONDAY, 7, value);
    client.setQueryData(['calendar', MONDAY, 7], value);
  };
  seed(range(MONDAY, 7, [], 100_000, [read('primary', [meeting(MONDAY, 'Keep primary')]), read('hidden', [meeting(MONDAY, 'Hidden meeting')])]));
  const removed = range(MONDAY, 7, [], 99_000, [read('primary', [], 'partial')]);
  seed(removed);
  for (let i = 96; i > 0; i--) {
    const partial = range(MONDAY, 7, [], i * 1000, [read('primary', [], 'partial')]);
    partial.coverage.inventoryComplete = false;
    seed(partial);
    expect(cachedCalendarRange(client, MONDAY, 7).result?.days[0].events.map(event => event.title)).toEqual(['Keep primary']);
  }
  expect(client.getQueryData(['calendar', 'read', MONDAY, 7, removed.asOf])).toEqual(removed);
  expect(cachedCalendarRange(client, MONDAY, 7).keepKeys).toHaveLength(3);
  seed(range(MONDAY, 7));
  expect(client.getQueryData(['calendar', 'read', MONDAY, 7, removed.asOf])).toBeUndefined();
  expect(cachedCalendarRange(client, MONDAY, 7).keepKeys).toHaveLength(1);
});

it('retains deselection evidence while its view needs it, then lets it expire', async () => {
  vi.useFakeTimers();
  const original = range(MONDAY, 7, [], 3000, [read('primary', [meeting(MONDAY, 'Keep primary')]), read('hidden', [meeting(MONDAY, 'Hidden meeting')])]);
  retainCalendarRead(client, MONDAY, 7, original);
  const removed = range(MONDAY, 7, [], 2000, [read('primary', [], 'partial')]);
  retainCalendarRead(client, MONDAY, 7, removed);
  const partial = range(MONDAY, 7, [], 1000, [read('primary', [], 'partial')]);
  partial.coverage.inventoryComplete = false;
  retainCalendarRead(client, MONDAY, 7, partial);
  client.setQueryData(['calendar', MONDAY, 7], partial);
  server.query.mockReturnValue(new Promise(() => {}));
  await render(MONDAY, 7);
  await act(async () => { await vi.advanceTimersByTimeAsync(31 * 60_000); });
  expect(client.getQueryData(['calendar', 'read', MONDAY, 7, removed.asOf])).toEqual(removed);
  expect(latest.data?.days[0].events.map(event => event.title)).toEqual(['Keep primary']);
  await act(async () => root.render(null));
  await vi.advanceTimersByTimeAsync(31 * 60_000);
  expect(client.getQueryData(['calendar', 'read', MONDAY, 7, removed.asOf])).toBeUndefined();
});

it('shows a manual Day refresh failure while borrowing fresh Week data, then clears it on recovery', async () => {
  client.setQueryData(['calendar', MONDAY, 7], range(MONDAY, 7, [meeting(MONDAY, 'Known')], 1000));
  await render(MONDAY, 1);
  expect(server.query).not.toHaveBeenCalled();
  server.query.mockRejectedValueOnce(new Error('offline'));
  await act(async () => { await expect(refresh(MONDAY, 1)).rejects.toThrow('offline'); });
  expect(client.getQueryState(['calendar', MONDAY, 1])?.status).toBe('error');
  expect(latest.isError).toBe(true);
  expect(latest.isFetching).toBe(false);
  expect(latest.data?.days[0].events.map(event => event.title)).toEqual(['Known']);
  server.query.mockResolvedValueOnce(range(MONDAY, 1, [meeting(MONDAY, 'Updated')]));
  await act(async () => { await refresh(MONDAY, 1); });
  expect(latest.isError).toBe(false);
  expect(latest.data?.days[0].events.map(event => event.title)).toEqual(['Updated']);
});

for (const coveringDays of [1, 7]) it(`isolates a manual refresh error from other dates and clears it after a successful ${coveringDays}-day automatic read`, async () => {
  vi.useFakeTimers();
  client.setQueryData(['calendar', MONDAY, 7], range(MONDAY, 7, [meeting(MONDAY, 'Known')], 1000));
  await render(MONDAY, 1);
  server.query.mockRejectedValueOnce(new Error('offline'));
  await act(async () => { await expect(refresh(MONDAY, 1)).rejects.toThrow('offline'); });
  expect(latest.isError).toBe(true);
  await render(addDaysLocal(MONDAY, 1), 1);
  expect(latest.isError).toBe(false);
  await render(MONDAY, 1);
  expect(latest.isError).toBe(true);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1000);
    client.setQueryData(['calendar', MONDAY, coveringDays], range(MONDAY, coveringDays, [meeting(MONDAY, 'Recovered')]));
  });
  expect(latest.isError).toBe(false);
  expect(latest.data?.days[0].events.map(event => event.title)).toEqual(['Recovered']);
});
