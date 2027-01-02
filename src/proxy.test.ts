import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestHome, type TestHome } from '@/test/fixtures/home';
import { forwarded, passes, refusal, statusOf } from '@/test/fixtures/gate';

/**
 * The proxy authenticates every API request, and a root that is not the
 * active home serves nothing but health and session (docs/homes-spec.md
 * §10.3).
 */

let home: TestHome;
let token: string;

beforeEach(async () => {
  home = await createTestHome({ prefix: 'ri-proxy-' });
  const { pairDevice } = await import('@/lib/db/queries');
  token = pairDevice({ name: 'Phone', kind: 'phone' }).token.plaintext;
  const { resetHomeIdentityCache } = await import('@/lib/home/identity');
  resetHomeIdentityCache();
});

afterEach(async () => {
  const { resetHomeIdentityCache } = await import('@/lib/home/identity');
  resetHomeIdentityCache();
  await home.cleanup();
  vi.unstubAllEnvs();
});

function request(pathname: string, bearer?: string) {
  return new Request(`http://127.0.0.1${pathname}`, {
    headers: bearer ? { authorization: `Bearer ${bearer}` } : {},
  });
}

describe('proxy', () => {
  it('refuses a request without a valid key', async () => {
    const { proxy } = await import('./proxy');
    expect(statusOf(proxy(request('/api/tasks')))).toBe(401);
    expect(statusOf(proxy(request('/api/tasks', 'ri_live_not_a_key')))).toBe(401);
  });

  it('tells a computer that was removed so, and nobody else', async () => {
    const { proxy } = await import('./proxy');
    const q = await import('@/lib/db/queries');
    const said = async (key: string) => { const res = proxy(request('/api/home', key)); return [statusOf(res), await refusal(res).json()]; };
    const laptop = q.pairDevice({ name: 'Laptop', kind: 'computer' });
    const other = q.pairDevice({ name: 'Other', kind: 'computer' });
    expect(passes(proxy(request('/api/home', laptop.token.plaintext)))).toBe(true);
    // One key stopping isn't the computer being removed. It may have a newer one.
    q.revokeApiKey(other.key.id, 'Replaced');
    expect(await said(other.token.plaintext)).toEqual([401, { error: 'unauthorized' }]);
    q.removeDevice(laptop.device.id, 'Removed by owner');
    expect(await said(laptop.token.plaintext)).toEqual([401, { error: 'unauthorized', removed: true }]);
    expect(await said('ri_live_not_a_key')).toEqual([401, { error: 'unauthorized' }]);
  });

  it('lets a pairing code reach the two routes that take one, and nothing beside them', async () => {
    const { proxy } = await import('./proxy');
    expect(passes(proxy(request('/api/devices/pair')))).toBe(true);
    expect(passes(proxy(request('/api/devices/pair/preview')))).toBe(true);
    for (const path of ['/api/devices', '/api/devices/pair/other', '/api/devices/pairs', '/api/devices/associate']) {
      expect(statusOf(proxy(request(path)))).toBe(401);
    }
  });

  it('lets an authenticated request through to an active home', async () => {
    const { proxy } = await import('./proxy');
    expect(passes(proxy(request('/api/tasks', token)))).toBe(true);
  });

  it('tells handlers which key called, replacing anything the caller claimed', async () => {
    const { proxy } = await import('./proxy');
    const { findApiKeyByHash } = await import('@/lib/db/queries');
    const { hashToken } = await import('@/lib/auth/tokens');
    const key = findApiKeyByHash(hashToken(token))!;
    const req = new Request('http://127.0.0.1/api/tasks', {
      headers: { authorization: `Bearer ${token}`, 'x-ri-api-key-id': 'forged', 'x-ri-caller-location': 'home' },
    });
    const res = proxy(req);
    expect(forwarded(res, 'x-ri-api-key-id')).toBe(key.id);
    expect(forwarded(res, 'x-ri-caller-location')).toBe('elsewhere');
  });

  it('strips claimed key headers on public routes too', async () => {
    const { proxy } = await import('./proxy');
    const res = proxy(
      new Request('http://127.0.0.1/api/health', { headers: { 'x-ri-caller-location': 'home' } }),
    );
    expect(passes(res)).toBe(true);
    expect(forwarded(res, 'x-ri-caller-location')).toBeNull();
  });

  it('keeps the removed local app routes behind Home authentication', async () => {
    const { proxy } = await import('./proxy');
    for (const operation of ['capabilities', 'call']) {
      expect(statusOf(proxy(new Request(`http://127.0.0.1/api/local-apps/broker/v1/${operation}`, {
        headers: { 'x-ri-api-key-id': 'forged', 'x-ri-caller-location': 'home' },
      })))).toBe(401);
    }
    expect(statusOf(proxy(request('/api/local-apps/import')))).toBe(401);
  });

  it('refuses a key made for a local app, on every surface', async () => {
    const { proxy } = await import('./proxy');
    const { generateToken } = await import('@/lib/auth/tokens');
    const { getDb } = await import('@/lib/db');
    const { apiKeys } = await import('@/lib/db/schema');
    const appToken = generateToken();
    const now = new Date().toISOString();
    getDb().insert(apiKeys).values({ id: 'retired-app-key', name: 'Old app client', role: 'app_client', memberId: null, deviceId: null, client: 'old-app',
      prefix: appToken.prefix, suffix: appToken.suffix, hash: appToken.hash, env: appToken.env, createdAt: now, updatedAt: now }).run();
    for (const pathname of ['/api/tasks', '/api/integrations/mcp', '/api/local-apps/client/save', '/api/trpc/tasks.list']) {
      const res = proxy(request(pathname, appToken.plaintext));
      expect(statusOf(res)).toBe(403);
      expect(passes(res)).toBe(false);
    }
  });

  it('answers 503 on a root that is not the active home, apart from health', async () => {
    const { proxy } = await import('./proxy');
    const { resolveHomeIdentity, resetHomeIdentityCache } = await import('@/lib/home/identity');
    resolveHomeIdentity();
    fs.rmSync(path.join(home.configDir, 'machine.json'));
    resetHomeIdentityCache();

    const res = proxy(request('/api/tasks', token));
    expect(statusOf(res)).toBe(503);
    expect(await refusal(res).json()).toMatchObject({ error: 'home_not_active' });
    expect(passes(proxy(request('/api/health')))).toBe(true);
  });
});

describe('browser API compatibility before handlers', () => {
  it('rejects a newer client before any route handler can mutate data', async () => {
    const { proxy } = await import('./proxy');
    const res = proxy(new Request('http://127.0.0.1/api/tasks', { method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'x-ri-api-protocol': '99' }, body: '{"title":"must not be written"}' }));
    expect(passes(res)).toBe(false);
    expect(statusOf(res)).toBe(426);
    expect(await refusal(res).json()).toMatchObject({ code: 'api_protocol', update: 'home' });
  });
  it('keeps API-compatible patch clients working and authenticates unsupported ones first', async () => {
    const { proxy } = await import('./proxy');
    expect(passes(proxy(new Request('http://127.0.0.1/api/tasks', { method: 'POST', headers: { authorization: `Bearer ${token}`, 'x-ri-api-protocol': '1' } })))).toBe(true);
    expect(statusOf(proxy(new Request('http://127.0.0.1/api/tasks', { method: 'POST', headers: { 'x-ri-api-protocol': '99' } })))).toBe(401);
  });
  it('does not make missing old metadata a bypass once baseline1 is retired', async () => {
    const { proxy } = await import('./proxy');
    const { CURRENT_COMPATIBILITY } = await import('@/lib/releases/compatibility');
    const before = CURRENT_COMPATIBILITY.apiProtocols;
    CURRENT_COMPATIBILITY.apiProtocols = [2];
    try {
      expect(statusOf(proxy(request('/api/tasks', token)))).toBe(426);
      expect(passes(proxy(request('/api/version', token)))).toBe(true);
      expect(statusOf(proxy(request('/api/version')))).toBe(401);
      for (const endpoint of ['/api/mcp', '/api/integrations/mcp', '/api/webhooks/example', '/api/integrations/callback']) expect(passes(proxy(request(endpoint, token)))).toBe(true);
    } finally { CURRENT_COMPATIBILITY.apiProtocols = before; }
  });
});
