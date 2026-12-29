/**
 * How long snapshots are kept on their device, and clearing up after them
 * (docs/turn-changes-and-restore.md, "Storage").
 */

import fs from 'node:fs';
import path from 'node:path';
import { storeGitOk } from './git';
import { withLock } from './locks';
import { snapshotsDir, storeDir } from './store';

export const KEEP_MS = 30 * 24 * 60 * 60 * 1000;
export const KEEP_BYTES = 5 * 1024 ** 3;
/** Loose objects past this are packed. */
const LOOSE_OBJECTS = 4_000;

interface KeptRef {
  store: string;
  name: string;
  kind: 'turns' | 'restores';
  /** The window or restore it belongs to. */
  owner: string;
  unit: string;
  madeAt: number;
}

/** Window and restore ids are UUIDv7, which start with when they were made. Anything else counts as old. */
export function madeAt(id: string): number {
  const hex = id.replaceAll('-', '');
  return /^[0-9a-f]{12}7/i.test(hex) ? parseInt(hex.slice(0, 12), 16) : 0;
}

export function listStores(): string[] {
  try {
    return fs.readdirSync(/* turbopackIgnore: true */ path.join(/* turbopackIgnore: true */ snapshotsDir(), 'stores'))
      .flatMap((name) => /^([0-9a-f]{16})\.git$/.exec(name)?.[1] ?? []);
  } catch {
    return [];
  }
}

async function refsOf(store: string): Promise<KeptRef[]> {
  // A listing that failed must never read as an empty store, which is removed.
  const out = await storeGitOk(['for-each-ref', '--format=%(refname)', 'refs/ri/turns', 'refs/ri/restores'], { gitDir: storeDir(store) });
  return out.toString('utf8').split('\n').filter(Boolean).map((name) => {
    const [, , kind, owner, unit] = name.split('/') as [string, string, 'turns' | 'restores', string, string];
    return { store, name, kind, owner, unit, madeAt: madeAt(owner) };
  });
}

/** Remove refs. What only they named goes with the next tidy. */
export async function deleteRefs(store: string, names: readonly string[]): Promise<void> {
  if (names.length === 0) return;
  await storeGitOk(['update-ref', '--stdin'], { gitDir: storeDir(store), input: names.map((name) => `delete ${name}\n`).join('') });
}

/** Forget a window that turned out not to happen. */
export async function dropWindow(store: string, unit: string, windowId: string): Promise<void> {
  const prefix = `refs/ri/turns/${windowId}/${unit}/`;
  await deleteRefs(store, (await refsOf(store)).filter((ref) => ref.name.startsWith(prefix)).map((ref) => ref.name));
}

async function sizeOf(store: string): Promise<{ bytes: number; loose: number }> {
  const out = (await storeGitOk(['count-objects', '-v'], { gitDir: storeDir(store) })).toString('utf8');
  const value = (name: string) => Number(new RegExp(`^${name}: (\\d+)$`, 'm').exec(out)?.[1] ?? 0);
  return { bytes: (value('size') + value('size-pack')) * 1024, loose: value('count') };
}

/** Pack a store and drop what nothing names. Steps aside for a capture, and is safe to stop at any point. */
async function tidy(store: string): Promise<void> {
  const stop = new AbortController();
  await withLock(`store:${store}`, 'exclusive', async () => {
    const gitDir = storeDir(store);
    // Looked at again now that nobody else can add one: a turn may have begun meanwhile.
    const refs = await refsOf(store);
    const indexes = path.join(/* turbopackIgnore: true */ gitDir, 'ri-index');
    const used = new Set(refs.map((ref) => ref.unit));
    const units = (await fs.promises.readdir(/* turbopackIgnore: true */ indexes).catch(() => [])).filter((name) => /^[0-9a-f]{16}$/.test(name));
    if (used.size === 0) {
      // Nothing left in it. The marker goes first, so half a store is never opened.
      await fs.promises.rm(/* turbopackIgnore: true */ path.join(/* turbopackIgnore: true */ gitDir, 'ri-store.json'), { force: true });
      await fs.promises.rm(/* turbopackIgnore: true */ gitDir, { recursive: true, force: true });
      return;
    }
    for (const unit of units.filter((name) => !used.has(name))) {
      await fs.promises.rm(/* turbopackIgnore: true */ path.join(/* turbopackIgnore: true */ indexes, unit), { force: true });
      await deleteRefs(store, [`refs/ri/index/${unit}`]);
    }
    await storeGitOk(['repack', '-a', '-d', '-q', '--threads=2'], { gitDir, signal: stop.signal });
    await storeGitOk(['prune', '--expire=now'], { gitDir, signal: stop.signal });
  }, () => stop.abort()).catch((error) => {
    if (!stop.signal.aborted) throw error;
  });
}

/**
 * Remove snapshots past their time, then the oldest turns while the stores
 * together are over their size. `active` are restores whose recovery snapshot
 * may still be needed, which are never removed.
 */
export async function cleanUpSnapshots(options: { now?: number; keepMs?: number; keepBytes?: number; active?: ReadonlySet<string> } = {}): Promise<{ removed: number; bytes: number }> {
  const { now = Date.now(), keepMs = KEEP_MS, keepBytes = KEEP_BYTES, active = new Set<string>() } = options;
  const kept = new Map<string, KeptRef[]>();
  const sizes = new Map<string, number>();
  let removed = 0;
  const drop = async (store: string, gone: KeptRef[]) => {
    if (gone.length === 0) return;
    await deleteRefs(store, gone.map((ref) => ref.name));
    kept.set(store, kept.get(store)!.filter((ref) => !gone.includes(ref)));
    removed += gone.length;
  };
  for (const store of listStores()) {
    try {
      const refs = await refsOf(store);
      kept.set(store, refs);
      const old = refs.filter((ref) => now - ref.madeAt > keepMs && !(ref.kind === 'restores' && active.has(ref.owner)));
      await drop(store, old);
      const size = await sizeOf(store);
      if (old.length > 0 || size.loose > LOOSE_OBJECTS || kept.get(store)!.length === 0) await tidy(store);
      if (listStores().includes(store)) sizes.set(store, (await sizeOf(store)).bytes);
    } catch (error) {
      // One that can't be read is left alone, and doesn't keep the others from being cleared.
      console.warn(`[turn-snapshots] couldn't clear out store ${store}:`, error);
    }
  }
  const total = () => [...sizes.values()].reduce((sum, each) => sum + each, 0);
  // A quarter at a time: how much a window frees is only known once it's gone.
  for (let round = 0; round < 8 && total() > keepBytes; round++) {
    const turns = [...kept.values()].flat().filter((ref) => ref.kind === 'turns').sort((a, b) => a.madeAt - b.madeAt);
    if (turns.length === 0) break;
    const cutoff = turns[Math.ceil(turns.length / 4) - 1]!.madeAt;
    for (const store of [...sizes.keys()]) {
      const gone = kept.get(store)!.filter((ref) => ref.kind === 'turns' && ref.madeAt <= cutoff);
      if (gone.length === 0) continue;
      await drop(store, gone);
      await tidy(store);
      if (listStores().includes(store)) sizes.set(store, (await sizeOf(store)).bytes);
      else sizes.delete(store);
    }
  }
  return { removed, bytes: total() };
}
