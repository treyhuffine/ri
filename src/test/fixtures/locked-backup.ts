/**
 * A backup with its sign-ins locked, the way Ri wrote them in December 2026
 * (`secrets.enc`, docs/backups.md). Ri only opens these now, so making one
 * lives here.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { parseRecoveryKey, recoveryKeyId, type SecretFile } from '@/lib/backups/pack';
import { BACKUP_MANIFEST, SECRETS_PREFIX, type BackupManifest } from '@/lib/home/backup';

const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

/** A recovery key as a person saw it: `ABCD-EFGH-...`, 13 groups. */
export function newRecoveryKey(): string {
  const bits = [...crypto.randomBytes(32)].map((byte) => byte.toString(2).padStart(8, '0')).join('');
  const chars = bits.match(/.{1,5}/g)!.map((group) => BASE32[parseInt(group.padEnd(5, '0'), 2)]).join('');
  return chars.match(/.{1,4}/g)!.join('-');
}

/** Lock `files` with a recovery key into one buffer. */
export function lockSecrets(files: SecretFile[], key: Buffer): Buffer {
  const salt = crypto.randomBytes(16);
  const iv = crypto.randomBytes(12);
  const aesKey = Buffer.from(crypto.hkdfSync('sha256', key, salt, Buffer.from('ri-backup-secrets-v1'), 32));
  const cipher = crypto.createCipheriv('aes-256-gcm', aesKey, iv);
  const header = Buffer.concat([Buffer.from('RIBS'), Buffer.from([1]), salt, iv]);
  cipher.setAAD(header);
  const plain = Buffer.from(JSON.stringify({ files: files.map((f) => ({ path: f.path, data: f.data.toString('base64') })) }));
  const body = Buffer.concat([cipher.update(plain), cipher.final()]);
  return Buffer.concat([header, cipher.getAuthTag(), body]);
}

/** Turn a finished backup into an older one: its `.config` moved into a locked `secrets.enc`. */
export function lockBackup(dir: string, recoveryKey: string): void {
  const key = parseRecoveryKey(recoveryKey)!;
  const manifestFile = path.join(dir, BACKUP_MANIFEST);
  const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8')) as BackupManifest;
  const files = manifest.files
    .filter((f) => f.path.startsWith(SECRETS_PREFIX))
    .map((f) => ({ path: f.path, data: fs.readFileSync(path.join(dir, ...f.path.split('/'))) }));
  const locked = lockSecrets(files, key);
  fs.writeFileSync(path.join(dir, 'secrets.enc'), locked);
  fs.rmSync(path.join(dir, '.config'), { recursive: true });
  manifest.packed!.secrets = {
    file: 'secrets.enc',
    size: locked.length,
    sha256: crypto.createHash('sha256').update(locked).digest('hex'),
    keyId: recoveryKeyId(key),
  };
  fs.writeFileSync(manifestFile, JSON.stringify(manifest));
}
