/**
 * Pairing a device (docs/homes-build.md, "Pairing links work once").
 *
 * A phone, a browser or a computer gets a link whose code works once, within
 * 30 minutes. The device exchanges it for a key of its own (`redeemPairing`),
 * so whoever sees the link later has nothing. A new device exists only once
 * it has signed in, so a link nobody opened leaves nothing in the list.
 *
 * A script or a Shortcut can't open a link. It's given its key directly.
 */
import type { DeviceKind } from '@/db/types';
import type { HomeSummary } from '@/lib/connection/home-client';
import { homeFingerprint } from '@/lib/browser/sign-ins/home-keys';
import { addDeviceKey, createDeviceGrant, getDevice, listDevices, pairDevice, previewPairGrant, redeemPairGrant } from '@/lib/db/queries';
import { homeSummary } from '@/lib/home/identity';
import { publishDeviceUpdated } from '@/lib/realtime/bus';
import { withFingerprint } from './pairing-link';

export interface PairingDevice {
  /** Null until a new device has signed in. */
  id: string | null;
  name: string;
  kind: DeviceKind;
}

/** What Settings and `ri pair` show, once: a link's code, or a key for something that can't open one. */
export type Pairing =
  /** `id` becomes the id of the key the device signs in with, which is how the screen knows it did. */
  | { type: 'link'; id: string; code: string; expiresAt: string; device: PairingDevice }
  | { type: 'key'; key: string; device: PairingDevice };

/** Whether this kind of device is given its key directly, since it can't open a link. */
export function takesKeyDirectly(kind: DeviceKind): boolean {
  return kind === 'service';
}

/** Pair a new device. */
export function startPairing(input: { name: string; kind: DeviceKind; description?: string | null }, createdByApiKeyId: string | null): Pairing {
  if (takesKeyDirectly(input.kind)) {
    const { device, token } = pairDevice(input);
    publishDeviceUpdated(device.id);
    return { type: 'key', key: token.plaintext, device: { id: device.id, name: device.name, kind: device.kind } };
  }
  const { grant, secret } = createDeviceGrant({ kind: 'pair', deviceId: null, deviceName: input.name, deviceKind: input.kind, createdByApiKeyId });
  return { type: 'link', id: grant.id, code: codeFor(input.kind, secret), expiresAt: grant.expiresAt, device: { id: null, name: input.name, kind: input.kind } };
}

/** Only a computer has a browser of its own to share sign-ins with, so a phone's link leaves out which key they're locked with. */
const codeFor = (kind: DeviceKind, secret: string): string => (kind === 'phone' || kind === 'tablet' ? secret : withFingerprint(secret, homeFingerprint()));

/** Another way in for a device already here: a phone that lost its sign-in, or a second browser. Null when it was removed. */
export function pairDeviceAgain(deviceId: string, createdByApiKeyId: string | null): Pairing | null {
  const found = getDevice(deviceId);
  if (!found || found.status !== 'active') return null;
  const device = { id: found.id, name: found.name, kind: found.kind };
  if (takesKeyDirectly(found.kind)) {
    const { token } = addDeviceKey(found.id);
    publishDeviceUpdated(found.id);
    return { type: 'key', key: token.plaintext, device };
  }
  const { grant, secret } = createDeviceGrant({ kind: 'pair', deviceId: found.id, createdByApiKeyId });
  return { type: 'link', id: grant.id, code: codeFor(found.kind, secret), expiresAt: grant.expiresAt, device };
}

export interface PairingPreview {
  home: HomeSummary;
  device: PairingDevice;
  /** The devices still here, so a computer pairing again knows whether its earlier self was removed. */
  activeDeviceIds: string[];
}

/**
 * What a link leads to, without using it: a computer shows this and checks
 * itself before it connects, so a link is never spent on a refusal.
 */
export function previewPairing(code: string): PairingPreview {
  const device = previewPairGrant(code);
  return { home: homeSummary(), device, activeDeviceIds: listDevices().map((d) => d.id) };
}

/** Exchange a link's code for the device's own key. Throws `GrantError` when the link can't be used. */
export function redeemPairing(code: string): { token: string; device: PairingDevice } {
  const { device, token } = redeemPairGrant(code);
  publishDeviceUpdated(device.id);
  return { token: token.plaintext, device: { id: device.id, name: device.name, kind: device.kind } };
}
