/**
 * This Home's own pair of keys, which lock the sign-ins that come from the
 * person's other computers and the record of them here. Made the first time
 * they're needed, in a private file under `.config`, so a backup never has it.
 */
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { atomicWriteFile } from '@/lib/config/atomic-write';
import { getConfigDir } from '@/lib/config/paths';
import { processState } from '@/lib/process-state';
import { fingerprintOf, makeKeys, secretBetween, type KeyPair } from './lock';

const known = processState('browser.home-keys', () => new Map<string, KeyPair>());

/** Null when there are none yet. Throws for a file that isn't a working pair. */
function read(file: string): KeyPair | null {
  let text: string;
  try { text = fs.readFileSync(/* turbopackIgnore: true */ file, 'utf8'); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; throw error; }
  const keys = JSON.parse(text) as KeyPair;
  secretBetween(keys, keys.publicKey);
  return keys;
}

/** `ri pair` can want them in the same moment as the server. Whoever is second takes what's there. */
function make(file: string): KeyPair {
  const mine = `${file}.${randomUUID()}.new`;
  atomicWriteFile(mine, JSON.stringify(makeKeys()));
  try { fs.linkSync(/* turbopackIgnore: true */ mine, /* turbopackIgnore: true */ file); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
  finally { fs.rmSync(/* turbopackIgnore: true */ mine, { force: true }); }
  return read(file)!;
}

export function homeKeys(): KeyPair {
  const file = path.join(/* turbopackIgnore: true */ getConfigDir(), 'sign-ins-key.json');
  let keys = known.get(file);
  if (!keys) {
    try { keys = read(file) ?? make(file); }
    catch (error) {
      console.warn('[browser] The key for sign-ins could not be used, so there is a new one. Connected computers ask again:', error instanceof Error ? error.message : error);
      keys = makeKeys();
      atomicWriteFile(file, JSON.stringify(keys));
    }
    known.set(file, keys);
  }
  return keys;
}

/** What a pairing link carries, so a computer can tell this Home's key from anyone else's. */
export const homeFingerprint = (): string => fingerprintOf(homeKeys().publicKey);
