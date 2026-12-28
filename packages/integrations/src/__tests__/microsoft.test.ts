/**
 * Microsoft 365 (Graph) integration — OAuth2 connect + Outlook mail/calendar actions over a fake
 * Graph backend. Mirrors the OAuth2 setup style from auth-config.test.ts.
 */
import { describe, it, expect } from 'vitest';
import { createIntegrationRuntime } from '../core/runtime';
import { createRegistry } from '../core/registry';
import { createRedactor } from '../core/redactor';
import { staticAuthConfigs } from '../auth-configs';
import { registerMicrosoft, MICROSOFT_SCOPES } from '../providers/microsoft';
import { inMemoryStore, plaintextSecretBox, fakeHttp } from '../testing';
import type { FakeHttpHandler } from '../testing';

const RU = 'http://127.0.0.1/cb';
const SCOPES = [
  'openid',
  'email',
  'offline_access',
  MICROSOFT_SCOPES.userRead,
  MICROSOFT_SCOPES.mailRead,
  MICROSOFT_SCOPES.mailSend,
  MICROSOFT_SCOPES.calendarsReadWrite,
];

function setup() {
  const env: { action: FakeHttpHandler } = { action: () => ({ json: {}, status: 200 }) };
  const http = fakeHttp(async (call) => {
    if (call.url.startsWith('https://login.microsoftonline.com')) {
      return { json: { access_token: 'AT', refresh_token: 'RT', expires_in: 3600, scope: SCOPES.join(' ') } };
    }
    if (call.url.endsWith('/v1.0/me')) {
      return { json: { id: 'u1', mail: 'me@contoso.com', displayName: 'Me' } };
    }
    return env.action(call);
  });
  const registry = createRegistry();
  registerMicrosoft(registry, { fetch: http.fetch });
  const store = inMemoryStore();
  const runtime = createIntegrationRuntime({
    registry,
    store,
    authRequests: store,
    secretBox: plaintextSecretBox(),
    authConfigs: staticAuthConfigs([
      { id: 'microsoft', providerId: 'microsoft', scheme: 'oauth2', scope: 'global', oauth: { clientId: 'c', redirectUri: RU }, clientSecret: 's', status: 'active' },
    ]),
    redactor: createRedactor(),
    approval: { async check() { return 'allow'; } },
    fetch: http.fetch,
  });
  return { runtime, store, http, env };
}

async function connect(s: ReturnType<typeof setup>) {
  const begin = await s.runtime.beginAuth('microsoft', { scopes: SCOPES });
  return s.runtime.completeAuth({ code: 'code', state: begin.requestId });
}

describe('microsoft 365 integration', () => {
  it('connects via OAuth2 and identifies the account', async () => {
    const s = setup();
    const conn = await connect(s);
    expect(conn).toMatchObject({ providerId: 'microsoft', accountId: 'u1', email: 'me@contoso.com' });
  });

  it('lists mail messages', async () => {
    const s = setup();
    await connect(s);
    let url = '';
    s.env.action = (c) => {
      url = c.url;
      return { status: 200, json: { value: [{ id: 'm1', subject: 'Hi', from: { emailAddress: { address: 'a@b.com' } }, receivedDateTime: 't', bodyPreview: 'p' }] } };
    };
    const out = await s.runtime.runAction('outlook_mail.list_messages', { top: 10 });
    expect(out.ok).toBe(true);
    expect((out as { result: { messages: Array<{ id: string; from: string }> } }).result.messages[0]).toMatchObject({ id: 'm1', from: 'a@b.com' });
    expect(url).toContain('/me/messages');
    expect(url).toContain('%24top=10'); // $top encoded
  });

  it('sends mail (mutating, allowed) with the right recipients payload', async () => {
    const s = setup();
    await connect(s);
    let body: string | undefined;
    s.env.action = (c) => {
      body = c.body;
      return { status: 202, json: {} };
    };
    const out = await s.runtime.runAction('outlook_mail.send_mail', { to: ['x@y.com'], subject: 'Hi', content: 'body' });
    expect(out.ok).toBe(true);
    expect((out as { result: { sent: boolean } }).result.sent).toBe(true);
    expect(body).toContain('x@y.com');
    expect(body).toContain('toRecipients');
  });

  it('creates a calendar event; a Calendars.ReadWrite grant satisfies the read action', async () => {
    const s = setup();
    await connect(s);
    s.env.action = () => ({ status: 200, json: { id: 'e1', subject: 'Sync', start: { dateTime: '2026-06-20T15:00:00' }, end: { dateTime: '2026-06-20T15:30:00' } } });
    const created = await s.runtime.runAction('outlook_calendar.create_event', {
      subject: 'Sync',
      start: '2026-06-20T15:00:00',
      end: '2026-06-20T15:30:00',
    });
    expect(created.ok).toBe(true);
    // list_events needs Calendars.Read; the connection only holds Calendars.ReadWrite → must still pass.
    s.env.action = () => ({ status: 200, json: { value: [{ id: 'e1', subject: 'Sync' }] } });
    const listed = await s.runtime.runAction('outlook_calendar.list_events', {});
    expect(listed.ok).toBe(true);
  });

  it('routes ranged list_events through calendarView and maps the richer event fields', async () => {
    const s = setup();
    await connect(s);
    let url: string | undefined;
    s.env.action = (c) => {
      url = c.url;
      return {
        status: 200,
        json: {
          value: [
            {
              id: 'e2',
              subject: 'Design review',
              // Graph returns naive dateTimes in the requested zone (UTC by default).
              start: { dateTime: '2026-07-20T15:00:00.0000000', timeZone: 'UTC' },
              end: { dateTime: '2026-07-20T16:00:00.0000000', timeZone: 'UTC' },
              location: { displayName: 'HQ' },
              webLink: 'https://outlook.example/e2',
              isAllDay: false,
              showAs: 'tentative',
              responseStatus: { response: 'tentativelyAccepted' },
              isCancelled: false,
              onlineMeeting: { joinUrl: 'https://teams.example/j' },
            },
          ],
        },
      };
    };
    const out = await s.runtime.runAction('outlook_calendar.list_events', {
      startDateTime: '2026-07-20T00:00:00Z',
      endDateTime: '2026-07-21T00:00:00Z',
    });
    expect(out.ok).toBe(true);
    expect(url).toContain('/me/calendarView');
    expect(url).toContain('startDateTime=');
    const ev = (out as { result: { events: Array<Record<string, unknown>> } }).result.events[0];
    expect(ev).toMatchObject({
      id: 'e2',
      start: '2026-07-20T15:00:00.0000000Z', // UTC zone stamped back on
      showAs: 'tentative',
      responseStatus: 'tentativelyAccepted',
      joinUrl: 'https://teams.example/j',
      isAllDay: false,
    });
  });
});

describe('Outlook calendar continuation', () => {
  it('returns Graph continuation metadata and follows its exact opaque URL', async () => {
    const s = setup();
    await connect(s);
    const urls: string[] = [];
    const nextLink = 'https://graph.microsoft.com/v1.0/me/calendarView?startDateTime=2026-07-20T00%3A00%3A00Z&%24skiptoken=opaque%2Btoken%3D&%24top=1';
    s.env.action = call => {
      urls.push(call.url);
      return { status: 200, json: call.url === nextLink
        ? { value: [{ id: 'second', subject: 'Second page' }] }
        : { value: [{ id: 'first', subject: 'First page' }], '@odata.nextLink': nextLink } };
    };
    const first = await s.runtime.runAction('outlook_calendar.list_events', { top: 1, startDateTime: '2026-07-20T00:00:00Z', endDateTime: '2026-07-27T00:00:00Z' });
    expect(first).toMatchObject({ ok: true, result: { nextLink, events: [{ id: 'first' }] } });
    const second = await s.runtime.runAction('outlook_calendar.list_events', { nextLink });
    expect(second).toMatchObject({ ok: true, result: { events: [{ id: 'second' }] } });
    expect((second as { result: { nextLink?: string } }).result.nextLink).toBeUndefined();
    expect(urls[1]).toBe(nextLink);
  });

  it('accepts Graph calendar continuations using the account ID path', async () => {
    const s = setup();
    await connect(s);
    const nextLink = 'https://graph.microsoft.com/v1.0/users/u1/calendar/calendarView?$skiptoken=next';
    s.env.action = call => { expect(call.url).toBe(nextLink); return { status: 200, json: { value: [] } }; };
    expect(await s.runtime.runAction('outlook_calendar.list_events', { nextLink })).toMatchObject({ ok: true, result: { events: [] } });
  });

  it('rejects continuation URLs outside the Graph calendar read routes before sending credentials', async () => {
    const s = setup();
    await connect(s);
    let calls = 0;
    s.env.action = () => { calls++; return { status: 200, json: { value: [] } }; };
    for (const nextLink of [
      'https://other.example/v1.0/me/calendarView',
      'https://graph.microsoft.com/v1.0/me/messages',
      'http://graph.microsoft.com/v1.0/me/calendarView',
      'not a URL',
    ]) expect((await s.runtime.runAction('outlook_calendar.list_events', { nextLink })).ok).toBe(false);
    expect(calls).toBe(0);
  });
});
