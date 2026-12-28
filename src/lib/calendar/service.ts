/**
 * The day-shape service — one normalized calendar read for every consumer:
 * `GET /api/calendar` (UI surfaces), the `get_day_shape` Ri action
 * (agents), and the deck's provider seam (generation + reconcile, via
 * `src/lib/deck/calendar-integration.ts`).
 *
 * Reads every calendar checked in Google Calendar on every connected Google
 * account, and the default calendar of every Outlook account, on demand (no
 * background polling) behind a short in-process TTL cache. A calendar two
 * accounts can both see is read once, and the copies of a meeting merge into
 * one event (`mergeCopies`, docs/calendar-view-spec.md "Calendars and
 * colors").
 * Server-only. The integrations runtime is imported lazily inside the fetch so
 * this module never drags it into the CLI boot graph (see smoke:boot).
 */
import { INTEGRATION_LABELS } from '@/constants/integrations';
import { todayLocalDate } from '@/lib/deck/date';
import { getWorkdayBounds } from '@/lib/db/queries';
import { processState } from '@/lib/process-state';
import {
  calendarCountsTime,
  hexColor,
  normalizeGoogleEvent,
  normalizeOutlookEvent,
  type RawGoogleEvent,
  type RawOutlookEvent,
} from './events';
import type {
  CalendarCoverage,
  CalendarEvent,
  CalendarProviderStatus,
  CalendarRangeResult,
  CalendarSource,
} from './types';
import { buildCalendarDay } from './day';

const TTL_MS = 60_000;
const MAX_DAYS = 14;
const MAX_EVENT_PAGES = 8;
/** Which calendars a connection has changes when you check one in Google: a few minutes is soon enough. */
const CALENDARS_TTL_MS = 5 * 60_000;

const readsState = processState('calendar.reads', () => ({
  generation: 0,
  cache: new Map<string, { result: CalendarRangeResult; fetchedAt: number }>(),
  calendarLists: new Map<string, { calendars: ReadCalendar[]; fetchedAt: number }>(),
  inFlight: new Map<string, Promise<CalendarRangeResult>>(),
}));
const { cache, calendarLists, inFlight } = readsState;

/** The calendars to read on a connection, and whether that list is the whole of it. */
interface CalendarList {
  calendars: ReadCalendar[];
  /** False when the account's calendar list couldn't be read in full, so some calendars may be missing. */
  complete: boolean;
}

/** Invalidate cached reads and the work started before a calendar setting changed. */
export function clearCalendarRangeCache(): void {
  readsState.generation++;
  cache.clear();
  calendarLists.clear();
  inFlight.clear();
}

/** Local date arithmetic (YYYY-MM-DD), matching the deck's day-boundary rules. */
function addDays(date: string, n: number): string {
  const d = new Date(`${date}T00:00:00`);
  d.setDate(d.getDate() + n);
  return todayLocalDate(d);
}

export async function getCalendarRange(
  opts: { start?: string; days?: number; fresh?: boolean } = {},
): Promise<CalendarRangeResult> {
  const start = opts.start ?? todayLocalDate();
  const days = Math.min(MAX_DAYS, Math.max(1, Math.trunc(opts.days ?? 1)));
  const key = `${start}:${days}`;
  const hit = cache.get(key);
  if (hit && !opts.fresh && Date.now() - hit.fetchedAt < TTL_MS) return hit.result;

  const pending = inFlight.get(key);
  if (pending) return pending;
  const generation = readsState.generation;
  const read = fetchRange(start, days, generation).then((result) => {
    // A settings change invalidates both cached values and ownership of work already running.
    if (generation !== readsState.generation) return getCalendarRange({ start, days });
    cache.set(key, { result, fetchedAt: Date.now() });
    return result;
  }).finally(() => {
    if (inFlight.get(key) === read) inFlight.delete(key);
  });
  inFlight.set(key, read);
  return read;
}

/** A calendar to read on a connection: the id to ask for, and what it is (null when unnamed). */
interface ReadCalendar {
  readId: string;
  source: CalendarSource | null;
}

/**
 * A connection the service reads. `providerId` is the calendar family ('google' for a Google
 * Calendar connected directly or through a managed source), so the same calendar is read once
 * and the copies of a meeting merge across routes. `managed` carries the account for a read
 * through its source.
 */
interface CalendarConn {
  id: string;
  providerId: string;
  email?: string;
  /** `unavailable`: the user shows this calendar in Ri, but it can't be read now (why). */
  managed?: { connection: ManagedConnection; via: string; unavailable?: string };
}

type ManagedConnection = Parameters<typeof import('@/lib/integrations/sources/calendar-reads').listManagedCalendars>[0];

const UNLISTED = "Couldn't list this account's calendars, so only its primary calendar was read.";

interface CalendarRead {
  conn: CalendarConn;
  calendar: ReadCalendar;
}

async function fetchRange(start: string, days: number, generation: number): Promise<CalendarRangeResult> {
  const asOf = new Date().toISOString();
  const { workdayStart, workdayEnd } = getWorkdayBounds();
  const workday = { start: workdayStart, end: workdayEnd };

  const finalize = (
    status: CalendarRangeResult['status'],
    providers: CalendarProviderStatus[],
    coverage: CalendarCoverage = { start, end: addDays(start, days), inventoryComplete: false, calendars: [] },
  ): CalendarRangeResult => ({
    status,
    asOf,
    workday,
    providers,
    coverage,
    days: Array.from({ length: days }, (_, i) => buildCalendarDay(
      addDays(start, i), coverage.calendars.flatMap((read) => read.events), workday,
      coverage.inventoryComplete && coverage.calendars.every((read) => !read.countsAsBusy || read.status === 'complete'),
      coverage.inventoryComplete && coverage.calendars.every((read) => read.status === 'complete'),
    )),
  });

  let runtime: Awaited<ReturnType<typeof importRuntime>>['runtime'];
  let ownerId: string;
  let connections: CalendarConn[];
  let listedConnections = true;
  try {
    const loaded = await importRuntime();
    runtime = loaded.runtime;
    ownerId = loaded.ownerId;
    const all = await runtime.listConnections({ ownerId });
    connections = all
      .filter((c) => c.providerId === 'google' || c.providerId === 'microsoft')
      .map((c) => ({ id: c.id, providerId: c.providerId, email: c.email }));
    const managed = await managedCalendarConnections(ownerId);
    connections.push(...managed.connections);
    listedConnections = managed.complete;
  } catch (err) {
    console.warn(`[calendar] ${INTEGRATION_LABELS.plural.toLowerCase()} runtime unavailable`, err);
    return finalize('error', []);
  }

  if (connections.length === 0) return finalize(listedConnections ? 'no_providers' : 'error', [], { start, end: addDays(start, days), inventoryComplete: listedConnections, calendars: [] });

  const windowStart = new Date(`${start}T00:00:00`);
  const windowEnd = new Date(`${addDays(start, days)}T00:00:00`);

  const lists = await Promise.all(connections.map((conn) => listCalendars(runtime, ownerId, conn, generation)));
  const reads = planReads(connections.map((conn, i) => ({ conn, calendars: lists[i]!.calendars })));
  const results = await Promise.all(
    reads.map((read) => fetchCalendar(runtime, ownerId, read, windowStart, windowEnd)),
  );

  const providers = connections.map((conn, c) =>
    connectionStatus(
      conn,
      reads.map((read, i) => ({ read, result: results[i]! })).filter((r) => r.read.conn.id === conn.id),
      lists[c]!.complete,
    ),
  );
  const okCount = providers.filter((p) => p.ok).length;
  const allComplete = listedConnections && providers.every((p) => p.ok && !p.partial);
  const status = allComplete ? 'ok' : okCount > 0 ? 'degraded' : 'error';
  return finalize(status, providers, {
    start, end: addDays(start, days), inventoryComplete: listedConnections && lists.every((list) => list.complete),
    calendars: reads.map(({ conn, calendar }, i) => {
      const read = results[i]!;
      return {
        providerId: conn.providerId, connectionId: conn.id, calendarId: calendar.readId,
        calendar: calendar.source, countsAsBusy: calendarCountsTime(calendar.source),
        status: !read.ok ? 'error' : read.complete === false ? 'partial' : 'complete',
        events: read.ok ? read.events : [],
      };
    }),
  });
}

/**
 * Google Calendars connected through a managed source that the user lets Ri's Calendar read.
 * An unreadable source inventory cannot prove any previously known calendar was removed.
 */
async function managedCalendarConnections(ownerId: string): Promise<{ connections: CalendarConn[]; complete: boolean }> {
  try {
    const [{ calendarReadableConnections }, { getIntegrationConnectionStore }, { currentPreferences }, { managedConfig }] = await Promise.all([
      import('@/lib/integrations/sources/calendar-reads'),
      import('@/lib/integrations/runtime'),
      import('@/lib/integrations/sources/preferences'),
      import('@/lib/integrations/sources/managed-connections'),
    ]);
    const sources = currentPreferences().sources;
    const readable = await calendarReadableConnections(getIntegrationConnectionStore(), ownerId);
    return { complete: true, connections: readable.map(({ connection, unavailable }) => ({
      id: connection.id,
      providerId: 'google',
      email: connection.email,
      managed: {
        connection,
        via: sources.find((source) => source.id === managedConfig(connection)?.sourceId)?.label ?? 'Composio',
        ...(unavailable ? { unavailable } : {}),
      },
    })) };
  } catch (err) {
    console.warn('[calendar] managed calendars unavailable', String(err));
    return { connections: [], complete: false };
  }
}

/**
 * The calendars to read on a connection. Google: the primary calendar, and
 * every other calendar checked in Google Calendar's sidebar and not hidden.
 * Outlook: its default calendar. When a Google list can't be read, the primary
 * calendar alone, unnamed, and the list is marked incomplete: the account's
 * other calendars may hold time it can't account for. Only a full list is cached.
 */
async function listCalendars(
  runtime: RuntimeLike,
  ownerId: string,
  conn: CalendarConn,
  generation: number,
): Promise<CalendarList> {
  const fallback: ReadCalendar[] = [{ readId: conn.providerId === 'google' ? 'primary' : 'default', source: null }];
  // Nothing can be read from it: `fetchCalendar` reports why.
  if (conn.managed?.unavailable) return { calendars: fallback, complete: false };
  const hit = calendarLists.get(conn.id);
  if (hit && Date.now() - hit.fetchedAt < CALENDARS_TTL_MS) return { calendars: hit.calendars, complete: true };
  const ctx = { ownerId, connectionId: conn.id, caller: { type: 'app' } };
  let calendars = fallback;
  let complete = conn.providerId !== 'google';
  try {
    if (conn.providerId === 'google') {
      // The same selected-calendar rule on both routes: Google's own sidebar choice.
      let listed: RawGoogleCalendar[] | null = null;
      if (conn.managed) {
        const { listManagedCalendars } = await import('@/lib/integrations/sources/calendar-reads');
        const read = await listManagedCalendars(conn.managed.connection);
        listed = read.calendars;
        complete = read.complete;
      } else {
        const outcome = (await runtime.runAction('google_calendar.list_calendars', {}, ctx)) as ActionOutcome<{
          calendars: RawGoogleCalendar[];
        }>;
        if (outcome.ok) {
          listed = outcome.result.calendars ?? [];
          complete = true;
        }
      }
      if (listed) {
        const shown = listed.filter((c) => c.id && (c.primary || (c.selected && !c.hidden)));
        const read: ReadCalendar[] = shown.map((c) => ({
          readId: c.id!,
          source: {
            id: c.id!,
            name: c.summary || c.id!,
            color: hexColor(c.backgroundColor),
            primary: !!c.primary,
            owned: c.accessRole === 'owner',
          },
        }));
        // The primary calendar is always read, as it always was.
        calendars = read.some((c) => c.source?.primary) ? read : [...calendars, ...read];
      }
    } else {
      const outcome = (await runtime.runAction('outlook_calendar.list_calendars', {}, ctx)) as ActionOutcome<{
        calendars: RawOutlookCalendar[];
      }>;
      const main = outcome.ok ? outcome.result.calendars?.find((c) => c.isDefault && c.id) : undefined;
      if (main) {
        calendars = [
          {
            readId: 'default',
            source: { id: main.id!, name: main.name || 'Calendar', color: hexColor(main.hexColor), primary: true, owned: true },
          },
        ];
      }
    }
  } catch (err) {
    console.warn('[calendar] could not list calendars', conn.providerId, String(err));
    if (conn.providerId === 'google') complete = false;
  }
  if (complete && generation === readsState.generation) calendarLists.set(conn.id, { calendars, fetchedAt: Date.now() });
  return { calendars, complete };
}

interface RawGoogleCalendar {
  id?: string;
  summary?: string;
  primary?: boolean;
  selected?: boolean;
  hidden?: boolean;
  accessRole?: string;
  backgroundColor?: string;
}

interface RawOutlookCalendar {
  id?: string;
  name?: string;
  hexColor?: string;
  isDefault?: boolean;
}

/**
 * Each calendar read once. A calendar shared with another of your accounts
 * shows up on both, and Google calendar ids are global, so the read goes
 * through the connection that owns it (else the first that lists it).
 */
export function planReads(
  lists: ReadonlyArray<{ conn: CalendarConn; calendars: readonly ReadCalendar[] }>,
): CalendarRead[] {
  const reads: CalendarRead[] = [];
  const byCalendar = new Map<string, number>();
  for (const { conn, calendars } of lists) {
    for (const calendar of calendars) {
      const key = calendar.source ? `${conn.providerId}:${calendar.source.id}` : null;
      const seen = key ? byCalendar.get(key) : undefined;
      if (seen === undefined) {
        if (key) byCalendar.set(key, reads.length);
        reads.push({ conn, calendar });
      } else if (calendar.source?.owned && !reads[seen]!.calendar.source?.owned) {
        reads[seen] = { conn, calendar };
      }
    }
  }
  return reads;
}

type CalendarResult = { ok: true; events: CalendarEvent[]; complete?: boolean } | { ok: false; detail: string };

/**
 * A connection is ok when every calendar that takes your time was read. A
 * shared calendar failing is named in the detail but doesn't mark the
 * connection down.
 */
function connectionStatus(
  conn: CalendarConn,
  reads: ReadonlyArray<{ read: CalendarRead; result: CalendarResult }>,
  listedAll = true,
): CalendarProviderStatus {
  const failed = reads.filter((r) => !r.result.ok);
  const ok = !failed.some((r) => calendarCountsTime(r.read.calendar.source)) && failed.length < reads.length;
  const cutShort = reads.some((r) => r.result.ok && r.result.complete === false);
  // A shared calendar can be missing without the account being down, but
  // its absent events still cannot establish cancellations for that calendar.
  const partial = cutShort || (ok && (!listedAll || failed.length > 0));
  const why = (r: (typeof reads)[number]) => (r.result.ok ? '' : r.result.detail);
  const detail =
    reads.length === 1
      ? failed.map(why).join('')
      : failed.map((r) => `${r.read.calendar.source?.name ?? r.read.calendar.readId}: ${why(r)}`).join('; ');
  const shortened = cutShort ? 'Some events past the read limit were not loaded.' : '';
  const said = [detail, shortened, ok && !listedAll ? UNLISTED : ''].filter(Boolean).join(' ');
  return {
    providerId: conn.providerId, connectionId: conn.id, ok,
    ...(partial ? { partial: true } : {}),
    ...(conn.managed ? { via: conn.managed.via } : {}),
    ...(said ? { detail: said } : {}),
  };
}

async function importRuntime() {
  // Lazy: the integrations runtime is heavy and ESM-leaning — only load it when
  // a calendar read actually fires, never at module-eval (CLI boot stays clean).
  const { getIntegrationRuntime, getIntegrationOwnerId } = await import('@/lib/integrations/runtime');
  return { runtime: await getIntegrationRuntime(), ownerId: getIntegrationOwnerId() };
}

interface RuntimeLike {
  // Method syntax (bivariant) so the real IntegrationRuntime stays assignable.
  runAction(action: string, input: unknown, ctx: unknown): Promise<unknown>;
}

async function fetchCalendar(
  runtime: RuntimeLike,
  ownerId: string,
  { conn, calendar }: CalendarRead,
  windowStart: Date,
  windowEnd: Date,
): Promise<CalendarResult> {
  const ctx = { ownerId, connectionId: conn.id, caller: { type: 'app' } };
  if (conn.managed?.unavailable) return { ok: false, detail: conn.managed.unavailable };
  try {
    if (conn.managed) {
      const { listManagedEvents } = await import('@/lib/integrations/sources/calendar-reads');
      const read = await listManagedEvents(conn.managed.connection, calendar.readId, windowStart.toISOString(), windowEnd.toISOString());
      const events = read.events
        .map((e) => normalizeGoogleEvent(e, conn.id, calendar.source, conn.email))
        .filter((e): e is CalendarEvent => e != null);
      return { ok: true, events, complete: read.complete };
    }
    if (conn.providerId === 'google') {
      const events: CalendarEvent[] = [];
      let pageToken: string | undefined;
      // A bounded read stays partial until the last page succeeds. Keep earlier pages on failure.
      for (let page = 0; page < MAX_EVENT_PAGES; page++) {
        try {
          const outcome = (await runtime.runAction('google_calendar.list_events', {
            calendarId: calendar.readId, timeMin: windowStart.toISOString(), timeMax: windowEnd.toISOString(),
            maxResults: 250, ...(pageToken ? { pageToken } : {}),
          }, ctx)) as ActionOutcome<{ events: RawGoogleEvent[]; nextPageToken?: string }>;
          if (!outcome.ok) return page > 0
            ? { ok: true, events, complete: false }
            : { ok: false, detail: outcomeDetail(outcome) };
          events.push(...(outcome.result.events ?? [])
            .map((event) => normalizeGoogleEvent(event, conn.id, calendar.source, conn.email))
            .filter((event): event is CalendarEvent => event != null));
          if (!outcome.result.nextPageToken) return { ok: true, events, complete: true };
          pageToken = outcome.result.nextPageToken;
        } catch (err) {
          if (page > 0) return { ok: true, events, complete: false };
          throw err;
        }
      }
      return { ok: true, events, complete: false };
    }

    // Graph's continuation URL carries the full opaque query, so subsequent pages use it verbatim.
    const events: CalendarEvent[] = [];
    let nextLink: string | undefined;
    for (let page = 0; page < MAX_EVENT_PAGES; page++) {
      try {
        const outcome = (await runtime.runAction('outlook_calendar.list_events', nextLink ? { nextLink } : {
          top: 500, startDateTime: windowStart.toISOString(), endDateTime: windowEnd.toISOString(),
        }, ctx)) as ActionOutcome<{ events: RawOutlookEvent[]; nextLink?: string }>;
        if (!outcome.ok) return page > 0
          ? { ok: true, events, complete: false }
          : { ok: false, detail: outcomeDetail(outcome) };
        events.push(...(outcome.result.events ?? [])
          .map((event) => normalizeOutlookEvent(event, conn.id, calendar.source))
          .filter((event): event is CalendarEvent => event != null));
        if (!outcome.result.nextLink) return { ok: true, events, complete: true };
        nextLink = outcome.result.nextLink;
      } catch (err) {
        if (page > 0) return { ok: true, events, complete: false };
        throw err;
      }
    }
    return { ok: true, events, complete: false };
  } catch (err) {
    return { ok: false, detail: String(err) };
  }
}

type ActionOutcome<T> =
  | { ok: true; result: T }
  | { ok: false; reason: string; code?: string; message?: string };

function outcomeDetail(outcome: { ok: false; reason: string; code?: string; message?: string }): string {
  return outcome.reason === 'error' ? `${outcome.code}: ${outcome.message}` : outcome.reason;
}
