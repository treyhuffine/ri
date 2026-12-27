/**
 * The chats an update ended because someone asked for it now
 * (docs/always-on-spec.md 6.3). The server writes them down right before it
 * stops, and the next one to start takes the list and carries those chats on.
 * A file beside the database, because the next server is another process, and
 * putting back the snapshot after a failed update would undo a row.
 */
import fs from 'node:fs';
import { z } from 'zod';
import { atomicWriteFile } from '@/lib/config/atomic-file';
import { getDbPath } from '@/lib/config/paths';
import { canonical } from './paths';

const EndedChatsSchema = z.object({ at: z.string(), chats: z.array(z.string()) });
/** A Home that stayed off longer than this comes back to work nobody expects to start by itself. */
const KEPT_MS = 24 * 60 * 60_000;
const endedChatsPath = () => `${canonical(getDbPath())}.ended-chats.json`;

export function saveEndedChats(chats: string[], now = Date.now()) {
  if (chats.length) atomicWriteFile(endedChatsPath(), JSON.stringify({ at: new Date(now).toISOString(), chats }));
}

/** Once only: work that brings Ri down again isn't started a second time. */
export function takeEndedChats(now = Date.now()): ReadonlySet<string> {
  const file = endedChatsPath();
  try {
    const { at, chats } = EndedChatsSchema.parse(JSON.parse(fs.readFileSync(/* turbopackIgnore: true */ file, 'utf8')));
    return new Set(now - Date.parse(at) < KEPT_MS ? chats : []);
  } catch { return new Set(); }
  finally { fs.rmSync(/* turbopackIgnore: true */ file, { force: true }); }
}
