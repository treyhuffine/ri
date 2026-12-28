/**
 * The chats an update ended because someone asked for it now
 * (docs/always-on-spec.md 6.3). The server writes them down right before it
 * stops, and the next one to start takes the list and carries those chats on.
 * A file beside the database, since it's one short list that's read once.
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

export function endedChats(now = Date.now()): ReadonlySet<string> {
  try {
    const { at, chats } = EndedChatsSchema.parse(JSON.parse(fs.readFileSync(/* turbopackIgnore: true */ endedChatsPath(), 'utf8')));
    return new Set(now - Date.parse(at) < KEPT_MS ? chats : []);
  } catch { return new Set(); }
}

/** Once only: work that brings Ri down again isn't started a second time. */
export function takeEndedChats(now = Date.now()): ReadonlySet<string> {
  const chats = endedChats(now);
  fs.rmSync(/* turbopackIgnore: true */ endedChatsPath(), { force: true });
  return chats;
}
