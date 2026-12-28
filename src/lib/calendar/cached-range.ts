import type { Query, QueryClient } from '@tanstack/react-query';
import { addDaysLocal } from './dates';
import { buildCalendarDay, calendarReadKey } from './day';
import { eventOverlapsDay } from './events';
import type { CalendarDay, CalendarEvent, CalendarRangeResult, CalendarRangeView, CalendarReadCoverage } from './types';

export const CALENDAR_STALE_MS = 60_000;
export const CALENDAR_RETAIN_MS = 30 * 60_000;
export const calendarRangeKey = (start: string, days: number) => ['calendar', start, days] as const;

export function isCalendarRangeQuery(query: Query): boolean {
  return query.queryKey.length === 3 && query.queryKey[0] === 'calendar'
    && typeof query.queryKey[1] === 'string' && typeof query.queryKey[2] === 'number';
}

/** A date we can draw before its events have been read. */
export function calendarDayFrame(date: string): CalendarDay {
  return { date, allDay: [], events: [], gaps: [], freeMinutes: 0, largestGapMinutes: 0, busyMinutes: 0, complete: false, eventsComplete: false };
}

type Read = { range: CalendarRangeResult; at: number; key: readonly unknown[] };
type Observation = { event: CalendarEvent; read: Read };
type SourceDay = {
  coverage: CalendarReadCoverage;
  read: Read;
  /** Last complete read remains a deletion proof when later partial reads omit events. */
  baseline?: Read;
  events: Map<string, Observation>;
};

function originalReads(client: QueryClient): Read[] {
  // Prefer the retained original over the identical value on its fetching query.
  const queries = client.getQueryCache().findAll({ queryKey: ['calendar'] })
    .sort((a, b) => Number(b.queryKey[1] === 'read') - Number(a.queryKey[1] === 'read'));
  const seen = new Set<string>();
  const reads: Read[] = [];
  for (const query of queries) {
    const range = query.state.data as CalendarRangeResult | undefined;
    if (!range?.coverage) continue;
    // TanStack may structurally share parts of the fetching query, changing its object identity.
    const identity = `${range.coverage.start}:${range.coverage.end}:${range.asOf}`;
    if (seen.has(identity)) continue;
    seen.add(identity);
    reads.push({ range, at: Date.parse(range.asOf), key: query.queryKey });
  }
  return reads.sort((a, b) => a.at - b.at);
}

/** Fold each calendar independently, then merge copies for presentation. */
function projectReads(reads: Read[], dates: string[]) {
  const keep = new Set<Read>();
  const observed = new Map<string, Observation>();
  for (const read of reads) for (const source of read.range.coverage.calendars) {
    for (const event of source.events) observed.set(`${calendarReadKey(source)}:${event.id}`, { event, read });
  }
  let latest: Read | undefined;
  let covered = 0;
  const days = dates.map((date) => {
    const sources = new Map<string, SourceDay>();
    let inventory: Read | undefined;
    let completeInventory: Read | undefined;
    for (const read of reads) {
      const coverage = read.range.coverage;
      if (coverage.start > date || coverage.end <= date) continue;
      inventory = read;
      if (!latest || read.at >= latest.at) latest = read;
      const listed = new Set(coverage.calendars.map(calendarReadKey));
      if (coverage.inventoryComplete) {
        completeInventory = read;
        for (const key of sources.keys()) if (!listed.has(key)) sources.delete(key);
      }
      for (const source of coverage.calendars) {
        const key = calendarReadKey(source);
        const previous = sources.get(key);
        const events = source.status === 'complete' ? new Map<string, Observation>() : new Map(previous?.events);
        for (const event of source.events) if (eventOverlapsDay(event, date)) events.set(event.id, { event, read });
        sources.set(key, { coverage: source, read, events, baseline: source.status === 'complete' ? read : previous?.baseline });
      }
    }
    if (!inventory) return calendarDayFrame(date);
    covered++;
    keep.add(inventory);
    // An incomplete list cannot replace the proof that an older calendar was deselected.
    if (completeInventory) keep.add(completeInventory);
    let complete = inventory.range.coverage.inventoryComplete;
    let eventsComplete = complete;
    const events: CalendarEvent[] = [];
    for (const [key, source] of sources) {
      keep.add(source.read);
      if (source.baseline) keep.add(source.baseline);
      let sourceComplete = source.coverage.status === 'complete';
      for (const [id, original] of source.events) {
        // A read of another date can explicitly move an event out of this older date.
        const newer = observed.get(`${key}:${id}`);
        const observation = newer && newer.read.at > original.read.at ? newer : original;
        keep.add(observation.read);
        // A multi-day event seen again on a neighboring date still belongs here.
        if (eventOverlapsDay(observation.event, date)) events.push(observation.event);
        else if (observation.read.at > source.read.at) sourceComplete = false;
      }
      eventsComplete &&= sourceComplete;
      if (source.coverage.countsAsBusy) complete &&= sourceComplete;
    }
    return buildCalendarDay(date, events, inventory.range.workday, complete, eventsComplete);
  });
  return { days, latest, covered, keep };
}

/** Retain only originals that still supply event versions, deletion proofs, or read coverage. */
export function retainCalendarRead(client: QueryClient, start: string, days: number, result: CalendarRangeResult): void {
  client.setQueryDefaults(['calendar', 'read'], { gcTime: CALENDAR_RETAIN_MS });
  client.setQueryData(['calendar', 'read', start, days, result.asOf], result);
  const reads = originalReads(client);
  const dates = [...new Set(reads.flatMap(({ range }) => range.days.map((day) => day.date)))];
  const keep = new Set([...projectReads(reads, dates).keep].map((read) => JSON.stringify(read.key)));
  client.removeQueries({ predicate: (query) => query.queryKey[0] === 'calendar' && query.queryKey[1] === 'read' && !keep.has(JSON.stringify(query.queryKey)) });
}

/** Project original responses into Day and Week. Never cache the projection as a new read. */
export function cachedCalendarRange(client: QueryClient, start: string, days: number) {
  const dates = Array.from({ length: days }, (_, i) => addDaysLocal(start, i));
  const end = addDaysLocal(start, days);
  const reads = originalReads(client);
  const projection = projectReads(reads, dates);
  let source = { start, days };
  let sourceAt = -Infinity;
  for (const query of client.getQueryCache().findAll({ predicate: isCalendarRangeQuery })) {
    const range = query.state.data as CalendarRangeResult | undefined;
    const from = query.queryKey[1] as string;
    const count = query.queryKey[2] as number;
    // A partial or stale Week can supply known events, but must not own a Day's next read.
    const checking = query.state.fetchStatus === 'fetching';
    if (!range || query.state.error || query.state.isInvalidated
      || (!checking && (Date.now() - Date.parse(range.asOf) >= CALENDAR_STALE_MS || Date.now() - query.state.dataUpdatedAt >= CALENDAR_STALE_MS))
      || from > start || addDaysLocal(from, count) < end
      || !dates.every((date) => range.days.some((day) => day.date === date && day.eventsComplete))) continue;
    const at = Date.parse(range.asOf);
    if (at > sourceAt || (at === sourceAt && count < source.days)) {
      source = { start: from, days: count };
      sourceAt = at;
    }
  }
  const { latest, covered } = projection;
  const keepKeys = [...projection.keep].filter((read) => read.key[1] === 'read').map((read) => read.key);
  const coversRange = covered === days;
  if (!latest) return { source, keepKeys, result: undefined, coversRange: false };
  const noProviders = coversRange && projection.days.every((day) => day.eventsComplete)
    && reads.filter((read) => projection.keep.has(read)).every((read) => read.range.coverage.calendars.length === 0);
  return {
    source, keepKeys, coversRange,
    result: {
      asOf: latest.range.asOf, workday: latest.range.workday, providers: latest.range.providers,
      status: noProviders ? 'no_providers' : projection.days.some((day) => !day.eventsComplete) ? 'degraded' : 'ok',
      days: projection.days,
    } satisfies CalendarRangeView,
  };
}

/** A stable external-store snapshot over TanStack's original responses, not another event cache. */
export function calendarEvidenceStore(client: QueryClient, start: string, days: number) {
  const cache = client.getQueryCache();
  let previous: { state: unknown; hash: string }[] = [];
  let result = cachedCalendarRange(client, start, days);
  return {
    subscribe: (notify: () => void) => cache.subscribe((event) => {
      if (event.query.queryKey[0] !== 'calendar') return;
      if (event.type === 'removed' || (event.type === 'updated' && ['success', 'error', 'invalidate', 'setState'].includes(event.action.type))) notify();
    }),
    snapshot: () => {
      const entries = cache.findAll({ queryKey: ['calendar'] }).filter((query) => query.state.data || query.state.error)
        .map((query) => ({ state: query.state, hash: query.queryHash }));
      if (entries.length !== previous.length || entries.some((entry, i) => entry.state !== previous[i].state || entry.hash !== previous[i].hash)) {
        previous = entries;
        result = cachedCalendarRange(client, start, days);
      }
      return result;
    },
  };
}
