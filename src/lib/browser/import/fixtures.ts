/** Made-up browsers on a made-up computer, for tests. Nothing here is anyone's. */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export interface MadeCookie { domain: string; name: string; value: string; path?: string; expires?: number; secure?: boolean; httpOnly?: boolean; sameSite?: number }

const later = () => Math.floor(Date.now() / 1000) + 86_400;

/** Locked the way Chromium does it: a fixed salt, and the site's hash in front of the value. */
export function lock(value: string, { secret, rounds, kind = 'v10', host, bound = true }: { secret: string; rounds: number; kind?: string; host: string; bound?: boolean }): Buffer {
  const cipher = crypto.createCipheriv('aes-128-cbc', crypto.pbkdf2Sync(secret, 'saltysalt', rounds, 16, 'sha1'), Buffer.alloc(16, ' '));
  const plain = Buffer.concat([bound ? crypto.createHash('sha256').update(host).digest() : Buffer.alloc(0), Buffer.from(value)]);
  return Buffer.concat([Buffer.from(kind), cipher.update(plain), cipher.final()]);
}

export function makeChromium(file: string, cookies: Array<MadeCookie & { locked?: Buffer; inside?: string }>, { version = 24, unsaved = false } = {}): DatabaseSync {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  if (unsaved) db.exec('PRAGMA journal_mode = WAL; PRAGMA wal_autocheckpoint = 0');
  db.exec(`CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT); INSERT INTO meta VALUES ('version', '${version}');
    CREATE TABLE cookies (host_key TEXT, top_frame_site_key TEXT, name TEXT, value TEXT, encrypted_value BLOB, path TEXT, expires_utc INTEGER, is_secure INTEGER, is_httponly INTEGER, samesite INTEGER)`);
  const insert = db.prepare('INSERT INTO cookies VALUES (?, ?, ?, ?, ?, ?, ? * 1000000, ?, ?, ?)');
  for (const { domain, name, value, path: at = '/', expires = later(), secure = true, httpOnly = true, sameSite = 1, locked, inside = '' } of cookies) {
    insert.run(domain, inside, name, locked ? '' : value, locked ?? Buffer.alloc(0), at, expires ? expires + 11_644_473_600 : 0, Number(secure), Number(httpOnly), sameSite);
  }
  return db;
}

export function makeFirefox(file: string, cookies: Array<MadeCookie & { inside?: string; raw?: number }>, version = 17): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  const raw = version < 15;
  db.exec(`PRAGMA user_version = ${version}; CREATE TABLE moz_cookies (originAttributes TEXT, name TEXT, value TEXT, host TEXT, path TEXT, expiry INTEGER, isSecure INTEGER, isHttpOnly INTEGER, sameSite INTEGER${raw ? ', rawSameSite INTEGER' : ''})`);
  const insert = db.prepare(`INSERT INTO moz_cookies VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?${raw ? ', ?' : ''})`);
  for (const { domain, name, value, path: at = '/', expires = later(), secure = true, httpOnly = true, sameSite = 1, inside = '', raw: said = sameSite } of cookies) {
    insert.run(inside, name, value, domain, at, version >= 16 ? expires * 1000 : expires, Number(secure), Number(httpOnly), sameSite, ...(raw ? [said] : []));
  }
  db.close();
}

export function makeSafari(file: string, cookies: MadeCookie[]): void {
  const records = cookies.map(({ domain, name, value, path: at = '/', expires = later(), secure = true, httpOnly = true }) => {
    const texts = [domain, name, at, value].map(text => Buffer.from(`${text}\0`));
    const head = Buffer.alloc(56);
    let offset = head.length;
    texts.forEach((text, index) => { head.writeUInt32LE(offset, 16 + index * 4); offset += text.length; });
    head.writeUInt32LE(offset, 0);
    head.writeUInt32LE((secure ? 1 : 0) | (httpOnly ? 4 : 0), 8);
    head.writeDoubleLE(expires ? expires - 978_307_200 : 0, 40);
    return Buffer.concat([head, ...texts]);
  });
  const head = Buffer.alloc(12 + records.length * 4);
  head.writeUInt32BE(0x100, 0);
  head.writeUInt32LE(records.length, 4);
  let offset = head.length;
  records.forEach((record, index) => { head.writeUInt32LE(offset, 8 + index * 4); offset += record.length; });
  const page = Buffer.concat([head, ...records]);
  const start = Buffer.alloc(12);
  start.write('cook');
  start.writeUInt32BE(1, 4);
  start.writeUInt32BE(page.length, 8);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, Buffer.concat([start, page, Buffer.alloc(8)]));
}
