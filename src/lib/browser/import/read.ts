/**
 * Reads the sign-ins another browser on this computer has, from a copy, so it
 * can stay open meanwhile. Browsers made from Chromium lock theirs with a key
 * the computer keeps, and macOS asks the person before it hands that over.
 *
 * Used by the Home and the desktop app, like `sources.ts`.
 */
import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { untraced } from '@/lib/utils/untraced';
import { isSignInCookie, isOver, siteOf, inSite, type JarCookie } from '../sign-ins/model';
import { ANSWER_MS, reachOn, type Reach } from './reach';
import { browserCalled, pickSource, profilesIn, shown, thisComputer, type Computer, type FoundSource, type ImportSource, type SourceKind } from './sources';

/** Something the person can be told, in words for them. */
export class ImportProblem extends Error {}

/** macOS doesn't let Ri have them. The person can change that in System Settings. */
export class AccessProblem extends ImportProblem {}

/** Runs a program of the computer's own and gives what it said. Tests answer for it. */
export type Ask = (command: string, args: string[], signal?: AbortSignal) => Promise<string>;

const TRIES = 3;

const ask: Ask = (command, args, signal) => new Promise((resolve, reject) => {
  execFile(untraced(command), args, { encoding: 'utf8', timeout: ANSWER_MS, signal }, (error, said) => { if (error) reject(error); else resolve(said.replace(/\r?\n$/, '')); });
});

export interface ReadOptions {
  /** Only this site, by any address of it. */
  site?: string;
  computer?: Computer;
  ask?: Ask;
  /** How long macOS may take to get an answer. */
  waitMs?: number;
  /** The person changed their mind. */
  signal?: AbortSignal;
}

export function unlessStopped(signal?: AbortSignal): void {
  if (signal?.aborted) throw new ImportProblem('This import was stopped.');
}

const reachFor = ({ computer = thisComputer(), waitMs, signal }: ReadOptions) => reachOn(computer.platform, waitMs, signal);

/** What came of picking one: its sign-ins, the profiles to pick from, or that macOS keeps them from Ri. */
export type Picked = { source: FoundSource; cookies: JarCookie[] } | { choose: ImportSource[] } | { needsAccess: true };

/** Every profile of one browser. */
export const readProfiles = (kind: SourceKind, options: ReadOptions = {}): Promise<FoundSource[]> =>
  explained(browserCalled(kind), options, () => profilesIn(kind, options.computer ?? thisComputer(), reachFor(options)));

/** What the person picked from the list, or from the profiles that one turned out to have. */
export async function readPicked(id: string, options: ReadOptions = {}): Promise<Picked> {
  try {
    const found = await explained(browserCalled(id), options, () => pickSource(id, options.computer ?? thisComputer(), reachFor(options)));
    if (!found.length) throw new ImportProblem('That browser isn\'t on this computer any more, or was never signed in to anything.');
    if (found.length > 1) return { choose: found.map(shown) };
    return { source: found[0], cookies: await readSignIns(found[0], options) };
  } catch (error) {
    if (error instanceof AccessProblem) return { needsAccess: true };
    throw error;
  }
}

/** Says what went wrong in words for them. */
async function explained<T>(name: string, { computer = thisComputer(), signal }: ReadOptions, work: () => Promise<T>): Promise<T> {
  try { return await work(); }
  catch (error) {
    unlessStopped(signal);
    if (error instanceof ImportProblem) throw error;
    const { code } = error as NodeJS.ErrnoException;
    if (code === 'ENOENT') throw new ImportProblem(`${name} isn't on this computer any more.`);
    if (code === 'ETIMEDOUT') throw new ImportProblem(`Nobody answered when macOS asked if Ri can use ${name}'s data. Try again, and choose Allow.`);
    if ((code === 'EPERM' || code === 'EACCES') && computer.platform === 'darwin') throw new AccessProblem(`macOS doesn't let Ri read what ${name} has. Give Ri Full Disk Access in System Settings, under Privacy & Security, then try again.`);
    if (code === 'EPERM' || code === 'EACCES') throw new ImportProblem(`This computer doesn't let Ri read what ${name} has.`);
    throw new ImportProblem(`Ri couldn't read what ${name} has.`, { cause: error });
  }
}

/** Every sign-in it has that still works, or those of one site. */
export async function readSignIns(source: FoundSource, options: ReadOptions = {}): Promise<JarCookie[]> {
  const name = source.browser;
  if (source.locked) throw new ImportProblem(`Windows doesn't let other apps read what ${name} has.`);
  const reach = reachFor(options);
  const cookies = await explained(name, options, async () => (source.engine === 'safari' ? readSafari(await reach.open(source.file))
    : source.engine === 'firefox' ? fromCopy(source.file, reach, readFirefox)
      : readChromium(source, reach, options)));
  const now = Date.now();
  const kept = cookies.filter(cookie => isSignInCookie(cookie) && !isOver(cookie.expires, now));
  const asked = options.site ? kept.filter(within(options.site, kept)) : kept;
  if (!asked.length) throw new ImportProblem(options.site ? `You aren't signed in to ${options.site.replace(/^www\./, '')} in ${name}.` : `You aren't signed in to anything in ${name}.`);
  return asked;
}

function within(site: string, all: JarCookie[]): (cookie: JarCookie) => boolean {
  const whole = siteOf(all.map(({ domain }) => domain), site);
  return ({ domain }) => inSite(domain.replace(/^\./, ''), whole);
}

/** A copy of its database, with what it hasn't written into it yet. One copied in the middle of a write is copied again. */
async function fromCopy<T>(file: string, reach: Reach, read: (db: DatabaseSync) => T): Promise<T> {
  const { DatabaseSync } = await import('node:sqlite');
  for (let tries = 1; ; tries++) {
    const folder = await fs.promises.mkdtemp(path.join(/* turbopackIgnore: true */ os.tmpdir(), 'ri-import-'));
    try {
      const copy = path.join(/* turbopackIgnore: true */ folder, 'cookies');
      await fs.promises.writeFile(/* turbopackIgnore: true */ copy, await reach.open(file));
      for (const beside of ['-wal', '-journal'].filter(each => fs.existsSync(/* turbopackIgnore: true */ file + each))) {
        // It can have been written in by now.
        const waiting = await reach.open(file + beside).catch(() => null);
        if (waiting) await fs.promises.writeFile(/* turbopackIgnore: true */ copy + beside, waiting);
      }
      const db = new DatabaseSync(copy);
      try { return read(db); } finally { db.close(); }
    } catch (error) {
      if (tries === TRIES || (error as NodeJS.ErrnoException).code !== 'ERR_SQLITE_ERROR') throw error;
      await new Promise(resolve => setTimeout(resolve, 300));
    } finally { await fs.promises.rm(/* turbopackIgnore: true */ folder, { recursive: true, force: true, maxRetries: 3 }); }
  }
}

const SAME_SITE = ['None', 'Lax', 'Strict'] as const;
/** A browser refuses one that's for everywhere but isn't secure. Saying nothing is what the site did. */
const sameSiteOf = (value: unknown, secure: boolean): JarCookie['sameSite'] => {
  const known = typeof value === 'number' ? SAME_SITE[value] ?? null : null;
  return known === 'None' && !secure ? null : known;
};

// ── Chromium ────────────────────────────────────────────────────────────────

interface ChromiumRow { host: string; name: string; value: string; locked: Uint8Array; path: string; expires: number; secure: number; http: number; same: number }

/** From 1601, in seconds. */
const CHROMIUM_EPOCH = 11_644_473_600;
/** From this version of its database, what's locked starts with a hash of the site it's for. */
const BOUND = 24;

async function readChromium(source: FoundSource, reach: Reach, options: ReadOptions): Promise<JarCookie[]> {
  const { rows, version } = await fromCopy(source.file, reach, db => {
    const columns = new Set(db.prepare('PRAGMA table_info(cookies)').all().map(column => column.name));
    // One it threw away because it was damaged is empty until it's next used.
    if (!columns.size) return { rows: [], version: 0 };
    return {
      version: Number(db.prepare(`SELECT value FROM meta WHERE key = 'version'`).get()?.value ?? 0),
      // Times are longer than a JavaScript number can hold. One a site has inside another is no sign-in of the person's own.
      rows: db.prepare(`SELECT host_key AS host, name, value, encrypted_value AS locked, path, expires_utc / 1000000 AS expires, is_secure AS secure, is_httponly AS http, samesite AS same
        FROM cookies ${columns.has('top_frame_site_key') ? `WHERE top_frame_site_key = ''` : ''}`).all() as unknown as ChromiumRow[],
    };
  });
  const site = options.site ? siteOf(rows.map(({ host }) => host), options.site) : null;
  const wanted = rows.filter(({ host }) => !site || inSite(host.replace(/^\./, ''), site));
  if (!wanted.length) return [];
  const kinds = new Set(wanted.map(({ locked }) => kindOf(locked)));
  const keys = await chromiumKeys(source, options, kinds);
  const cookies = wanted.flatMap((row): JarCookie[] => {
    const value = row.locked.length ? unlock(Buffer.from(row.locked), keys, row.host, version) : row.value;
    if (value === null) return [];
    return [{
      name: row.name, value, domain: row.host, path: row.path || '/', expires: row.expires > 0 ? row.expires - CHROMIUM_EPOCH : null,
      httpOnly: !!row.http, secure: !!row.secure, sameSite: sameSiteOf(row.same, !!row.secure), partition: null,
    }];
  });
  if (!cookies.length) throw new ImportProblem(`Ri couldn't unlock what ${source.browser} has.`);
  return cookies;
}

const kindOf = (locked: Uint8Array) => Buffer.from(locked.subarray(0, 3)).toString('latin1');
type Keys = Partial<Record<string, Buffer[]>>;

const keyFrom = (secret: string, rounds: number) => crypto.pbkdf2Sync(secret, 'saltysalt', rounds, 16, 'sha1');

async function chromiumKeys({ browser, keychain, keyring }: FoundSource, { computer = thisComputer(), ask: asking = ask, signal }: ReadOptions, kinds: Set<string>): Promise<Keys> {
  const run: Ask = (command, args) => asking(command, args, signal);
  if (computer.platform === 'darwin') {
    if (!kinds.has('v10') || !keychain) return {};
    return { v10: [keyFrom(await fromKeychain(browser, keychain, run), 1003)] };
  }
  // The key everyone has, for a computer without a keyring. Some were locked with an empty one by mistake.
  const open = keyFrom('', 1);
  const keys: Keys = { v10: [keyFrom('peanuts', 1), open], v11: [open] };
  if (kinds.has('v11') && keyring && keychain) {
    const secrets = await Promise.all(keyring.map(name => run('secret-tool', ['lookup', 'application', name]).catch(() => '')));
    if (!secrets.some(Boolean)) secrets.push(await run('kwallet-query', ['-r', keychain.service, '-f', `${keychain.account} Keys`, 'kdewallet']).catch(() => ''));
    const known = secrets.filter(Boolean);
    if (known.length) keys.v11!.unshift(...known.map(secret => keyFrom(secret, 1)));
    else if (!kinds.has('v10')) throw new ImportProblem(`Ri couldn't get the key ${browser} keeps in this computer's keyring. Unlock the keyring, or install secret-tool (libsecret-tools), then try again.`);
  }
  return keys;
}

/** What `security` ends with. */
const NOT_THERE = 44;
const NOBODY_TO_ASK = 36;
/** Asked by name, this is the program macOS says wants it. */
export const KEYCHAIN_PROGRAM = '/usr/bin/security';

async function fromKeychain(browser: string, { service, account }: NonNullable<FoundSource['keychain']>, run: Ask): Promise<string> {
  try { return await run(KEYCHAIN_PROGRAM, ['find-generic-password', '-w', '-s', service, '-a', account]); }
  catch (error) {
    const { code } = error as { code?: unknown };
    if (code === NOT_THERE) throw new ImportProblem(`This Mac's keychain has no key for ${browser}. Open ${browser} once, then try again.`);
    if (code === NOBODY_TO_ASK) throw new ImportProblem('This Mac\'s keychain is locked. Sign in to the Mac itself, then try again.');
    throw new ImportProblem(`Ri needs the key ${browser} keeps in this Mac's keychain. Try again, and choose Allow when macOS asks.`);
  }
}

function unlock(locked: Buffer, keys: Keys, host: string, version: number): string | null {
  const kind = kindOf(locked);
  // Not locked at all, which only happens without a keyring.
  if (!/^v\d\d$/.test(kind)) return unbind(locked, host, version);
  for (const key of keys[kind] ?? []) {
    try {
      const decipher = crypto.createDecipheriv('aes-128-cbc', key, Buffer.alloc(16, ' '));
      const value = unbind(Buffer.concat([decipher.update(locked.subarray(3)), decipher.final()]), host, version);
      if (value !== null) return value;
    } catch { /* locked with another */ }
  }
  return null;
}

function unbind(value: Buffer, host: string, version: number): string | null {
  if (version < BOUND) return value.toString('utf8');
  const site = crypto.createHash('sha256').update(host).digest();
  return value.subarray(0, site.length).equals(site) ? value.subarray(site.length).toString('utf8') : null;
}

// ── Firefox ─────────────────────────────────────────────────────────────────

interface FirefoxRow { host: string; name: string; value: string; path: string; expires: number; secure: number; http: number; same: number | null }

function readFirefox(db: DatabaseSync): JarCookie[] {
  const version = Number(db.prepare('PRAGMA user_version').get()?.user_version ?? 0);
  const columns = new Set(db.prepare('PRAGMA table_info(moz_cookies)').all().map(column => column.name));
  if (!columns.size) return [];
  // Some versions wrote Lax for a cookie that never said, and what it really said beside it.
  const same = columns.has('rawSameSite') ? 'CASE WHEN sameSite = 1 AND rawSameSite = 0 THEN NULL ELSE sameSite END' : 'sameSite';
  // Ones from a container, a private window or inside another site are kept apart there, and would get mixed up here.
  const rows = db.prepare(`SELECT host, name, value, path, expiry AS expires, isSecure AS secure, isHttpOnly AS http, ${same} AS same FROM moz_cookies WHERE originAttributes = ''`).all() as unknown as FirefoxRow[];
  return rows.map(row => ({
    name: row.name, value: row.value, domain: row.host, path: row.path || '/', expires: row.expires > 0 ? Math.floor(version >= 16 ? row.expires / 1000 : row.expires) : null,
    httpOnly: !!row.http, secure: !!row.secure, sameSite: sameSiteOf(row.same, !!row.secure), partition: null,
  }));
}

// ── Safari ──────────────────────────────────────────────────────────────────

/** From 2001, in seconds. */
const APPLE_EPOCH = 978_307_200;

/** Pages of cookies, each with a list of where they start. Anything that points outside its page is a file Ri doesn't understand. */
export function readSafari(file: Buffer): JarCookie[] {
  if (file.toString('latin1', 0, 4) !== 'cook') throw new Error('Not Safari\'s cookies');
  const pages = file.readUInt32BE(4);
  const cookies: JarCookie[] = [];
  let start = 8 + pages * 4;
  for (let index = 0; index < pages; index++) {
    const size = file.readUInt32BE(8 + index * 4);
    if (start + size > file.length) throw new Error('A page is cut short');
    const page = file.subarray(start, start += size);
    for (let at = 0, count = page.readUInt32LE(4); at < count; at++) {
      const from = page.readUInt32LE(8 + at * 4);
      const cookie = page.subarray(from, from + page.readUInt32LE(from));
      const flags = cookie.readUInt32LE(8);
      const text = (offset: number) => { const begins = cookie.readUInt32LE(offset); const ends = cookie.indexOf(0, begins); if (ends < 0) throw new Error('A cookie is cut short'); return cookie.toString('utf8', begins, ends); };
      const expires = cookie.readDoubleLE(40);
      const domain = text(16);
      // It doesn't say which sites a cookie goes along to in a way anyone has written down, so that's left to the browser.
      if (domain) cookies.push({ name: text(20), value: text(28), domain, path: text(24) || '/', expires: expires > 0 ? Math.floor(expires) + APPLE_EPOCH : null, secure: !!(flags & 1), httpOnly: !!(flags & 4), sameSite: null, partition: null });
    }
  }
  return cookies;
}
