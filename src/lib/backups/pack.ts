/**
 * The database's compression, and opening older backups' locked sign-ins
 * (docs/backups.md).
 *
 * The database is compressed with zstd, built into Node, so nothing needs
 * installing on any platform. gzip stands in on a Node without zstd.
 *
 * A backup is a full copy: protecting it is the job of the drive or cloud it
 * sits in, as it is for the Home itself. Backups made in December 2026 locked
 * `.config` (Connector tokens, the host token, team keys) with a recovery key
 * instead. Ri no longer writes those, and still opens them.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import { Transform, Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import zlib from 'node:zlib';

/** zstd arrived in Node 22.15 and 23.8, after the `@types/node` this checkout uses. */
const zstdZlib = zlib as typeof zlib & {
  createZstdCompress?: (options?: { params?: Record<number, number> }) => NodeJS.ReadWriteStream;
  createZstdDecompress?: () => NodeJS.ReadWriteStream;
  constants: typeof zlib.constants & { ZSTD_c_compressionLevel?: number };
};

// ─── compression ───────────────────────────────────────────────────────────

export interface Codec {
  ext: '.zst' | '.gz';
  compress: () => NodeJS.ReadWriteStream;
  decompress: () => NodeJS.ReadWriteStream;
}

const zstd = typeof zstdZlib.createZstdCompress === 'function' && typeof zstdZlib.constants.ZSTD_c_compressionLevel === 'number';

/** The codec this Node writes with. */
export function writeCodec(): Codec {
  return zstd ? codecFor('.zst') : codecFor('.gz');
}

/** The codec for a file with this extension. */
export function codecFor(ext: string): Codec {
  if (ext === '.zst') {
    if (!zstd) throw new Error('This Ri runs on a Node without zstd, so it can\'t open this backup. Update Ri, then try again.');
    return {
      ext: '.zst',
      compress: () => zstdZlib.createZstdCompress!({ params: { [zstdZlib.constants.ZSTD_c_compressionLevel!]: 3 } }),
      decompress: () => zstdZlib.createZstdDecompress!(),
    };
  }
  if (ext === '.gz') {
    return { ext: '.gz', compress: () => zlib.createGzip({ level: 6 }), decompress: () => zlib.createGunzip() };
  }
  throw new Error(`Unknown compressed file type ${ext}`);
}

/** A pass-through that hashes and counts what flows through it. */
function measure(): { stream: Transform; result: () => { sha256: string; size: number } } {
  const hash = crypto.createHash('sha256');
  let size = 0;
  const stream = new Transform({
    transform(chunk: Buffer, _encoding, done) {
      hash.update(chunk);
      size += chunk.length;
      done(null, chunk);
    },
  });
  return { stream, result: () => ({ sha256: hash.digest('hex'), size }) };
}

/** Compress `src` into `dest`. Returns the checksum and size of what was written. */
export async function compressFile(src: string, dest: string, codec: Codec): Promise<{ sha256: string; size: number }> {
  const written = measure();
  await pipeline(
    fs.createReadStream(/* turbopackIgnore: true */ src),
    codec.compress(),
    written.stream,
    fs.createWriteStream(/* turbopackIgnore: true */ dest, { mode: 0o600 }),
  );
  return written.result();
}

/**
 * Decompress `src`, hashing what comes out. Written to `dest` when given,
 * otherwise only hashed, which is how a check proves the database inside
 * would restore without needing the disk space to restore it.
 */
export async function decompressFile(src: string, codec: Codec, dest?: string): Promise<{ sha256: string; size: number }> {
  const out = measure();
  const sink = dest
    ? fs.createWriteStream(/* turbopackIgnore: true */ dest, { mode: 0o600 })
    : new Writable({ write: (_chunk, _encoding, done) => done() });
  await pipeline(fs.createReadStream(/* turbopackIgnore: true */ src), codec.decompress(), out.stream, sink);
  return out.result();
}

// ─── older backups' recovery key ───────────────────────────────────────────

// 32 random bytes, written as 13 groups of 4 base32 characters.

const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

function fromBase32(text: string): Buffer {
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const char of text) {
    const index = BASE32.indexOf(char);
    if (index < 0) throw new Error('not base32');
    value = (value << 5) | index;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

const KEY_BYTES = 32;
/** 32 bytes are 52 base32 characters. */
const KEY_CHARS = Math.ceil((KEY_BYTES * 8) / 5);

/**
 * The key's bytes from however it was pasted or typed: any case, with or
 * without dashes and spaces, and the letters people mix up for digits (O for
 * 0, I and L for 1) read as the letters base32 has. Null when it isn't a key.
 */
export function parseRecoveryKey(input: string): Buffer | null {
  const chars = input.toUpperCase().replace(/[\s-]/g, '').replace(/0/g, 'O').replace(/1/g, 'I').replace(/8/g, 'B');
  if (chars.length !== KEY_CHARS || /[^A-Z2-7]/.test(chars)) return null;
  try {
    const bytes = fromBase32(chars);
    return bytes.length === KEY_BYTES ? bytes : null;
  } catch {
    return null;
  }
}

/** A short public name for a key, kept beside what it locked, so a wrong key is named as such. */
export function recoveryKeyId(key: Buffer): string {
  return crypto.createHash('sha256').update('ri-backup-key-id').update(key).digest('hex').slice(0, 12);
}

// ─── older backups' secrets ────────────────────────────────────────────────

const MAGIC = Buffer.from('RIBS');
const VERSION = 1;
const INFO = Buffer.from('ri-backup-secrets-v1');

export interface SecretFile {
  /** Path inside the backup, POSIX separators (`.config/...`). */
  path: string;
  data: Buffer;
}

export class WrongRecoveryKeyError extends Error {
  constructor() {
    super("That recovery key doesn't open this backup's secrets.");
  }
}

/** Open an older backup's `secrets.enc`. Throws `WrongRecoveryKeyError` for any other key. */
export function unlockSecrets(locked: Buffer, key: Buffer): SecretFile[] {
  const headerLength = MAGIC.length + 1 + 16 + 12;
  if (locked.length < headerLength + 16 || !locked.subarray(0, MAGIC.length).equals(MAGIC)) {
    throw new Error('This file is not a Ri backup secrets file.');
  }
  if (locked[MAGIC.length] !== VERSION) throw new Error(`Unsupported secrets format ${locked[MAGIC.length]}.`);
  const header = locked.subarray(0, headerLength);
  const salt = header.subarray(MAGIC.length + 1, MAGIC.length + 17);
  const iv = header.subarray(MAGIC.length + 17);
  const tag = locked.subarray(headerLength, headerLength + 16);
  const body = locked.subarray(headerLength + 16);
  const aesKey = Buffer.from(crypto.hkdfSync('sha256', key, salt, INFO, 32));
  const decipher = crypto.createDecipheriv('aes-256-gcm', aesKey, iv);
  decipher.setAAD(header);
  decipher.setAuthTag(tag);
  let plain: Buffer;
  try {
    plain = Buffer.concat([decipher.update(body), decipher.final()]);
  } catch {
    throw new WrongRecoveryKeyError();
  }
  const parsed = JSON.parse(plain.toString('utf8')) as { files: { path: string; data: string }[] };
  return parsed.files.map((f) => ({ path: f.path, data: Buffer.from(f.data, 'base64') }));
}
