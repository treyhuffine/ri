import { expect, it } from 'vitest';
import Database from 'better-sqlite3';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runMigrations } from './migrate';
import { moveUltraToSwitch } from './ultracode-switch';

it('turns Claude’s saved ultra into Extra high with Ultracode on, and leaves everything else alone', () => {
  const source = path.resolve(__dirname, '../../../drizzle');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ri-ultracode-switch-'));
  const db = new Database(':memory:');
  try {
    const journal = JSON.parse(fs.readFileSync(path.join(source, 'meta/_journal.json'), 'utf8')) as { entries: Array<{ tag: string }> };
    const added = journal.entries.findIndex(entry => entry.tag === '0057_ultracode-switch');
    expect(added).toBeGreaterThan(0);
    const entries = journal.entries.slice(0, added + 1);
    fs.mkdirSync(path.join(dir, 'meta'));
    for (const entry of entries) fs.copyFileSync(path.join(source, `${entry.tag}.sql`), path.join(dir, `${entry.tag}.sql`));
    const journalFile = path.join(dir, 'meta/_journal.json');
    fs.writeFileSync(journalFile, JSON.stringify({ ...journal, entries: entries.slice(0, -1) }));
    db.pragma('foreign_keys = ON');
    runMigrations(db, dir);

    // A home from before the switch, where Ultracode was Claude's top effort.
    db.exec(`
      INSERT OR REPLACE INTO user_state(id, default_harness, default_model, default_effort) VALUES (1, 'claude', 'opus', 'ultra');
      INSERT OR REPLACE INTO harness_settings(id, harness, enabled_models, default_model, default_effort, updated_at)
        VALUES ('settings-claude', 'claude', '["opus"]', 'opus', 'ultra', '2026-12-01 09:00:00'), ('settings-codex', 'codex', '["sol"]', 'sol', 'ultra', '2026-12-01 09:00:00');
      INSERT INTO chat_sessions(rowid, id, harness, type, status, permission_mode, effort, updated_at)
        VALUES (11, 'claude-ultra', 'claude', 'execution', 'active', 'ask', 'ultra', '2026-12-01 09:00:00'),
               (12, 'claude-max', 'claude', 'execution', 'archived', 'ask', 'max', '2026-12-01 09:00:00'),
               (13, 'codex-ultra', 'codex', 'execution', 'active', 'ask', 'ultra', '2026-12-01 09:00:00'),
               (14, 'no-effort', 'claude', 'content', 'active', 'ask', NULL, '2026-12-01 09:00:00');
      INSERT INTO triggers(rowid, id, name, enabled, harness, target_kind, prompt, kind, concurrency_policy, catch_up_policy, max_catch_up_runs, effort)
        VALUES (21, 'claude-job', 'Nightly', 1, 'claude', 'coordinator', 'Go', 'manual', 'skip', 'skip', 1, 'ultra'),
               (22, 'codex-job', 'Hourly', 1, 'codex', 'coordinator', 'Go', 'manual', 'skip', 'skip', 1, 'ultra');
    `);
    const all = (table: string) => db.prepare(`SELECT rowid, * FROM "${table}" ORDER BY rowid`).all() as Array<Record<string, unknown>>;
    const before = Object.fromEntries(['chat_sessions', 'triggers', 'harness_settings', 'user_state'].map(table => [table, all(table)]));

    // Rebuilding an old database stops at the baseline, before the column exists.
    moveUltraToSwitch(db);
    for (const table of Object.keys(before)) expect(all(table)).toEqual(before[table]);

    fs.writeFileSync(journalFile, JSON.stringify({ ...journal, entries }));
    expect(runMigrations(db, dir)).toEqual({ applied: 1 });
    moveUltraToSwitch(db);

    const [ultracode, defaultUltracode] = [{ effort: 'xhigh', ultracode: 1 }, { default_effort: 'xhigh', default_ultracode: 1 }];
    const moved: Record<string, object> = { 'claude-ultra': ultracode, 'claude-job': ultracode, 'settings-claude': defaultUltracode, '1': defaultUltracode };
    const after = Object.fromEntries(Object.entries(before).map(([table, rows]) => [table, rows.map(row => ({
      ...row,
      ...(table === 'chat_sessions' || table === 'triggers' ? { ultracode: null } : { default_ultracode: null }),
      ...moved[String(row.id)],
    }))]));
    for (const table of Object.keys(after)) expect(all(table)).toEqual(after[table]);

    // Every later start finds nothing to move, so turning it off sticks.
    db.exec("UPDATE chat_sessions SET ultracode = 0 WHERE id = 'claude-ultra'");
    moveUltraToSwitch(db);
    expect(db.prepare("SELECT effort, ultracode FROM chat_sessions WHERE id = 'claude-ultra'").get()).toEqual({ effort: 'xhigh', ultracode: 0 });
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
