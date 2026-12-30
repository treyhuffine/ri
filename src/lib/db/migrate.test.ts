import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate as drizzleMigrate } from 'drizzle-orm/better-sqlite3/migrator';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { readMigrationFiles } from 'drizzle-orm/migrator';
import { keepsRows, MigrationCompatibilityError, MigrationForeignKeyError, MigrationHistoryError, runMigrations } from './migrate';

/**
 * runMigrations exists because Drizzle's migrator applies migrations inside a
 * transaction with foreign keys ON, where a table rebuild cascades into its
 * children. These tests pin the three properties that matter: rebuilds don't
 * cascade, new dangling references roll back, and bookkeeping stays
 * interchangeable with Drizzle's own runner.
 */

let dir: string;
let sqlite: Database.Database;
let entries: Array<{ tag: string; sql: string }>;

function writeMigrations() {
  fs.mkdirSync(path.join(dir, 'meta'), { recursive: true });
  const journal = {
    version: '7',
    dialect: 'sqlite',
    entries: entries.map((e, idx) => ({
      idx,
      version: '6',
      when: 1_000_000 + idx,
      tag: e.tag,
      breakpoints: true,
    })),
  };
  fs.writeFileSync(path.join(dir, 'meta', '_journal.json'), JSON.stringify(journal));
  for (const e of entries) fs.writeFileSync(path.join(dir, `${e.tag}.sql`), e.sql);
}

function addMigration(tag: string, statements: string[]) {
  entries.push({ tag, sql: statements.join('\n--> statement-breakpoint\n') });
  writeMigrations();
}

const BASE = [
  `CREATE TABLE parent (id text PRIMARY KEY NOT NULL, obsolete text)`,
  `CREATE TABLE child (
     id text PRIMARY KEY NOT NULL,
     parent_id text NOT NULL REFERENCES parent(id) ON DELETE CASCADE
   )`,
  `INSERT INTO parent (id, obsolete) VALUES ('p1', 'x'), ('p2', 'y')`,
  `INSERT INTO child (id, parent_id) VALUES ('c1', 'p1'), ('c2', 'p1'), ('c3', 'p2')`,
];

// The shape drizzle-kit emits for a SQLite rebuild, PRAGMAs included. The
// PRAGMAs are no-ops inside the migration transaction, which is the point.
const REBUILD_PARENT = [
  `PRAGMA foreign_keys=OFF`,
  `CREATE TABLE __new_parent (id text PRIMARY KEY NOT NULL)`,
  `INSERT INTO __new_parent (rowid, id) SELECT rowid, id FROM parent`,
  `DROP TABLE parent`,
  `ALTER TABLE __new_parent RENAME TO parent`,
  `PRAGMA foreign_keys=ON`,
];

function foreignKeysOn(): boolean {
  return (sqlite.pragma('foreign_keys', { simple: true }) as number) === 1;
}

function appliedCount(): number {
  if (!sqlite.prepare("SELECT 1 FROM sqlite_master WHERE name = '__drizzle_migrations'").get()) return 0;
  return (sqlite.prepare('SELECT count(*) AS n FROM "__drizzle_migrations"').get() as { n: number }).n;
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ri-migrate-'));
  sqlite = new Database(path.join(dir, 'test.db'));
  sqlite.pragma('foreign_keys = ON');
  entries = [];
  addMigration('0000_base', BASE);
});

afterEach(() => {
  sqlite.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

/** A migrations folder whose history starts over at `when`: a collapsed baseline. */
function writeBaselineFolder(when: number, statements: string[]): string {
  const folder = fs.mkdtempSync(path.join(dir, 'baseline-'));
  fs.mkdirSync(path.join(folder, 'meta'));
  const journal = { version: '7', dialect: 'sqlite', entries: [{ idx: 0, version: '6', when, tag: '0000_new_baseline', breakpoints: true }] };
  fs.writeFileSync(path.join(folder, 'meta', '_journal.json'), JSON.stringify(journal));
  fs.writeFileSync(path.join(folder, '0000_new_baseline.sql'), statements.join('\n--> statement-breakpoint\n'));
  return folder;
}

describe('runMigrations', () => {
  it('refuses a database newer than the binary without changing it', () => {
    runMigrations(sqlite, dir);
    addMigration('0001_new', ['ALTER TABLE parent ADD COLUMN future text']);
    runMigrations(sqlite, dir);
    entries.pop();
    writeMigrations();
    expect(() => runMigrations(sqlite, dir)).toThrow(MigrationCompatibilityError);
    expect(appliedCount()).toBe(2);
    expect(foreignKeysOn()).toBe(true);
  });

  it('refuses changed historical SQL and gaps even when the last timestamp matches', () => {
    addMigration('0001_new', ['ALTER TABLE parent ADD COLUMN future text']);
    runMigrations(sqlite, dir);
    const hash = sqlite.prepare('SELECT hash FROM __drizzle_migrations ORDER BY created_at LIMIT 1').pluck().get();
    sqlite.prepare('UPDATE __drizzle_migrations SET hash = ? WHERE created_at = ?').run('changed', 1_000_000);
    expect(() => runMigrations(sqlite, dir)).toThrow(MigrationCompatibilityError);
    sqlite.prepare('UPDATE __drizzle_migrations SET hash = ? WHERE created_at = ?').run(hash, 1_000_000);
    sqlite.prepare('DELETE FROM __drizzle_migrations WHERE created_at = ?').run(1_000_000);
    expect(() => runMigrations(sqlite, dir)).toThrow(MigrationCompatibilityError);
  });

  it('does not create a migration journal on an unrecognized populated database', () => {
    sqlite.exec('CREATE TABLE unknown_data (value TEXT)');
    expect(() => runMigrations(sqlite, dir)).toThrow(MigrationHistoryError);
    expect(sqlite.prepare("SELECT 1 FROM sqlite_master WHERE name = '__drizzle_migrations'").get()).toBeUndefined();
  });
  it('rebuilds a parent table without cascading into its children', () => {
    runMigrations(sqlite, dir);
    const rowidsBefore = sqlite.prepare('SELECT rowid, id FROM parent ORDER BY id').all();

    addMigration('0001_rebuild', REBUILD_PARENT);
    expect(runMigrations(sqlite, dir)).toEqual({ applied: 1 });

    expect(sqlite.prepare('SELECT id FROM child ORDER BY id').pluck().all()).toEqual(['c1', 'c2', 'c3']);
    expect(sqlite.prepare('SELECT rowid, id FROM parent ORDER BY id').all()).toEqual(rowidsBefore);
    const columns = sqlite.prepare(`SELECT name FROM pragma_table_info('parent')`).pluck().all();
    expect(columns).toEqual(['id']);
  });

  it('shows why: the same rebuild under Drizzle\'s migrator deletes the children', () => {
    // Guards the premise. If Drizzle ever stops cascading here, runMigrations
    // can go back to being a plain migrate() call.
    runMigrations(sqlite, dir);
    addMigration('0001_rebuild', REBUILD_PARENT);

    drizzleMigrate(drizzle(sqlite), { migrationsFolder: dir });

    expect(sqlite.prepare('SELECT count(*) FROM child').pluck().get()).toBe(0);
  });

  it('rolls back a migration that leaves a dangling reference', () => {
    runMigrations(sqlite, dir);
    addMigration('0001_orphan', [`DELETE FROM parent WHERE id = 'p2'`]);

    expect(() => runMigrations(sqlite, dir)).toThrow(MigrationForeignKeyError);

    expect(sqlite.prepare('SELECT id FROM parent ORDER BY id').pluck().all()).toEqual(['p1', 'p2']);
    expect(appliedCount()).toBe(1);
    expect(foreignKeysOn()).toBe(true);
  });

  it('rolls back a dropped unique index that a link points at', () => {
    runMigrations(sqlite, dir);
    addMigration('0001_code', [
      `CREATE TABLE country (id text PRIMARY KEY NOT NULL, code text)`,
      `CREATE UNIQUE INDEX country_code ON country (code)`,
      `CREATE TABLE city (id text PRIMARY KEY NOT NULL, code text REFERENCES country(code))`,
    ]);
    runMigrations(sqlite, dir);
    addMigration('0002_drop', [`DROP INDEX country_code`]);

    expect(() => runMigrations(sqlite, dir)).toThrow('foreign key mismatch');

    expect(appliedCount()).toBe(2);
    expect(sqlite.prepare(`SELECT name FROM sqlite_master WHERE name = 'country_code'`).pluck().get()).toBe('country_code');
  });

  it('rolls back a generated column that links to nothing', () => {
    runMigrations(sqlite, dir);
    addMigration('0001_generated', [`ALTER TABLE child ADD other_parent text GENERATED ALWAYS AS ('gone') VIRTUAL REFERENCES parent(id)`]);

    expect(() => runMigrations(sqlite, dir)).toThrow(MigrationForeignKeyError);

    expect(appliedCount()).toBe(1);
  });

  it('does not block on violations that predate the migration', () => {
    runMigrations(sqlite, dir);
    sqlite.pragma('foreign_keys = OFF');
    sqlite.prepare(`INSERT INTO child (id, parent_id) VALUES ('c4', 'gone')`).run();
    sqlite.pragma('foreign_keys = ON');

    addMigration('0001_clear', [`UPDATE parent SET obsolete = NULL`]);
    expect(runMigrations(sqlite, dir)).toEqual({ applied: 1 });
  });

  it('scans for broken links only when a migration can touch existing rows', () => {
    runMigrations(sqlite, dir);
    const pragma = vi.spyOn(sqlite, 'pragma');
    const scans = () => pragma.mock.calls.filter(([sql]) => sql === 'foreign_key_check').length;
    expect(runMigrations(sqlite, dir)).toEqual({ applied: 0 });
    expect(scans()).toBe(0);

    addMigration('0001_add', [
      `ALTER TABLE child ADD note text`,
      `CREATE TABLE extra (id text PRIMARY KEY NOT NULL, child_id text REFERENCES child(id))`,
      `CREATE INDEX idx_extra_child ON extra (child_id)`,
    ]);
    expect(runMigrations(sqlite, dir)).toEqual({ applied: 1 });
    expect(scans()).toBe(0);

    // One statement that touches rows is enough, wherever it comes in the batch.
    addMigration('0002_add', [`ALTER TABLE extra ADD note text`]);
    addMigration('0003_clear', [`CREATE INDEX idx_extra_note ON extra (note)`, `UPDATE parent SET obsolete = NULL`]);
    expect(runMigrations(sqlite, dir)).toEqual({ applied: 2 });
    expect(scans()).toBe(2);
    pragma.mockRestore();
  });

  it('knows which statements leave existing rows as they were', () => {
    for (const sql of [
      'CREATE TABLE `t` (`id` text PRIMARY KEY NOT NULL, FOREIGN KEY (`id`) REFERENCES `p`(`id`));',
      'CREATE INDEX `i` ON `t` (`a`) WHERE ("t"."b" = \'x\');',
      'CREATE UNIQUE INDEX `i` ON `t` (`a`);',
      'ALTER TABLE `t` ADD `a` text;',
      'ALTER TABLE `t` ADD COLUMN `a` integer DEFAULT 0 NOT NULL;',
      'ALTER TABLE `t` ADD `a` text REFERENCES p(id) ON DELETE set null;',
      "ALTER TABLE `t` ADD `a` text GENERATED ALWAYS AS ('x') VIRTUAL;",
      'ALTER TABLE `t` RENAME COLUMN "a" TO "b";',
      'ALTER TABLE `t` DROP COLUMN `a`;',
    ]) expect(keepsRows(sql), sql).toBe(true);
    for (const sql of [
      ...REBUILD_PARENT.filter((statement) => !statement.startsWith('CREATE')),
      'UPDATE `t` SET `a` = 1;',
      'DELETE FROM `t`;',
      "ALTER TABLE `t` ADD `a` text DEFAULT 'gone' REFERENCES p(id);",
      "ALTER TABLE `t` ADD `a` text GENERATED ALWAYS AS ('gone') VIRTUAL REFERENCES p(id);",
      "ALTER TABLE `t` ADD `a` text AS ('gone') REFERENCES p(id);",
      // A unique index can be what a link points at.
      'DROP INDEX `i`;',
      'CREATE TRIGGER `x` AFTER INSERT ON `t` BEGIN SELECT 1; END;',
      // Two statements in one, and one this can't read.
      'CREATE INDEX `i` ON `t` (`a`);\nDELETE FROM `t`;',
      '-- a note\nCREATE INDEX `i` ON `t` (`a`);',
    ]) expect(keepsRows(sql), sql).toBe(false);
  });

  it('can count on SQLite to keep a column that a link points at', () => {
    const db = new Database(':memory:');
    db.exec(`CREATE TABLE p (id INTEGER PRIMARY KEY, code TEXT UNIQUE, name TEXT); CREATE TABLE c (id INTEGER PRIMARY KEY, code TEXT REFERENCES p(code), other TEXT);
      INSERT INTO p VALUES (1, 'a', 'A'); INSERT INTO c VALUES (1, 'a', 'x');`);
    for (const column of ['id', 'code']) expect(() => db.exec(`ALTER TABLE p DROP COLUMN ${column}`), column).toThrow();
    db.exec('ALTER TABLE p DROP COLUMN name');
    expect(db.pragma('foreign_key_check')).toEqual([]);
    db.exec('CREATE UNIQUE INDEX p_other ON p (code)');
    expect(() => db.exec('ALTER TABLE p DROP COLUMN code')).toThrow();
    db.close();
  });

  it('reads the migrations Ri has shipped', () => {
    const tags = (JSON.parse(fs.readFileSync('drizzle/meta/_journal.json', 'utf8')) as { entries: { tag: string }[] }).entries.map((entry) => entry.tag);
    const touching = readMigrationFiles({ migrationsFolder: 'drizzle' })
      .flatMap((migration, index) => (migration.sql.every(keepsRows) ? [] : [tags[index].slice(0, 4)]))
      .filter((tag) => tag <= '0062');
    expect(touching).toEqual(['0001', '0002', '0006', '0022', '0023', '0041']);
  });

  it('leaves foreign keys on whether or not anything was pending', () => {
    sqlite.pragma('foreign_keys = OFF');
    runMigrations(sqlite, dir);
    expect(foreignKeysOn()).toBe(true);

    sqlite.pragma('foreign_keys = OFF');
    expect(runMigrations(sqlite, dir)).toEqual({ applied: 0 });
    expect(foreignKeysOn()).toBe(true);
  });

  it('keeps bookkeeping interchangeable with Drizzle\'s own runner', () => {
    runMigrations(sqlite, dir);
    addMigration('0001_add_column', [`ALTER TABLE child ADD note text`]);
    runMigrations(sqlite, dir);

    // Drizzle sees everything as applied and does nothing (re-running the
    // ADD COLUMN would throw on the duplicate column).
    expect(() => drizzleMigrate(drizzle(sqlite), { migrationsFolder: dir })).not.toThrow();
    expect(appliedCount()).toBe(2);

    // And the reverse: a database Drizzle migrated is picked up where it left off.
    addMigration('0002_add_another', [`ALTER TABLE child ADD other text`]);
    drizzleMigrate(drizzle(sqlite), { migrationsFolder: dir });
    expect(runMigrations(sqlite, dir)).toEqual({ applied: 0 });
  });
  describe('a database built on a collapsed history', () => {
    // The collapsed baseline recreates the same tables with a later timestamp,
    // which is what a real squash produces.
    const NEW_BASELINE = [...BASE.slice(0, 2), `CREATE TABLE added_later (id text PRIMARY KEY NOT NULL)`];

    it('is refused with the rebuild command, and left exactly as it was', () => {
      runMigrations(sqlite, dir);
      const baseline = writeBaselineFolder(9_000_000, NEW_BASELINE);
      const schemaBefore = sqlite.prepare(`SELECT name, sql FROM sqlite_master ORDER BY name`).all();

      let error: unknown;
      try {
        runMigrations(sqlite, baseline);
      } catch (e) {
        error = e;
      }

      expect(error).toBeInstanceOf(MigrationHistoryError);
      const message = (error as Error).message;
      expect(message).toContain(`scripts/db-rebuild.ts --in-place ${sqlite.name}`);
      expect(message).toContain('Nothing was changed.');
      expect(sqlite.prepare(`SELECT name, sql FROM sqlite_master ORDER BY name`).all()).toEqual(schemaBefore);
      expect(appliedCount()).toBe(1);
      expect(sqlite.prepare('SELECT count(*) FROM child').pluck().get()).toBe(3);
      expect(foreignKeysOn()).toBe(true);
    });

    it('covers tables made outside migrations too (db:push), with an empty journal', () => {
      sqlite.exec(BASE[0]);
      expect(() => runMigrations(sqlite, dir)).toThrow(MigrationHistoryError);
      expect(appliedCount()).toBe(0);
    });

    it('still builds a fresh database from the baseline', () => {
      const baseline = writeBaselineFolder(9_000_000, NEW_BASELINE);
      expect(runMigrations(sqlite, baseline)).toEqual({ applied: 1 });
      expect(sqlite.prepare(`SELECT name FROM sqlite_master WHERE name = 'added_later'`).pluck().get()).toBe('added_later');
    });

    it('does not mistake an up-to-date database for an old one', () => {
      const baseline = writeBaselineFolder(9_000_000, NEW_BASELINE);
      runMigrations(sqlite, baseline);
      expect(runMigrations(sqlite, baseline)).toEqual({ applied: 0 });
    });
  });
});
