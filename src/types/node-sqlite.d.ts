/** The part Ri uses of Node's own SQLite, which the installed `@types/node` is too old to know. */
declare module 'node:sqlite' {
  type Row = Record<string, unknown>;
  export class DatabaseSync {
    constructor(path: string);
    prepare(sql: string): { all(...values: unknown[]): Row[]; get(...values: unknown[]): Row | undefined; run(...values: unknown[]): unknown };
    exec(sql: string): void;
    close(): void;
  }
}
