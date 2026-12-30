/**
 * A pairing link works once (docs/homes-build.md, "Pairing links work once"),
 * through the real proxy and routes: what the link gives, to whom, and when
 * it stops.
 */
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestHome, type TestHome } from '@/test/fixtures/home';
import type { Pairing, PairingPreview } from './pairing';

let home: TestHome;
let owner: string;

beforeEach(async () => {
  process.env.RI_MIRROR_DISABLED = '1';
  home = await createTestHome({ prefix: 'ri-pairing-' });
  (await import('@/lib/home/identity')).resetHomeIdentityCache();
  owner = (await import('@/lib/auth/bootstrap')).ensureLocalToken().plaintext;
});

afterEach(async () => {
  vi.useRealTimers();
  (await import('@/lib/home/identity')).resetHomeIdentityCache();
  await home.cleanup();
  delete process.env.RI_MIRROR_DISABLED;
});

type Handler = (request: NextRequest, context: { params: Promise<Record<string, string>> }) => Promise<Response> | Response;

/** Ask as a client does: the proxy decides, and only what it passes on reaches the route, with the headers it set. */
async function ask(path: string, load: () => Promise<unknown>, init: { method?: string; body?: unknown; key?: string; params?: Record<string, string> } = {}): Promise<Response> {
  const { proxy } = await import('@/proxy');
  const method = init.method ?? 'POST';
  const headers: Record<string, string> = { 'content-type': 'application/json', 'x-ri-api-protocol': '1', ...(init.key ? { authorization: `Bearer ${init.key}` } : {}) };
  const url = `http://127.0.0.1${path}`;
  const body = init.body === undefined ? undefined : JSON.stringify(init.body);
  const passed = proxy(new NextRequest(url, { method, headers, body }));
  if (passed.headers.get('x-middleware-next') !== '1') return passed;
  for (const name of (passed.headers.get('x-middleware-override-headers') ?? '').split(',').filter(Boolean)) {
    headers[name] = passed.headers.get(`x-middleware-request-${name}`) ?? '';
  }
  const route = (await load()) as Record<string, Handler>;
  return route[method]!(new NextRequest(url, { method, headers, body }), { params: Promise.resolve(init.params ?? {}) });
}

const make = async (body: { name: string; kind?: string }) => {
  const res = await ask('/api/devices', () => import('@/app/api/devices/route'), { body, key: owner });
  expect(res.status).toBe(201);
  return (await res.json()) as Pairing;
};
const makeAgain = async (id: string) => {
  const res = await ask(`/api/devices/${id}/keys`, () => import('@/app/api/devices/[id]/keys/route'), { body: {}, key: owner, params: { id } });
  return { status: res.status, pairing: (await res.json()) as Pairing };
};
const redeem = (code: unknown) => ask('/api/devices/pair', () => import('@/app/api/devices/pair/route'), { body: { code } });
const preview = (code: unknown) => ask('/api/devices/pair/preview', () => import('@/app/api/devices/pair/preview/route'), { body: { code } });
const reaches = async (key: string) => (await ask('/api/home', () => import('@/app/api/home/route'), { method: 'GET', key })).status === 200;

function linkOf(pairing: Pairing) {
  if (pairing.type !== 'link') throw new Error('Expected a link.');
  return pairing;
}

describe('a pairing link', () => {
  it('gives the first device that opens it a key of its own, and nobody after it', async () => {
    const q = await import('@/lib/db/queries');
    const link = linkOf(await make({ name: 'My phone', kind: 'phone' }));
    expect(link.device).toEqual({ id: null, name: 'My phone', kind: 'phone' });
    expect(Date.parse(link.expiresAt) - Date.now()).toBeGreaterThan(29 * 60_000);
    expect(Date.parse(link.expiresAt) - Date.now()).toBeLessThanOrEqual(30 * 60_000);
    // The code isn't a key, and a link nobody has opened adds no device.
    expect(await reaches(link.code)).toBe(false);
    expect(q.listDevices().some((d) => d.name === 'My phone')).toBe(false);

    const res = await redeem(link.code);
    expect(res.status).toBe(201);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const { token, device } = (await res.json()) as { token: string; device: { id: string } };
    expect(token).not.toContain(link.code);
    expect(await reaches(token)).toBe(true);
    expect(q.getDevice(device.id)).toMatchObject({ name: 'My phone', kind: 'phone', status: 'active' });
    // The screen showing the link finds the key by the link's id, on a device that has signed in.
    expect(q.getApiKey(link.id)).toMatchObject({ deviceId: device.id, role: 'sign_in', lastUsedAt: expect.any(String) });

    const again = await redeem(link.code);
    expect(again.status).toBe(410);
    expect(await again.json()).toEqual({ error: 'used', message: 'That pairing link was already used. Make a new one.' });
    expect(q.listApiKeys().filter((k) => k.deviceId === device.id)).toHaveLength(1);
    expect(await reaches(token)).toBe(true);
  });

  it('stops after 30 minutes, and leaves no device behind', async () => {
    const q = await import('@/lib/db/queries');
    const link = linkOf(await make({ name: 'Slow phone', kind: 'phone' }));
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 30 * 60_000 + 1 });
    for (const res of [await preview(link.code), await redeem(link.code)]) {
      expect(res.status).toBe(410);
      expect(await res.json()).toMatchObject({ error: 'expired' });
    }
    expect(q.listDevices().some((d) => d.name === 'Slow phone')).toBe(false);
  });

  it('tells a computer which key to lock sign-ins with, and nothing else', async () => {
    const { homeFingerprint } = await import('@/lib/browser/sign-ins/home-keys');
    const { codeAlone } = await import('./pairing-link');
    const laptop = linkOf(await make({ name: 'MacBook', kind: 'computer' }));
    expect(laptop.code).toBe(`${codeAlone(laptop.code)}.${homeFingerprint()}`);
    // What `ri pair` makes unless it's told the type, and `ri connect` takes.
    expect(linkOf(await make({ name: 'Some computer', kind: 'other' })).code).toContain(`.${homeFingerprint()}`);
    // A phone and a tablet have none of their own to share.
    for (const kind of ['phone', 'tablet']) expect(linkOf(await make({ name: kind, kind })).code).not.toContain('.');
    // A newer app sends the code alone, and an older one all of it.
    expect((await preview(laptop.code)).status).toBe(200);
    expect((await redeem(codeAlone(laptop.code))).status).toBe(201);
    expect((await redeem(laptop.code)).status).toBe(410);
  });

  it('lets the computer it paired share sign-ins, locked with the key the link named', async () => {
    const { askLocked, fingerprintOf, makeKeys } = await import('@/lib/browser/sign-ins/lock');
    const { pairingFromFragment, pairingLink } = await import('./pairing-link');
    const link = linkOf(await make({ name: 'MacBook', kind: 'computer' }));
    const read = pairingFromFragment(new URL(pairingLink('https://ri.example', link.code)).hash) as { code: string; fingerprint: string };
    const { token } = await (await redeem(read.code)).json() as { token: string };
    const given = await ask('/api/browser/sign-ins/key', () => import('@/app/api/browser/sign-ins/key/route'), { method: 'GET', key: token });
    const { key } = await given.json() as { key: string };
    expect(fingerprintOf(key)).toBe(read.fingerprint);
    const share = (body: unknown, as: string) => ask('/api/browser/sign-ins', () => import('@/app/api/browser/sign-ins/route'), { body, key: as });
    const question = { store: null, seen: 0, from: 0, changes: [] };
    expect((await share(question, token)).status).toBe(403);
    const locked = askLocked(makeKeys(), key, null, question);
    expect(locked.open(await (await share(locked.request, token)).json() as never)).toMatchObject({ rev: 0, changes: [] });
    // The app on this Home's own computer has nothing in between.
    expect((await share(question, owner)).status).toBe(200);
  });

  it('can be read without being used', async () => {
    const link = linkOf(await make({ name: 'MacBook', kind: 'computer' }));
    const q = await import('@/lib/db/queries');
    const { homeSummary } = await import('@/lib/home/identity');
    for (let i = 0; i < 2; i++) {
      const res = await preview(link.code);
      expect(res.status).toBe(200);
      const seen = (await res.json()) as PairingPreview;
      expect(seen).toEqual({ home: homeSummary(), device: { id: null, name: 'MacBook', kind: 'computer' }, activeDeviceIds: q.listDevices().map((d) => d.id) });
      expect(JSON.stringify(seen)).not.toMatch(/ri_(live|test)_/);
    }
    expect((await redeem(link.code)).status).toBe(201);
    expect((await preview(link.code)).status).toBe(410);
  });

  it('signs a device already here in again, as itself, until that device is removed', async () => {
    const q = await import('@/lib/db/queries');
    const phone = q.pairDevice({ name: 'iPhone', kind: 'phone' });
    const { pairing } = await makeAgain(phone.device.id);
    expect(pairing.device).toEqual({ id: phone.device.id, name: 'iPhone', kind: 'phone' });
    expect(await (await redeem(linkOf(pairing).code)).json()).toMatchObject({ device: { id: phone.device.id } });
    expect(q.listApiKeys().filter((k) => k.deviceId === phone.device.id)).toHaveLength(2);

    const late = linkOf((await makeAgain(phone.device.id)).pairing);
    q.removeDevice(phone.device.id, 'Lost');
    const refused = await redeem(late.code);
    expect(refused.status).toBe(400);
    expect(await refused.json()).toMatchObject({ error: 'invalid', message: 'That device was removed.' });
    expect((await makeAgain(phone.device.id)).status).toBe(404);
  });

  it('takes only a pairing code, never one made to run agents or place a browser', async () => {
    const q = await import('@/lib/db/queries');
    const phone = q.pairDevice({ name: 'iPhone', kind: 'phone' });
    const enroll = q.createDeviceGrant({ kind: 'enroll', deviceId: null, deviceName: 'Laptop', createdByApiKeyId: null });
    const associate = q.createDeviceGrant({ kind: 'associate', deviceId: phone.device.id, createdByApiKeyId: null });
    for (const code of [enroll.secret, associate.secret, 'rg_nothing', '', undefined]) {
      expect((await redeem(code)).status).toBe(400);
      expect((await preview(code)).status).toBe(400);
    }
    // And a pairing code can't enroll a computer to run agents.
    const link = linkOf(await make({ name: 'MacBook', kind: 'computer' }));
    expect(() => q.redeemEnrollGrant({ secret: link.code, name: 'MacBook' })).toThrow('not valid');
    expect((await redeem(link.code)).status).toBe(201);
  });

  it('keeps only its hash, so a copy of the database holds no usable link', async () => {
    const link = linkOf(await make({ name: 'My phone', kind: 'phone' }));
    const { getRawDb } = await import('@/lib/db');
    const row = getRawDb().prepare('SELECT * FROM device_grants WHERE id = ?').get(link.id);
    expect(row).toMatchObject({ kind: 'pair', device_kind: 'phone', device_name: 'My phone' });
    expect(JSON.stringify(row)).not.toContain(link.code);
  });

  it('stays usable when the key could not be made, and leaves no half-made device', async () => {
    const q = await import('@/lib/db/queries');
    const { getRawDb } = await import('@/lib/db');
    const link = linkOf(await make({ name: 'My phone', kind: 'phone' }));
    // Fails after the device is made and before the link is marked used.
    getRawDb().exec("CREATE TEMP TRIGGER no_key BEFORE INSERT ON api_keys BEGIN SELECT RAISE(ABORT, 'disk full'); END");
    expect(() => q.redeemPairGrant(link.code)).toThrow('disk full');
    expect(q.listDevices().some((d) => d.name === 'My phone')).toBe(false);
    getRawDb().exec('DROP TRIGGER no_key');
    expect((await redeem(link.code)).status).toBe(201);
    expect(q.listDevices().filter((d) => d.name === 'My phone')).toHaveLength(1);
  });

  it('refuses a request for an expiry it would not keep', async () => {
    const q = await import('@/lib/db/queries');
    for (const kind of ['phone', 'service']) {
      const res = await ask('/api/devices', () => import('@/app/api/devices/route'), { body: { name: 'Short lived', kind, expiresAt: '2027-01-01T00:00:00.000Z' }, key: owner });
      expect(res.status).toBe(400);
    }
    expect(q.listDevices().some((d) => d.name === 'Short lived')).toBe(false);
  });

  it('is made only by someone signed in', async () => {
    expect((await ask('/api/devices', () => import('@/app/api/devices/route'), { body: { name: 'Mine' } })).status).toBe(401);
  });
});

describe('a script or Shortcut', () => {
  it('gets its key directly, and another one the same way', async () => {
    const q = await import('@/lib/db/queries');
    const made = await make({ name: 'Voice memo Shortcut', kind: 'service' });
    if (made.type !== 'key') throw new Error('Expected a key.');
    expect(await reaches(made.key)).toBe(true);
    expect(q.getDevice(made.device.id!)).toMatchObject({ name: 'Voice memo Shortcut', kind: 'service' });
    const { pairing } = await makeAgain(made.device.id!);
    if (pairing.type !== 'key') throw new Error('Expected a key.');
    expect(pairing.key).not.toBe(made.key);
    expect(await reaches(pairing.key)).toBe(true);
  });
});
