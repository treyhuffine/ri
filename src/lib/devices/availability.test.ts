import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DeviceView } from './contracts';
import { computerLine, computersThatRunAgents, deviceStatus, lastActiveLabel } from './availability';

const NOW = new Date('2026-12-08T12:00:00.000Z');

function worker(overrides: Partial<NonNullable<DeviceView['worker']>> = {}): NonNullable<DeviceView['worker']> {
  return { enrolled: true, connected: false, protocol: 1, version: '0.1.2', reportedState: null, ...overrides };
}

function device(overrides: Partial<DeviceView> = {}): DeviceView {
  return {
    id: 'macbook',
    name: 'MacBook',
    kind: 'computer',
    platform: 'darwin',
    hostname: null,
    status: 'active',
    isHome: false,
    isThisDevice: false,
    runsAgents: true,
    newChatsDefault: false,
    lastSeenAt: null,
    worker: worker(),
    keys: [],
    holdings: { agents: 0, chats: 0, openChats: 0, waiting: 0, unconfirmed: 0 },
    ...overrides,
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
});
afterEach(() => vi.useRealTimers());

describe('deviceStatus', () => {
  it('calls the Home online: the list came from it', () => {
    expect(deviceStatus(device({ isHome: true, worker: null }))).toEqual({ availability: 'online', label: 'Online' });
  });

  it('says nothing about a phone or browser, which runs no agents', () => {
    expect(deviceStatus(device({ kind: 'phone', runsAgents: false, worker: worker({ enrolled: false }) }))).toBeNull();
    expect(deviceStatus(device({ runsAgents: false, worker: null }))).toBeNull();
  });

  it('is online while its worker is connected', () => {
    expect(deviceStatus(device({ worker: worker({ connected: true }) }))).toEqual({ availability: 'online', label: 'Online' });
  });

  it('is asleep only when the computer said so', () => {
    expect(deviceStatus(device({ worker: worker({ reportedState: 'asleep' }) }))).toEqual({ availability: 'asleep', label: 'Asleep' });
  });

  it('calls silence offline, with when it was last seen', () => {
    const twoHoursAgo = new Date(NOW.getTime() - 2 * 3600_000).toISOString();
    expect(deviceStatus(device({ lastSeenAt: twoHoursAgo }))).toEqual({ availability: 'offline', label: 'Offline, last seen 2h ago' });
    expect(deviceStatus(device({ lastSeenAt: new Date(NOW.getTime() - 5_000).toISOString() }))?.label).toBe('Offline, seen just now');
    expect(deviceStatus(device({ lastSeenAt: '2026-10-01T09:00:00.000Z' }))?.label).toBe('Offline, last seen Oct 1');
    expect(deviceStatus(device({ lastSeenAt: null }))?.label).toBe('Offline');
  });

  it('reads the stored SQLite timestamp as UTC', () => {
    expect(deviceStatus(device({ lastSeenAt: '2026-12-08 11:00:00' }))?.label).toBe('Offline, last seen 1h ago');
  });

  it('puts a needed update ahead of being connected', () => {
    const update = { state: 'update-required' as const, capabilities: [], reason: 'Update Ri on MacBook' };
    expect(deviceStatus(device({ worker: worker({ connected: true, compatibility: update }) }))).toEqual({ availability: 'update', label: 'Update Ri on MacBook' });
    expect(deviceStatus(device({ worker: worker({ compatibility: { ...update, reason: undefined } }) }))?.label).toBe('Needs an update');
  });
});

describe('computersThatRunAgents', () => {
  it('lists the Home first, then the others in the order they were added, leaving out windows and removed ones', () => {
    const list = [
      device({ id: 'macbook', name: 'MacBook' }),
      device({ id: 'phone', name: 'iPhone', kind: 'phone', runsAgents: false, worker: null }),
      device({ id: 'mini', name: 'Mac Mini', isHome: true, worker: null }),
      device({ id: 'old', name: 'Old iMac', status: 'revoked', runsAgents: false }),
      device({ id: 'linux', name: 'Linux box' }),
    ];
    expect(computersThatRunAgents(list).map((d) => d.id)).toEqual(['mini', 'macbook', 'linux']);
  });
});

describe('computerLine', () => {
  it('marks the Home, says whether the others can take work, and names the one you are on', () => {
    expect(computerLine(device({ isHome: true, worker: null }))).toBe('Home');
    expect(computerLine(device({ isHome: true, worker: null, isThisDevice: true }))).toBe('Home · This computer');
    expect(computerLine(device({ isThisDevice: true, worker: worker({ connected: true }) }))).toBe('Online · This computer');
    expect(computerLine(device({ worker: worker({ reportedState: 'asleep' }) }))).toBe('Asleep');
  });
});

describe('lastActiveLabel', () => {
  it('says when a phone or browser was last active', () => {
    expect(lastActiveLabel(new Date(NOW.getTime() - 3 * 86400_000).toISOString())).toBe('Last active 3d ago');
    expect(lastActiveLabel(new Date(NOW.getTime() - 10_000).toISOString())).toBe('Active just now');
    expect(lastActiveLabel(null)).toBe('Never signed in');
  });
});
