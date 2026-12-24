/** In-process locks for the snapshot stores. One process owns a store, so nothing wider is needed. */

import { processState } from '@/lib/process-state';

interface Waiting {
  exclusive: boolean;
  start: () => void;
}
interface Lock {
  shared: number;
  exclusive: boolean;
  waiting: Waiting[];
  /** Told when somebody starts waiting on work that would rather stop than hold them up. */
  onWaiting?: () => void;
}

const locks = processState('turn-snapshots.locks', () => new Map<string, Lock>());

function advance(name: string, lock: Lock): void {
  while (lock.waiting.length > 0) {
    const next = lock.waiting[0]!;
    if (lock.exclusive || (next.exclusive && lock.shared > 0)) return;
    lock.waiting.shift();
    if (next.exclusive) lock.exclusive = true;
    else lock.shared++;
    next.start();
  }
  if (!lock.exclusive && lock.shared === 0) locks.delete(name);
}

/**
 * Run `work` holding `name`, alone or beside other shared holders. First come,
 * first served. `onWaiting` lets housekeeping step aside for a capture.
 */
export async function withLock<T>(name: string, mode: 'shared' | 'exclusive', work: () => Promise<T>, onWaiting?: () => void): Promise<T> {
  let lock = locks.get(name);
  if (!lock) locks.set(name, (lock = { shared: 0, exclusive: false, waiting: [] }));
  const held = lock;
  await new Promise<void>((start) => {
    held.waiting.push({ exclusive: mode === 'exclusive', start });
    if (held.onWaiting) held.onWaiting();
    advance(name, held);
  });
  if (onWaiting) held.onWaiting = onWaiting;
  if (onWaiting && held.waiting.length > 0) onWaiting();
  try {
    return await work();
  } finally {
    if (onWaiting) held.onWaiting = undefined;
    if (mode === 'exclusive') held.exclusive = false;
    else held.shared--;
    advance(name, held);
  }
}
