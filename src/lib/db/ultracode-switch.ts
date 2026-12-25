import type Database from 'better-sqlite3';

/**
 * Moving Ultracode out of the effort column.
 *
 * It was saved as Claude's top effort, `ultra`, until Claude Code 2.1.284 made
 * it a switch on top of any effort (`src/lib/harness/ultracode.ts`). `ultra`
 * always ran as Extra high with Ultracode on, so at boot every Claude chat,
 * schedule and default still saved that way becomes exactly that. Codex's
 * `ultra` is a real effort level and stays.
 *
 * Raw handle only, like the other boot steps in `db/index.ts`: no queries.ts,
 * no getDb(). `updated_at` is left alone, since nobody changed these.
 * Retire at the next baseline squash.
 */
const COLUMNS = [
  { table: 'chat_sessions', harness: 'harness', effort: 'effort', ultracode: 'ultracode' },
  { table: 'triggers', harness: 'harness', effort: 'effort', ultracode: 'ultracode' },
  { table: 'harness_settings', harness: 'harness', effort: 'default_effort', ultracode: 'default_ultracode' },
  { table: 'user_state', harness: 'default_harness', effort: 'default_effort', ultracode: 'default_ultracode' },
] as const;

/**
 * Idempotent, and cheap when there's nothing to move (one scan of
 * `chat_sessions`, about 2 ms for a few thousand chats), which is every boot
 * after the first.
 */
export function moveUltraToSwitch(sqlite: Database.Database): void {
  // A database being rebuilt stops at the baseline first, before these columns.
  const added = sqlite.prepare("SELECT 1 FROM pragma_table_info('chat_sessions') WHERE name = 'ultracode'").get();
  if (!added) return;
  for (const { table, harness, effort, ultracode } of COLUMNS) {
    sqlite.prepare(`UPDATE ${table} SET ${effort} = 'xhigh', ${ultracode} = 1 WHERE ${harness} = 'claude' AND ${effort} = 'ultra'`).run();
  }
}
