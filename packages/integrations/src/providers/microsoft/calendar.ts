/**
 * The `outlook_calendar` toolkit (Microsoft Graph). Reads need `Calendars.Read`; writes need
 * `Calendars.ReadWrite` (which satisfies the read scope via the provider hierarchy).
 */
import { z } from 'zod';
import { defineToolkit, httpAction } from '../../core/authoring';
import { MICROSOFT_SCOPES } from './provider';

interface RawEvent {
  id?: string;
  /** The iCalendar UID: the same on every calendar's copy of a meeting. */
  iCalUId?: string;
  subject?: string;
  start?: { dateTime?: string; timeZone?: string };
  end?: { dateTime?: string; timeZone?: string };
  location?: { displayName?: string };
  webLink?: string;
  isAllDay?: boolean;
  /** free | tentative | busy | oof | workingElsewhere | unknown */
  showAs?: string;
  responseStatus?: { response?: string };
  isCancelled?: boolean;
  isOnlineMeeting?: boolean;
  onlineMeeting?: { joinUrl?: string };
}

/**
 * Graph returns naive dateTimes in the requested zone (UTC unless a
 * `Prefer: outlook.timezone` header is sent, which we don't). Stamp the zone
 * back on so callers get a real instant.
 */
function toInstant(t?: { dateTime?: string; timeZone?: string }): string | undefined {
  if (!t?.dateTime) return undefined;
  const hasOffset = /(?:Z|[+-]\d{2}:\d{2})$/.test(t.dateTime);
  if (hasOffset || (t.timeZone && t.timeZone !== 'UTC')) return t.dateTime;
  return `${t.dateTime}Z`;
}

function eventSummary(e: RawEvent) {
  return {
    id: e.id,
    iCalUId: e.iCalUId,
    subject: e.subject,
    start: toInstant(e.start),
    end: toInstant(e.end),
    location: e.location?.displayName,
    webLink: e.webLink,
    isAllDay: e.isAllDay,
    showAs: e.showAs,
    /** organizer | accepted | declined | tentativelyAccepted | notResponded | none */
    responseStatus: e.responseStatus?.response,
    isCancelled: e.isCancelled,
    joinUrl: e.onlineMeeting?.joinUrl,
  };
}

const EVENT_SELECT =
  'id,iCalUId,subject,start,end,location,webLink,isAllDay,showAs,responseStatus,isCancelled,onlineMeeting,isOnlineMeeting';

interface RawCalendar {
  id?: string;
  name?: string;
  /** The color the user picked, as hex, or '' when it's one of the named presets. */
  hexColor?: string;
  /** auto | lightBlue | lightGreen | lightOrange | lightGray | lightYellow | lightTeal | lightPink | lightBrown | lightRed | maxColor */
  color?: string;
  isDefaultCalendar?: boolean;
  canEdit?: boolean;
  owner?: { address?: string };
}

/** Continue only calendar reads on Graph, preserving its opaque continuation query unchanged. */
const calendarNextLink = z.string().url().refine((value) => {
  try {
    const url = new URL(value);
    return url.origin === 'https://graph.microsoft.com'
      && /^\/v1\.0\/(?:me|users\/[^/]+)\/(?:calendar\/)?(?:calendarView|events)$/.test(url.pathname);
  } catch { return false; }
}, 'Expected a Microsoft Graph calendar continuation URL');

export const outlookCalendar = defineToolkit({
  id: 'outlook_calendar',
  providerId: 'microsoft',
  displayName: 'Outlook Calendar',
  actions: [
    httpAction({
      id: 'outlook_calendar.list_calendars',
      description: 'List the Outlook calendars the user can access, with their names and colors.',
      scopes: [MICROSOFT_SCOPES.calendarsRead],
      input: z.object({}),
      request: () => ({
        method: 'GET',
        path: '/me/calendars',
        query: { $select: 'id,name,hexColor,color,isDefaultCalendar,canEdit,owner', $top: 100 },
      }),
      output: (raw) => {
        const r = raw as { value?: RawCalendar[] };
        return {
          calendars: (r.value ?? []).map((c) => ({
            id: c.id,
            name: c.name,
            hexColor: c.hexColor || undefined,
            color: c.color,
            isDefault: !!c.isDefaultCalendar,
            canEdit: !!c.canEdit,
            owner: c.owner?.address,
          })),
        };
      },
    }),

    httpAction({
      id: 'outlook_calendar.list_events',
      description:
        'List events on the connected Outlook calendar. Pass startDateTime/endDateTime (ISO 8601) ' +
        'to query a window via calendarView, which expands recurring events into instances.',
      scopes: [MICROSOFT_SCOPES.calendarsRead],
      input: z.object({
        top: z.number().int().positive().max(500).default(25),
        startDateTime: z.string().optional().describe('ISO 8601 window start, e.g. 2026-07-20T00:00:00Z'),
        endDateTime: z.string().optional().describe('ISO 8601 window end'),
        nextLink: calendarNextLink.optional().describe('Continue from a previous nextLink without changing its query'),
      }),
      request: (i) => i.nextLink ? { method: 'GET', path: i.nextLink } :
        i.startDateTime && i.endDateTime
          ? {
              method: 'GET',
              path: '/me/calendarView',
              query: {
                startDateTime: i.startDateTime,
                endDateTime: i.endDateTime,
                $top: i.top,
                $select: EVENT_SELECT,
                $orderby: 'start/dateTime',
              },
            }
          : {
              method: 'GET',
              path: '/me/events',
              query: { $top: i.top, $select: EVENT_SELECT, $orderby: 'start/dateTime' },
            },
      output: (raw) => {
        const r = raw as { value?: RawEvent[]; '@odata.nextLink'?: string };
        return { events: (r.value ?? []).map(eventSummary), ...(r['@odata.nextLink'] ? { nextLink: r['@odata.nextLink'] } : {}) };
      },
    }),

    httpAction({
      id: 'outlook_calendar.create_event',
      description: 'Create an event on the connected Outlook calendar (times in ISO 8601).',
      mutating: true,
      risk: 'medium',
      scopes: [MICROSOFT_SCOPES.calendarsReadWrite],
      input: z.object({
        subject: z.string(),
        start: z.string().describe('ISO 8601 start, e.g. 2026-06-20T15:00:00'),
        end: z.string().describe('ISO 8601 end'),
        timeZone: z.string().default('UTC'),
        location: z.string().optional(),
        body: z.string().optional(),
      }),
      request: (i) => ({
        method: 'POST',
        path: '/me/events',
        body: {
          subject: i.subject,
          start: { dateTime: i.start, timeZone: i.timeZone },
          end: { dateTime: i.end, timeZone: i.timeZone },
          ...(i.location ? { location: { displayName: i.location } } : {}),
          ...(i.body ? { body: { contentType: 'Text', content: i.body } } : {}),
        },
      }),
      output: (raw) => eventSummary(raw as RawEvent),
    }),

    httpAction({
      id: 'outlook_calendar.update_event',
      description: 'Update fields on an existing Outlook event.',
      mutating: true,
      risk: 'medium',
      scopes: [MICROSOFT_SCOPES.calendarsReadWrite],
      input: z.object({
        eventId: z.string(),
        subject: z.string().optional(),
        start: z.string().optional(),
        end: z.string().optional(),
        timeZone: z.string().default('UTC'),
        location: z.string().optional(),
      }),
      request: (i) => ({
        method: 'PATCH',
        path: `/me/events/${encodeURIComponent(i.eventId)}`,
        body: {
          subject: i.subject,
          ...(i.start ? { start: { dateTime: i.start, timeZone: i.timeZone } } : {}),
          ...(i.end ? { end: { dateTime: i.end, timeZone: i.timeZone } } : {}),
          ...(i.location ? { location: { displayName: i.location } } : {}),
        },
      }),
      output: (raw) => eventSummary(raw as RawEvent),
    }),

    httpAction({
      id: 'outlook_calendar.delete_event',
      description: 'Delete an event from the connected Outlook calendar.',
      mutating: true,
      risk: 'high',
      scopes: [MICROSOFT_SCOPES.calendarsReadWrite],
      input: z.object({ eventId: z.string() }),
      request: (i) => ({ method: 'DELETE', path: `/me/events/${encodeURIComponent(i.eventId)}` }),
      output: () => ({ deleted: true }),
    }),
  ],
});
