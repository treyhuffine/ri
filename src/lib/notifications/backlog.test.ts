import '@/test/next-timers';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { NotificationChannelRecord } from '@/db/types';
import { notificationBacklogSince, NOTIFICATION_CLEANUP_BATCH, NOTIFICATION_MAX_PENDING } from './backlog-policy';
import type { NotificationEvent } from './types';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ri-notification-backlog-'));
let q: typeof import('@/lib/db/queries');
let raw: ReturnType<typeof import('@/lib/db').getRawDb>;
let drain: typeof import('./notify').drainPendingNotifications;
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
const event = (key: string): NotificationEvent => ({ type: 'execution.finished', userId: 'local', dedupeKey: key,
  title: key, body: 'Ready for review', url: '/?session=chat' });

beforeEach(async () => {
  const db = await import('@/lib/db');
  db.resetDb();
  vi.stubEnv('RI_DB_PATH', path.join(root, 'data.db'));
  for (const suffix of ['', '-wal', '-shm']) fs.rmSync(path.join(root, `data.db${suffix}`), { force: true });
  q = await import('@/lib/db/queries');
  raw = db.getRawDb();
  ({ drainPendingNotifications: drain } = await import('./notify'));
});
afterEach(() => vi.restoreAllMocks());
afterAll(async () => {
  (await import('@/lib/db')).resetDb();
  vi.unstubAllEnvs();
  fs.rmSync(root, { recursive: true, force: true });
});

function channel(kind: NotificationChannelRecord['kind'], enabled = true) {
  return q.createNotificationChannel({ kind, userId: 'local', enabled, config: kind === 'in_app' ? { surface: 'desktop' } : {},
    providerId: kind === 'integration' ? 'test' : undefined, events: ['execution.finished'] });
}
function pending(destination: NotificationChannelRecord, key: string, age = 120_000) {
  q.upsertDelivery({ channelId: destination.id, userId: destination.userId, dedupeKey: key, eventType: 'execution.finished',
    event: event(key), createdAt: ago(age) });
}
function counts(id: string) {
  return raw.prepare('SELECT status, count(*) AS n FROM notification_deliveries WHERE channel_id = ? GROUP BY status').all(id);
}

describe('notification recovery backlog', () => {
  it('recovers another destination while a provider is still waiting', async () => {
    const fast = channel('web_push');
    const slow = q.createNotificationChannel({ kind: 'integration', userId: 'local', enabled: true,
      config: {}, providerId: 'test', events: ['execution.finished'], createdAt: ago(-1000) });
    pending(slow, 'slow-alert');
    pending(fast, 'fast-alert');
    let releaseSlow!: () => void;
    const gate = new Promise<void>(resolve => { releaseSlow = resolve; });
    let startedSlow!: () => void;
    const started = new Promise<void>(resolve => { startedSlow = resolve; });
    const delivered: string[] = [];
    const recovery = drain({ deps: { resolveAdapter: () => ({ kind: 'integration', async deliver(ch) {
      if (ch.id === slow.id) { startedSlow(); await gate; }
      delivered.push(ch.id);
      return {};
    } }) } });
    try {
      await started;
      await new Promise<void>(resolve => setImmediate(resolve));
      expect(delivered).toContain(fast.id);
      expect(delivered).not.toContain(slow.id);
    } finally {
      releaseSlow();
      expect(await recovery).toBe(2);
    }
    expect(q.getDelivery('fast-alert', fast.id)?.status).toBe('sent');
    expect(q.getDelivery('slow-alert', slow.id)?.status).toBe('sent');
  });

  it.each(['normal', 'recovery'] as const)('does not dispatch a %s alert when the destination is disabled during cleanup', async mode => {
    const destination = channel('integration');
    raw.transaction(() => {
      for (let i = 0; i < 100; i++) pending(destination, `obsolete-${i}`, 2 * 3_600_000);
      pending(destination, 'fresh-alert');
    })();
    const adapter = { kind: 'integration' as const, deliver: vi.fn(async () => ({})) };
    const deps = { resolveAdapter: () => adapter };
    const { deliverNotification } = await import('./notify');
    const disabled = new Promise<void>(resolve => setImmediate(() => {
      q.updateNotificationChannel(destination.id, { enabled: false });
      resolve();
    }));
    if (mode === 'normal') await deliverNotification({ dedupeKey: 'fresh-alert', channelIds: [destination.id] }, deps);
    else await drain({ deps });
    await disabled;
    expect(adapter.deliver).not.toHaveBeenCalled();
    expect(q.getDelivery('fresh-alert', destination.id)).toMatchObject({ attempts: 0, sentAt: null });
  });

  it('retires thousands of desktop alerts without parsing them, yields, and sends only five fresh alerts per external destination', async () => {
    const desktop = channel('in_app');
    const telegram = channel('integration');
    const push = channel('web_push');
    const disabled = channel('integration', false);
    raw.transaction(() => {
      for (let i = 0; i < 5_092; i++) pending(desktop, `old-desktop-${i}`, 2 * 3_600_000);
      // If a sweep reads full desktop rows instead of metadata, JSON decoding fails.
      raw.prepare('UPDATE notification_deliveries SET event = ? WHERE channel_id = ?').run('not JSON', desktop.id);
      for (let i = 0; i < 5; i++) pending(desktop, `recent-desktop-${i}`);
      for (const destination of [telegram, push]) {
        pending(destination, 'expired', 2 * 3_600_000);
        for (let i = 0; i < 12; i++) pending(destination, `fresh-${i}`, 120_000 + (12 - i) * 1000);
        pending(destination, 'in-flight', 0);
      }
      pending(disabled, 'turned-off');
    })();

    const { trimNotificationBacklog } = await import('./backlog');
    const prune = vi.spyOn(q, 'pruneNotificationBacklog');
    let remainingWhenYielded = 0;
    const turn = new Promise<void>(resolve => setImmediate(() => {
      remainingWhenYielded = (raw.prepare("SELECT count(*) AS n FROM notification_deliveries WHERE channel_id = ? AND status = 'pending'").get(desktop.id) as { n: number }).n;
      resolve();
    }));
    const cleanup = trimNotificationBacklog(desktop);
    await turn;
    expect(remainingWhenYielded).toBeGreaterThan(5);
    await cleanup;
    const delivered: Array<{ channel: string; title: string }> = [];
    const resolveAdapter = vi.fn(() => ({ kind: 'integration' as const, async deliver(ch: NotificationChannelRecord, rendered: { title: string }) {
      delivered.push({ channel: ch.id, title: rendered.title });
      return {};
    } }));
    // The newest five include the in-flight alert, which the sweep leaves to its sender.
    expect(await drain({ deps: { resolveAdapter } })).toBe(8);
    expect(prune.mock.results.every(result => result.type === 'return' && result.value <= NOTIFICATION_CLEANUP_BATCH)).toBe(true);
    expect(prune.mock.calls.length).toBeGreaterThan(100);
    expect(resolveAdapter.mock.calls).toHaveLength(8);
    expect(counts(desktop.id)).toEqual([{ status: 'pending', n: 5 }, { status: 'skipped', n: 5_092 }]);
    expect(counts(disabled.id)).toEqual([{ status: 'skipped', n: 1 }]);
    for (const destination of [telegram, push]) {
      expect(delivered.filter(row => row.channel === destination.id).map(row => row.title)).toEqual(['fresh-11', 'fresh-10', 'fresh-9', 'fresh-8']);
      expect(q.getDelivery('expired', destination.id)).toMatchObject({ status: 'skipped', attempts: 0, sentAt: null });
    }
    expect(await drain({ deps: { resolveAdapter } })).toBe(0);
    expect(resolveAdapter.mock.calls).toHaveLength(8);
  });

  it('uses the covering channel index for cleanup and bounded range reads for delivery', () => {
    const destination = channel('integration');
    for (let i = 0; i < 10; i++) pending(destination, `alert-${i}`);
    const prepare = vi.spyOn(raw, 'prepare');
    q.pruneNotificationBacklog(destination.id, notificationBacklogSince(destination), NOTIFICATION_MAX_PENDING, NOTIFICATION_CLEANUP_BATCH);
    q.listStrandedDeliveries(destination.id, ago(60_000), notificationBacklogSince(destination), NOTIFICATION_MAX_PENDING);
    const reads = prepare.mock.calls.map(([sql]) => sql).filter(sql => /^select .*from "notification_deliveries"/.test(sql));
    const writes = prepare.mock.calls.map(([sql]) => sql).filter(sql => /^update "notification_deliveries"/.test(sql));
    prepare.mockRestore();
    expect(reads).toHaveLength(3);
    for (const sql of reads) {
      const bindings = Array.from({ length: (sql.match(/\?/g) ?? []).length }, () => null);
      const plan = (raw.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...bindings) as Array<{ detail: string }>).map(row => row.detail);
      expect(plan.some(detail => detail.includes('SEARCH notification_deliveries USING') && detail.includes('idx_notification_deliveries_channel_pending'))).toBe(true);
      expect(plan.some(detail => /SCAN notification_deliveries|USE TEMP B-TREE/.test(detail))).toBe(false);
    }
    expect(writes.length).toBeGreaterThan(0);
    for (const sql of writes) {
      const bindings = Array.from({ length: (sql.match(/\?/g) ?? []).length }, () => null);
      const plan = (raw.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...bindings) as Array<{ detail: string }>).map(row => row.detail);
      expect(plan).toContain('SEARCH notification_deliveries USING INDEX sqlite_autoindex_notification_deliveries_1 (id=?)');
    }
  });

  it('reads desktop click history through a bounded channel/time range without sorting the lifetime history', () => {
    const desktop = channel('in_app');
    const other = channel('in_app');
    for (let i = 0; i < 65; i++) {
      pending(desktop, `history-${i}`, 3_600_000 + (65 - i) * 1000);
      const row = q.getDelivery(`history-${i}`, desktop.id)!;
      q.markDeliverySent(row.id, { providerMessageId: `ack:${i}` });
    }
    pending(desktop, 'still-pending');
    pending(other, 'other-computer');
    pending(desktop, 'history-too-old', 2 * 86_400_000);
    const old = q.getDelivery('history-too-old', desktop.id)!;
    q.markDeliverySent(old.id, { providerMessageId: 'ack:old' });
    const prepare = vi.spyOn(raw, 'prepare');
    const rows = q.desktopNotificationHistory(desktop.id, 'local', ago(86_400_000));
    const sql = prepare.mock.calls.map(([statement]) => statement).find(statement => /^select .*from "notification_deliveries"/.test(statement))!;
    prepare.mockRestore();
    expect(rows).toHaveLength(50);
    expect(rows[0]?.dedupeKey).toBe('history-64');
    expect(rows.at(-1)?.dedupeKey).toBe('history-15');
    const bindings = Array.from({ length: (sql.match(/\?/g) ?? []).length }, () => null);
    const plan = (raw.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...bindings) as Array<{ detail: string }>).map(row => row.detail);
    expect(plan).toContain('SEARCH notification_deliveries USING INDEX idx_notification_deliveries_channel_history (channel_id=? AND created_at>?)');
    expect(plan.some(detail => /\bSCAN\b|USE TEMP B-TREE/.test(detail))).toBe(false);
  });

  it('expires a failed alert before a later re-fire can send it', async () => {
    const destination = channel('integration');
    pending(destination, 'old-failure', 2 * 3_600_000);
    const row = q.getDelivery('old-failure', destination.id)!;
    q.markDeliveryFailed(row.id, 'offline');
    const adapter = { kind: 'integration' as const, deliver: vi.fn(async () => ({})) };
    const { notify } = await import('./notify');
    await notify(event('old-failure'), {}, { resolveAdapter: () => adapter });
    expect(adapter.deliver).not.toHaveBeenCalled();
    expect(q.getDelivery('old-failure', destination.id)).toMatchObject({ status: 'skipped', attempts: 1 });
  });

  it('caps the pending desktop queue as new alerts arrive and never resurrects a skipped alert', async () => {
    const desktop = channel('in_app');
    const { notify } = await import('./notify');
    for (let i = 0; i < 12; i++) await notify(event(`live-${i}`));
    expect(counts(desktop.id)).toEqual([{ status: 'pending', n: 5 }, { status: 'skipped', n: 7 }]);
    await notify(event('live-0'));
    expect(q.getDelivery('live-0', desktop.id)).toMatchObject({ status: 'skipped', attempts: 0 });
    expect(counts(desktop.id)).toEqual([{ status: 'pending', n: 5 }, { status: 'skipped', n: 7 }]);
  });
});
