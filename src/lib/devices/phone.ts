/**
 * What a phone needs to use this Ri, for the setup card's phone line and
 * the remote address setup it links to. Client-safe: plain data in, no server.
 */
import type { DeviceView } from '@/lib/api/devices';

/**
 * The phone that has paired: one of this Ri's phones whose key has been used,
 * the latest when there are several. A removed device or a revoked key
 * doesn't count, and neither does a key nothing has signed in with.
 */
export function pairedPhone(devices: readonly DeviceView[]): DeviceView | null {
  const lastUsed = (device: DeviceView) => device.keys.reduce((latest, key) => (!key.revokedAt && key.lastUsedAt && key.lastUsedAt > latest ? key.lastUsedAt : latest), '');
  return devices
    .filter((device) => !device.isHome && device.kind === 'phone' && device.status === 'active' && lastUsed(device) !== '')
    .sort((a, b) => lastUsed(b).localeCompare(lastUsed(a)))[0] ?? null;
}

export function hasPairedPhone(devices: readonly DeviceView[]): boolean {
  return pairedPhone(devices) !== null;
}

/**
 * The remote address when a phone can use it fully: HTTPS, which the
 * microphone (and notifications) need, and reachable away from home. Null
 * when there is none, or it's plain http.
 */
export function securePhoneAddress(remote: string | null | undefined): string | null {
  return remote && /^https:\/\//i.test(remote.trim()) ? remote.trim() : null;
}
