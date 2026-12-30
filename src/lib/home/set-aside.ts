/**
 * Setting aside a home that was started by mistake (docs/homes-spec.md §3.1:
 * connecting must never silently create a home, and a first-run choice is
 * never a trap).
 *
 * Someone who meant to connect this device to their existing Ri, but
 * started a new one here, can connect instead as long as the new home is
 * still empty: no tasks, notes, agents, stream items or chats with anything
 * said in them, and onboarding not finished. An empty chat doesn't count: a
 * new home opens on its main chat, which makes one before anyone types (the
 * setup card is drawn, not stored). Its database and identity are moved into
 * `<root>/.set-aside/<time>/`. Nothing is deleted, and a home with anything
 * in it is never touched.
 */

import fs from 'node:fs';
import path from 'node:path';
import { getAppRoot, getDbPath, getMachineIdentityPath } from '@/lib/config/paths';
import { withSourceDatabase } from './source-db';

const COUNTED = ['tasks', 'notes', 'workspaces', 'stream', 'chat_sessions'] as const;

export function describeHomeUse(): { unused: boolean; counts: Record<string, number>; onboarded: boolean } {
  return withSourceDatabase(getDbPath(), (db) => {
    const tables = new Set(
      (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map((t) => t.name),
    );
    const counts: Record<string, number> = {};
    for (const t of COUNTED) {
      if (!tables.has(t)) {
        counts[t] = 0;
      } else if (t === 'chat_sessions' && tables.has('chat_events')) {
        counts[t] = (
          db
            .prepare('SELECT count(*) AS n FROM chat_sessions s WHERE EXISTS (SELECT 1 FROM chat_events e WHERE e.session_id = s.id)')
            .get() as { n: number }
        ).n;
      } else {
        counts[t] = (db.prepare(`SELECT count(*) AS n FROM "${t}"`).get() as { n: number }).n;
      }
    }
    const onboarded = tables.has('user_state')
      ? Boolean((db.prepare('SELECT onboarded_at FROM user_state LIMIT 1').get() as { onboarded_at: string | null } | undefined)?.onboarded_at)
      : false;
    return { unused: !onboarded && Object.values(counts).every((n) => n === 0), counts, onboarded };
  });
}

/** Move an unused home's database and identity aside. Returns where they went. */
export function setAsideUnusedHome(): string {
  const use = describeHomeUse();
  if (!use.unused) throw new Error('This home has data in it, so it was left as it is.');
  const dest = path.join(getAppRoot(), '.set-aside', new Date().toISOString().replace(/[:.]/g, '-'));
  fs.mkdirSync(dest, { recursive: true, mode: 0o700 });
  const db = getDbPath();
  for (const file of [db, `${db}-wal`, `${db}-shm`, getMachineIdentityPath()]) {
    if (fs.existsSync(file)) fs.renameSync(file, path.join(dest, path.basename(file)));
  }
  return dest;
}
