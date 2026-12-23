/**
 * Folders being restored on this device, and whoever has to wait for them
 * (docs/turn-changes-and-restore.md, "Who else might be writing").
 *
 * Checking and reserving happen in one tick, and so do checking and starting
 * a turn, so neither can slip in behind the other. This stops only Ri's own
 * work. Another editor is caught by reading each file again before it's
 * replaced.
 */

import { processState } from '@/lib/process-state';
import { overlaps } from './roots';

export interface Reservation {
  /** The restore holding it. */
  id: string;
  /** Canonical paths. */
  paths: string[];
  /** It stopped partway and waits for a person, so nobody should wait on it. */
  stuck: boolean;
  settled: Promise<void>;
}
interface Held extends Reservation {
  settle: () => void;
}

const held = processState('turn-snapshots.reservations', () => new Map<string, Held>());

export class FolderReservedError extends Error {
  readonly code = 'folder_reserved';
  constructor(readonly stuck: boolean) {
    super(stuck
      ? "A restore in this folder didn't finish. Open the chat it was started from and choose what to do with its files."
      : 'Files in this folder are being restored. Try again in a moment.');
    this.name = 'FolderReservedError';
  }
}

export function reservationOver(paths: readonly string[], except?: string): Reservation | null {
  for (const each of held.values()) {
    if (each.id !== except && each.paths.some((a) => paths.some((b) => overlaps(a, b)))) return each;
  }
  return null;
}

/** Hold these folders. The caller has already checked, in this same tick, that nobody is writing there. */
export function reserve(id: string, paths: readonly string[], stuck = false): void {
  const other = reservationOver(paths, id);
  if (other) throw new FolderReservedError(other.stuck);
  release(id);
  const { promise, resolve } = Promise.withResolvers<void>();
  held.set(id, { id, paths: [...paths], stuck, settled: promise, settle: resolve });
}

/** Keep holding them, and tell everyone waiting that it needs a person. */
export function markStuck(id: string): void {
  const current = held.get(id);
  if (!current || current.stuck) return;
  current.stuck = true;
  current.settle();
}

export function release(id: string): void {
  const current = held.get(id);
  held.delete(id);
  current?.settle();
}

/** Whether any folder here is held at all, which is almost never. */
export const anyReserved = (): boolean => held.size > 0;

/** Refuse a change to a reserved folder. */
export function assertNotReserved(paths: readonly string[]): void {
  const current = reservationOver(paths);
  if (current) throw new FolderReservedError(current.stuck);
}

/** How long a message waits for a restore, which normally takes a second. */
export const RESERVATION_WAIT_MS = 60_000;

/** Wait until nobody is restoring these folders. Returns in the tick they're free. */
export async function whenNotReserved(paths: readonly string[], waitMs = RESERVATION_WAIT_MS): Promise<void> {
  const deadline = Date.now() + waitMs;
  for (;;) {
    const current = reservationOver(paths);
    if (!current) return;
    const left = deadline - Date.now();
    if (current.stuck || left <= 0) throw new FolderReservedError(current.stuck);
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([current.settled, new Promise((resolve) => { timer = setTimeout(resolve, left); })]);
    clearTimeout(timer);
  }
}

/** For tests. */
export function _resetReservations(): void {
  for (const id of [...held.keys()]) release(id);
}
