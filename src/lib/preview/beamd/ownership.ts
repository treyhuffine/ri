import { hasPrivatePermissions } from '@/lib/config/private-paths';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import Database from 'better-sqlite3';
import { beamdList, beamdOpen, beamdClose, BeamdCliError } from './cli';

async function exclusive<T>(operation: () => Promise<T>) {
  const directory = path.join(os.tmpdir(), `ri-beamd-${process.getuid?.() ?? 'user'}`);
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const stat = fs.lstatSync(directory);
  if (!stat.isDirectory() || stat.isSymbolicLink() || (process.getuid && stat.uid !== process.getuid()) || !hasPrivatePermissions(stat)) throw new Error('Unsafe tunnel coordination directory');
  const lock = new Database(path.join(directory, 'ownership.sqlite'), { timeout: 0 });
  try {
    // A list plus open can take 33 seconds. Never wait synchronously on
    // another call in this process, which needs the event loop to unlock.
    const deadline = Date.now() + 40_000;
    for (let wait = 25; ; wait = Math.min(500, wait * 2)) {
      try { lock.exec('BEGIN IMMEDIATE'); break; }
      catch (error) {
        if ((error as { code?: string }).code !== 'SQLITE_BUSY' || Date.now() >= deadline) throw error;
        await delay(wait);
      }
    }
    return await operation();
  } finally { lock.close(); }
}
/** The account is shared by app homes and previews. A name alone does not
 * authorize retargeting or closing another backend's live tunnel. */
export async function openOwnedTunnel(port: number, name: string, cwd?: string) {
  return exclusive(async () => {
    const existing = (await beamdList({ cwd })).find(tunnel => tunnel.name === name);
    if (existing && existing.port !== port) throw new BeamdCliError('beamd_destination_conflict', 'This tunnel points to another local server. Choose a different name.', '', null);
    const opened = existing?.healthy ? existing : await beamdOpen(port, name, { cwd });
    if (opened.port !== port || opened.name !== name) throw new BeamdCliError('beamd_destination_conflict', 'The tunnel does not target the requested service.', '', null);
    return opened;
  });
}
export async function closeOwnedTunnel(port: number, name: string, cwd?: string) {
  return exclusive(async () => {
    const existing = (await beamdList({ cwd })).find(tunnel => tunnel.name === name);
    if (existing?.port === port) await beamdClose(name, { cwd });
  });
}
