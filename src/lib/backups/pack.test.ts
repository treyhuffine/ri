import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  codecFor,
  compressFile,
  decompressFile,
  parseRecoveryKey,
  recoveryKeyId,
  unlockSecrets,
  WrongRecoveryKeyError,
} from './pack';
import { lockSecrets, newRecoveryKey } from '@/test/fixtures/locked-backup';

let tmp: string;
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ri-pack-'));
});
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

describe("an older backup's recovery key", () => {
  it('is 13 groups of 4 base32 characters, and reads back however it was typed', () => {
    const key = newRecoveryKey();
    expect(key).toMatch(/^([A-Z2-7]{4}-){12}[A-Z2-7]{4}$/);
    const bytes = parseRecoveryKey(key)!;
    expect(bytes).toHaveLength(32);
    expect(parseRecoveryKey(key.toLowerCase().replace(/-/g, ' '))).toEqual(bytes);
    expect(parseRecoveryKey(key.replace(/-/g, ''))).toEqual(bytes);
    // Digits people type for the letters that look like them.
    expect(parseRecoveryKey(key.replace(/O/g, '0').replace(/I/g, '1').replace(/B/g, '8'))).toEqual(bytes);
  });

  it("refuses what isn't a key", () => {
    expect(parseRecoveryKey('')).toBeNull();
    expect(parseRecoveryKey('ABCD-EFGH')).toBeNull();
    expect(parseRecoveryKey(newRecoveryKey() + 'A')).toBeNull();
    expect(parseRecoveryKey('!'.repeat(52))).toBeNull();
  });

  it('has a stable id that differs between keys', () => {
    const a = parseRecoveryKey(newRecoveryKey())!;
    const b = parseRecoveryKey(newRecoveryKey())!;
    expect(recoveryKeyId(a)).toBe(recoveryKeyId(Buffer.from(a)));
    expect(recoveryKeyId(a)).not.toBe(recoveryKeyId(b));
  });
});

describe("an older backup's secrets", () => {
  const files = [
    { path: '.config/config.json', data: Buffer.from('{"localToken":"ri_live_secret"}') },
    { path: '.config/integrations/key', data: crypto.randomBytes(64) },
  ];

  it('open with the key that locked them', () => {
    const key = parseRecoveryKey(newRecoveryKey())!;
    const locked = lockSecrets(files, key);
    expect(unlockSecrets(locked, key)).toEqual(files);
  });

  it('refuse another key, and anything changed', () => {
    const key = parseRecoveryKey(newRecoveryKey())!;
    const locked = lockSecrets(files, key);
    expect(() => unlockSecrets(locked, parseRecoveryKey(newRecoveryKey())!)).toThrow(WrongRecoveryKeyError);
    const tampered = Buffer.from(locked);
    tampered[tampered.length - 1] ^= 1;
    expect(() => unlockSecrets(tampered, key)).toThrow(WrongRecoveryKeyError);
    expect(() => unlockSecrets(Buffer.from('not a secrets file at all'), key)).toThrow(/not a Ri backup secrets file/);
  });
});

describe('compression', () => {
  for (const ext of ['.zst', '.gz']) {
    it(`round-trips ${ext} and hashes what comes out`, async () => {
      const src = path.join(tmp, 'data.db');
      const original = Buffer.concat([crypto.randomBytes(200_000), Buffer.alloc(800_000, 7)]);
      fs.writeFileSync(src, original);
      const codec = codecFor(ext);
      const packed = await compressFile(src, path.join(tmp, `data.db${ext}`), codec);
      expect(packed.size).toBe(fs.statSync(path.join(tmp, `data.db${ext}`)).size);
      expect(packed.size).toBeLessThan(original.length);
      expect(packed.sha256).toBe(crypto.createHash('sha256').update(fs.readFileSync(path.join(tmp, `data.db${ext}`))).digest('hex'));

      const expected = crypto.createHash('sha256').update(original).digest('hex');
      // Only hashed, nothing written.
      expect(await decompressFile(path.join(tmp, `data.db${ext}`), codec)).toEqual({ sha256: expected, size: original.length });
      const out = path.join(tmp, 'restored.db');
      await decompressFile(path.join(tmp, `data.db${ext}`), codec, out);
      expect(fs.readFileSync(out).equals(original)).toBe(true);
    });
  }
});
