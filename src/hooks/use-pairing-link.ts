import { useEffect, useState } from 'react';
import { useDevices, type DeviceView } from '@/hooks/use-devices';
import { devicesApi, type PairDeviceResponse } from '@/lib/api/devices';

/** A pairing that's a link to open, as every device but a script gets. */
export type LinkPairing = Extract<PairDeviceResponse, { type: 'link' }>;

/**
 * What became of a pairing link on screen. It works once, for 30 minutes, so
 * a QR code left up after either does nothing. The key a link makes has the
 * link's id, and the home says when a device changes, so this knows by itself.
 */
export function usePairingLink(pairing: LinkPairing | null): { paired: DeviceView | null; expired: boolean } {
  const { data: devices } = useDevices();
  const paired = (pairing && devices?.find((device) => device.keys.some((key) => key.id === pairing.id))) ?? null;

  const id = pairing?.id ?? null;
  const expiresAt = pairing ? Date.parse(pairing.expiresAt) : 0;
  const [expired, setExpired] = useState(() => (id && expiresAt <= Date.now() ? id : null));
  useEffect(() => {
    if (!id) return;
    const timer = setTimeout(() => setExpired(id), Math.max(0, expiresAt - Date.now()));
    return () => clearTimeout(timer);
  }, [id, expiresAt]);

  return { paired, expired: !paired && id !== null && expired === id };
}

/** A link for this device: another way in when it's already here, else its first. */
export function makePairingLink({ id, name, kind }: LinkPairing['device']): Promise<PairDeviceResponse> {
  return id ? devicesApi.addKey(id) : devicesApi.pair({ name, kind });
}
