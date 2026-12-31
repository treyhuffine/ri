import { findApiKeyByHash, getDevice } from '@/lib/db/queries';
import { hashToken } from './tokens';

/** Shared lifetime check for HTTP and WebSocket credentials. */
export function lookupApiToken(token: string) {
  const tokenHash = hashToken(token);
  const key = findApiKeyByHash(tokenHash);
  if (!key || key.revokedAt || (key.expiresAt && new Date(key.expiresAt).getTime() <= Date.now())) return null;
  return { key, tokenHash };
}

/**
 * This key's device was removed in Devices, which is not the same as a key
 * nobody knows. The desktop app forgets the sign-ins it had from here when it
 * hears that (docs/shared-home-browser.md, "A computer you lost").
 */
export function isFromRemovedDevice(token: string): boolean {
  const key = findApiKeyByHash(hashToken(token));
  return !!key?.revokedAt && !!key.deviceId && getDevice(key.deviceId)?.status === 'revoked';
}
