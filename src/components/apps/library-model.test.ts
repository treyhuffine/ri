import { describe, expect, it } from 'vitest';
import { filterLibrary, isSetupOpen, libraryFilter, libraryItems, libraryLocation, libraryRoute, NO_SETUP, setupQuery, type LibrarySources } from './library-model';

const timestamps = { createdAt: '2026-01-01', updatedAt: '2026-01-01' };
const source: LibrarySources = {
  providers: [{ id: 'google', displayName: 'Google', method: 'oauth2', configured: true }, { id: 'mcp_receipts', displayName: 'MCP: receipts', method: 'api_key', configured: true }],
  connections: [
    { ...timestamps, ownerId: 'local', id: 'g1', providerId: 'google', accountId: 'work', label: 'Work', status: 'active', scopes: [] },
    { ...timestamps, ownerId: 'local', id: 'g2', providerId: 'google', accountId: 'personal', label: 'Personal', status: 'active', scopes: [] },
    { ...timestamps, ownerId: 'local', id: 'c1', providerId: 'mcp_receipts', accountId: 'receipts', status: 'active', scopes: [] },
  ],
  servers: [
    { ...timestamps, id: 'custom', slug: 'receipts', displayName: 'Receipts', url: 'https://example.test/mcp', enabled: true, auth: { kind: 'none' }, lastStatus: 'ok' },
    { ...timestamps, id: 'hosted', providerId: 'google', slug: 'builtin_google', displayName: 'Google', url: 'https://google.example.test/mcp', enabled: true, auth: { kind: 'oauth' }, lastStatus: 'ok' },
  ],
};

describe('Apps library identity and capabilities', () => {
  it('groups accounts by provider and never lists a custom or hosted MCP connection twice', () => {
    const rows = libraryItems(source);
    expect(rows.map(row => row.key)).toEqual(['provider:google', 'mcp:custom']);
    expect(rows[0].status).toBe('2 accounts');
    expect(filterLibrary(rows, 'yours', 'all', 'personal')).toEqual([rows[0]]);
    expect(rows[0].target).toEqual({ kind: 'provider', id: 'google' });
  });
  it('keeps interrupted setup in the library and unconnected providers in discovery only', () => {
    const rows = libraryItems({ ...source, connections: [], providers: [...source.providers!, { id: 'linear', displayName: 'Linear', method: 'mcp', configured: true }] });
    expect(filterLibrary(rows, 'yours', 'all', '').map(row => row.name)).toEqual(['Google', 'Receipts']);
    expect(filterLibrary(rows, 'discover', 'apps', 'linear').map(row => row.name)).toEqual(['Linear']);
    expect(rows.find(row => row.name === 'Google')?.status).toBe('Finish setup');
  });
  it('shows skills beside connections', () => {
    const rows = libraryItems({ ...source, skills: [{ ref: 'ri:review', name: 'Weekly review', description: 'Review the week', hasErrors: false, location: { kind: 'ri' } }] as LibrarySources['skills'] });
    expect(filterLibrary(rows, 'yours', 'skills', 'review').map(row => row.key)).toEqual(['skill:ri:review']);
    expect(rows.find(row => row.kind === 'skills')).toMatchObject({ chat: true, view: false });
  });
  it('does not promise a launcher for connections that Ri only supports as tools', () => {
    expect(libraryItems(source).every(row => !row.view)).toBe(true);
  });
  it('promotes a UI-capable connection to one app with its existing management and chat identity', () => {
    // Result views only, with no standalone screen: it leaves the rail but stays an app in the library.
    const rows = libraryItems({...source, connectedApps: [{id: 'custom', name: 'Receipts', toolkitName: 'Receipts', available: true, account: 'Receipts', sourceRef: null, icons: [], standalone: false, entrypoints: [], threads: [], files: [], settings: false, mentions: false, views: [{name: 'receipt', title: 'Receipt'}], recent: []}]});
    expect(rows).toHaveLength(2);
    const app = rows.find(row => row.connectedAppId === 'custom');
    expect(app).toMatchObject({kind: 'apps', view: true, chat: true, target: {kind: 'mcp', id: 'custom'}});
    // Every service is an app: Apps lists the connected service beside the one with screens.
    expect(filterLibrary(rows, 'yours', 'apps', '').map(row => row.key)).toEqual(['provider:google', 'mcp:custom']);
    expect(filterLibrary(rows, 'yours', 'apps', 'Receipts')).toEqual([app]);
  });
  it('lists accounts a connection source holds as their application, beside the direct provider', () => {
    const managed = (id: string, sourceId: string, label: string, status: 'active' | 'needs_reauth') => ({ ...timestamps, ownerId: 'local', id, providerId: `${sourceId}_gmail`,
      accountId: id, label, status, scopes: [], config: { managed: true, sourceId, applicationId: 'gmail' } });
    const rows = libraryItems({ ...source, connections: [...source.connections!,
      managed('m1', 'cmpabcd', 'Work', 'needs_reauth'), managed('m2', 'cmpwxyz', 'Side', 'active')] });
    // One Gmail row for both sources, never a raw source-namespaced id as a retired provider.
    expect(rows.map(row => row.key)).toEqual(['application:gmail', 'provider:google', 'mcp:custom']);
    expect(rows[0]).toMatchObject({ name: 'Gmail', kind: 'connectors', logo: 'gmail', target: { kind: 'application', id: 'gmail' },
      added: true, attention: true, status: 'Needs attention' });
    expect(filterLibrary(rows, 'yours', 'apps', 'side').map(row => row.key)).toEqual(['application:gmail']);
  });
  it('keeps unavailable accounts and retired providers manageable', () => {
    const rows = libraryItems({ providers: [], connections: [{ ...timestamps, ownerId: 'local', id: 'old', providerId: 'old-service', accountId: 'work', status: 'needs_reauth', scopes: [] }] });
    expect(rows[0]).toMatchObject({ added: true, attention: true, target: { kind: 'provider', id: 'old-service' } });
  });
});

it('keeps catalog location and search while opening and returning from setup', () => {
  const query = { browse: 'discover', filter: 'connectors', q: 'work mail' };
  const opened = libraryRoute(query, { provider: 'google' });
  const location = Object.fromEntries(new URLSearchParams(opened));
  // A saved link from before every service became an app still lands on Apps.
  expect(libraryLocation(location)).toMatchObject({ mode: 'discover', filter: 'apps', search: 'work mail', provider: 'google' });
  expect(libraryRoute(location, { provider: undefined })).toBe('?browse=discover&filter=connectors&q=work+mail');
  expect(libraryLocation({ filter: 'something-unknown' }).filter).toBe('all');
  expect([libraryFilter('apps'), libraryFilter('connectors'), libraryFilter('skills'), libraryFilter(undefined)]).toEqual(['apps', 'apps', 'skills', 'all']);
  expect(libraryLocation({ application: 'gmail' }).application).toBe('gmail');
  expect(libraryLocation({ application: 'not-an-application' }).application).toBeUndefined();
});

it('opens one connection page at a time, whichever kind it is', () => {
  const open = Object.fromEntries(new URLSearchParams(libraryRoute({ q: 'mail', provider: 'google' }, setupQuery({ kind: 'application', id: 'gmail' }))));
  expect(open).toEqual({ q: 'mail', application: 'gmail' });
  expect(isSetupOpen(open, { kind: 'application', id: 'gmail' })).toBe(true);
  expect(isSetupOpen(open, { kind: 'provider', id: 'google' })).toBe(false);
  expect(isSetupOpen({ ...open, mcp: 'receipts' }, { kind: 'skill', ref: 'receipts' })).toBe(false);
  expect(libraryRoute(open, NO_SETUP)).toBe('?q=mail');

});

describe('personal apps in the library', () => {
  it('lists a personal app once, as an app, with its agents\' connections left to its page', () => {
    const app = (id: string, place: { kind: 'ri' } | { kind: 'agent'; workspaceId: string }) => ({ ...timestamps, id, slug: `reading_log_at_${id}`, displayName: `Reading Log · ${id}`,
      url: 'http://127.0.0.1:4391/mcp', enabled: true, auth: { kind: 'oauth' as const }, lastStatus: 'ok' as const, lastAuthorizationId: 'done',
      app: { id: 'reading-log', slug: 'reading_log', name: 'Reading Log', place } });
    const rows = libraryItems({ servers: [app('ri', { kind: 'ri' }), app('family', { kind: 'agent', workspaceId: 'family' })],
      connections: [{ ...timestamps, ownerId: 'local', id: 'c-ri', providerId: 'app_reading_log', accountId: 'place:ri', status: 'active', scopes: [] }] });
    expect(rows.map(row => [row.key, row.name, row.kind, row.target])).toEqual([['app:reading-log', 'Reading Log', 'apps', { kind: 'mcp', id: 'ri' }]]);
    expect(rows[0].status).toBe('Connected');
  });
});
