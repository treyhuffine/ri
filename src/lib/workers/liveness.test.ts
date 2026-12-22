/**
 * A computer counts as able to take work only while it's live: a stream open
 * and heard from within the window (docs/multi-device-spec.md, item 1). A
 * half-open stream never fails a write, so these hold the clock and check
 * that a quiet computer stops counting, its stream is closed the way a drop
 * is, and a heartbeat brings it back.
 */
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestHome, type TestHome } from '@/test/fixtures/home';
import { runtimePeerRelease } from '@/lib/releases/runtime-identity';
import { WORKER_LIVENESS_MS, WORKER_PROTOCOL, WORKER_STREAM_PING_MS } from '@/lib/workers/protocol';
import type { WorkerConnection } from '@/lib/workers/hub';

let home: TestHome;
let deviceId: string;
let keyId: string;

beforeEach(async () => {
  home = await createTestHome({ prefix: 'ri-liveness-' });
  const identity = await import('@/lib/home/identity');
  identity.resetHomeIdentityCache();
  identity.ensureHomeIdentity();
  const q = await import('@/lib/db/queries');
  const grant = q.createDeviceGrant({ kind: 'enroll', deviceId: null, deviceName: 'Laptop', createdByApiKeyId: null });
  const enrolled = q.redeemEnrollGrant({ secret: grant.secret, name: 'Laptop' });
  deviceId = enrolled.device.id;
  keyId = enrolled.key.id;
});

afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  (await import('@/lib/workers/hub'))._resetWorkerHub();
  (await import('@/lib/home/identity')).resetHomeIdentityCache();
  await home.cleanup();
});

function fakeConnection(id: string, openedAt: number, close = vi.fn()): WorkerConnection & { close: ReturnType<typeof vi.fn> } {
  return { id, deviceId, openedAt, capabilities: ['worker.protocol4', 'permissions.auto.v1'], send: vi.fn(), wake: vi.fn(), close };
}

describe('the hub', () => {
  it('stops counting a computer it has not heard from within the window, and counts it again once it has', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-21T12:00:00Z'));
    const hub = await import('@/lib/workers/hub');
    hub.registerConnection(fakeConnection('a', Date.now()));
    expect(hub.isDeviceConnected(deviceId)).toBe(true);

    vi.setSystemTime(Date.now() + WORKER_LIVENESS_MS - 1);
    expect(hub.isDeviceConnected(deviceId)).toBe(true);
    vi.setSystemTime(Date.now() + 2);
    expect(hub.isDeviceConnected(deviceId)).toBe(false);
    expect(hub.workerGoneQuiet(deviceId)).toBe(true);

    hub.noteWorkerHeard(deviceId);
    expect(hub.isDeviceConnected(deviceId)).toBe(true);
    expect(hub.workerGoneQuiet(deviceId)).toBe(false);
  });

  it('fails a request to a quiet computer at once instead of waiting out its timeout', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-21T12:00:00Z'));
    const hub = await import('@/lib/workers/hub');
    const connection = fakeConnection('a', Date.now());
    hub.registerConnection(connection);
    vi.setSystemTime(Date.now() + WORKER_LIVENESS_MS + 1);
    await expect(hub.requestWorker(deviceId, 'check_folders', { paths: [] }, 120_000)).rejects.toBeInstanceOf(hub.WorkerUnavailableError);
    expect(connection.send).not.toHaveBeenCalled();
    expect(hub.sendToWorker(deviceId, { type: 'ping' })).toBe(false);
  });

  it("still knows what a quiet computer's installed Ri supports", async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-21T12:00:00Z'));
    const hub = await import('@/lib/workers/hub');
    hub.registerConnection(fakeConnection('a', Date.now()));
    vi.setSystemTime(Date.now() + WORKER_LIVENESS_MS + 1);
    // Offline is not "update Ri there": Auto mode is refused only for a version that lacks it.
    expect(hub.deviceSupportsCapability(deviceId, 'permissions.auto.v1')).toBe(true);
  });

  it('closes the streams a new one replaces, and an old close never removes the new one', async () => {
    const hub = await import('@/lib/workers/hub');
    const old = fakeConnection('old', Date.now() - 1000);
    const forgetOld = hub.registerConnection(old);
    const forgetNew = hub.registerConnection(fakeConnection('new', Date.now()));
    expect(old.close).toHaveBeenCalledTimes(1);
    // The old stream's cleanup runs late, after the new one is in.
    forgetOld();
    expect(hub.isDeviceConnected(deviceId)).toBe(true);
    forgetNew();
    expect(hub.isDeviceConnected(deviceId)).toBe(false);
  });
});

describe('the stream route', () => {
  const headers = () => new Headers({
    'x-ri-api-key-id': keyId,
    'x-ri-api-key-scope': 'worker',
    'x-ri-worker-device-id': deviceId,
    'x-ri-worker-compatibility': Buffer.from(JSON.stringify(runtimePeerRelease())).toString('base64url'),
    'x-ri-worker-protocol': String(WORKER_PROTOCOL),
  });

  async function openStream() {
    const { GET } = await import('@/app/api/workers/me/stream/route');
    const response = await GET(new NextRequest('http://127.0.0.1/api/workers/me/stream?after=0', { headers: headers() }));
    expect(response.status).toBe(200);
    const reader = response.body!.getReader();
    // Read in the background until the home ends the stream.
    let ended = false;
    void (async () => {
      for (;;) {
        const { done } = await reader.read();
        if (done) break;
      }
      ended = true;
    })();
    return { ended: () => ended, reader };
  }

  async function heartbeat() {
    const { POST } = await import('@/app/api/workers/me/heartbeat/route');
    const body = { protocol: WORKER_PROTOCOL, version: 'test', harnesses: [], state: 'awake' };
    const response = await POST({ headers: headers(), json: () => Promise.resolve(body) } as unknown as NextRequest);
    expect(response.status).toBe(200);
  }

  async function deviceUpdates() {
    const bus = await import('@/lib/realtime/bus');
    const seen: string[] = [];
    bus.subscribe(bus.globalSessionChannel, (message) => {
      if ((message as { kind?: string }).kind === 'device_updated') seen.push((message as { deviceId: string }).deviceId);
    });
    return seen;
  }

  it('closes a stream whose computer went quiet, the way a drop is, and every screen hears it', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
    const hub = await import('@/lib/workers/hub');
    const stream = await openStream();
    expect(hub.isDeviceConnected(deviceId)).toBe(true);
    const updates = await deviceUpdates();

    // No heartbeat: past the window, the next ping finds it quiet.
    await vi.advanceTimersByTimeAsync(WORKER_LIVENESS_MS + WORKER_STREAM_PING_MS);
    expect(hub.isDeviceConnected(deviceId)).toBe(false);
    expect(updates).toContain(deviceId);
    await vi.waitFor(() => expect(stream.ended()).toBe(true));
  });

  it('keeps the stream of a computer that keeps sending heartbeats', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
    const hub = await import('@/lib/workers/hub');
    const stream = await openStream();
    for (let elapsed = 0; elapsed < WORKER_LIVENESS_MS * 3; elapsed += 20_000) {
      await vi.advanceTimersByTimeAsync(20_000);
      await heartbeat();
    }
    expect(hub.isDeviceConnected(deviceId)).toBe(true);
    expect(stream.ended()).toBe(false);
    await stream.reader.cancel();
  });

  it('tells every screen when a quiet computer is heard from again', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
    const hub = await import('@/lib/workers/hub');
    const stream = await openStream();
    // Quiet past the window, but before its ping closes the stream.
    vi.setSystemTime(Date.now() + WORKER_LIVENESS_MS + 1);
    expect(hub.isDeviceConnected(deviceId)).toBe(false);
    const updates = await deviceUpdates();
    await heartbeat();
    expect(hub.isDeviceConnected(deviceId)).toBe(true);
    expect(updates).toContain(deviceId);
    await stream.reader.cancel();
  });
});
