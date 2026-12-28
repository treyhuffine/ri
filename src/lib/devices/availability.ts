import { formatCompactRelative } from '@/lib/utils/relative-time';
import type { DeviceView } from './contracts';

/**
 * Whether a computer that runs agents can take work right now, as one dot
 * and a few words. Every place that shows it (the space menu's Computers,
 * Settings, Devices) reads it from here, so they never disagree.
 *
 * - The Home is online whenever anyone can ask: the list came from it.
 * - Asleep only when the computer said so. Silence is offline, never asleep
 *   (docs/homes-spec.md §3.5).
 * - An old worker the Home can't send work to needs an update, connected
 *   or not.
 */
export type DeviceAvailability = 'online' | 'asleep' | 'offline' | 'update';

export interface DeviceStatus {
  availability: DeviceAvailability;
  label: string;
}

type StatusInput = Pick<DeviceView, 'isHome' | 'runsAgents' | 'lastSeenAt' | 'worker'>;

/** Null for a device that doesn't run agents: a phone or a browser is a window, with nothing to be available for. */
export function deviceStatus(device: StatusInput): DeviceStatus | null {
  if (device.isHome) return device.runsAgents ? { availability: 'online', label: 'Online' } : null;
  const worker = device.worker;
  if (!worker?.enrolled) return null;
  if (worker.compatibility?.state === 'update-required') {
    return { availability: 'update', label: worker.compatibility.reason ?? 'Needs an update' };
  }
  if (worker.connected) return { availability: 'online', label: 'Online' };
  if (worker.reportedState === 'asleep') return { availability: 'asleep', label: 'Asleep' };
  return { availability: 'offline', label: offlineLabel(device.lastSeenAt) };
}

function offlineLabel(lastSeenAt: string | null): string {
  return since('Offline, last seen', lastSeenAt, 'Offline', 'Offline, seen just now');
}

/** "Last active 2h ago" for a phone or browser, from the latest of its report and its keys' use. */
export function lastActiveLabel(at: string | null): string {
  return since('Last active', at, 'Never signed in', 'Active just now');
}

function since(prefix: string, at: string | null, never: string, justNow: string): string {
  const ago = formatCompactRelative(at);
  if (!ago) return never;
  if (ago === 'now') return justNow;
  // "2h" reads as "2h ago". A date past four weeks ("Mar 12") stands alone.
  return /^\d/.test(ago) ? `${prefix} ${ago} ago` : `${prefix} ${ago}`;
}

/**
 * The line under a computer's name, wherever computers are listed: Home for
 * the Home (its green dot says the rest), otherwise whether it can take work,
 * then This computer for the one you're on.
 */
export function computerLine(device: StatusInput & Pick<DeviceView, 'isThisDevice'> & Partial<Pick<DeviceView, 'newChatsDefault'>>): string {
  const parts = [device.isHome ? 'Home' : (deviceStatus(device)?.label ?? '')];
  if (device.newChatsDefault) parts.push('Default for new chats');
  if (device.isThisDevice) parts.push('This computer');
  return parts.filter(Boolean).join(' · ');
}

/**
 * The computers worth a dot: the Home and every computer that runs agents,
 * Home first, then in the order they were added. Revoked ones are gone.
 */
export function computersThatRunAgents<T extends Pick<DeviceView, 'isHome' | 'runsAgents' | 'status'>>(devices: readonly T[]): T[] {
  const computers = devices.filter((d) => d.status === 'active' && d.runsAgents);
  return [...computers.filter((d) => d.isHome), ...computers.filter((d) => !d.isHome)];
}
