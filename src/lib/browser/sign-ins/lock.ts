/**
 * The lock on sign-ins that travel between two computers, and on the Home's
 * record of them (docs/shared-home-browser.md, "Between two computers").
 *
 * The connection is encrypted already, but it can pass through a service that
 * opens it on the way, such as a tunnel. So each side has a pair of keys, puts
 * its private one together with the other's public one, and arrives at the same
 * secret, which is never sent. All of it is Node's own: X25519, HKDF and
 * AES-256-GCM. The desktop app bundles this too, so nothing here may reach the
 * server or the database.
 */
import { createCipheriv, createDecipheriv, createHash, createPrivateKey, createPublicKey, diffieHellman, generateKeyPairSync, hkdfSync, randomBytes } from 'node:crypto';

/** Both halves as they travel and are kept: 32 bytes each, base64url. */
export interface KeyPair { publicKey: string; privateKey: string }

const CURVE = { kty: 'OKP', crv: 'X25519' };
const IV_BYTES = 12;
const TAG_BYTES = 16;
const FINGERPRINT_CHARS = 22;

export function makeKeys(): KeyPair {
  const { x, d } = generateKeyPairSync('x25519').privateKey.export({ format: 'jwk' });
  return { publicKey: x!, privateKey: d! };
}

/** Short enough for a pairing link, and no two keys share one. */
export const fingerprintOf = (publicKey: string): string => createHash('sha256').update(Buffer.from(publicKey, 'base64url')).digest('base64url').slice(0, FINGERPRINT_CHARS);

const derive = (from: Buffer, salt: string, use: string): Buffer => Buffer.from(hkdfSync('sha256', from, salt, `ri sign-ins ${use}`, 32));

/** The same on both sides. Throws when the other key isn't one. */
export function secretBetween(own: KeyPair, theirs: string): Buffer {
  const shared = diffieHellman({
    privateKey: createPrivateKey({ key: { ...CURVE, x: own.publicKey, d: own.privateKey }, format: 'jwk' }),
    publicKey: createPublicKey({ key: { ...CURVE, x: theirs }, format: 'jwk' }),
  });
  return derive(shared, [own.publicKey, theirs].sort().join('.'), 'on the way');
}

/** For what the Home keeps on its own disk. */
export const secretAtHome = (own: KeyPair): Buffer => derive(Buffer.from(own.privateKey, 'base64url'), '', 'at home');

/** `about` says what it's for. Opened as anything else, it fails. */
export function lock(secret: Buffer, about: string, text: string): string {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv('aes-256-gcm', secret, iv);
  cipher.setAAD(Buffer.from(about));
  const body = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64url');
}

/** Throws unless it was locked with this secret, for this, and nobody changed it since. */
export function unlock(secret: Buffer, about: string, locked: string): string {
  const data = Buffer.from(locked, 'base64url');
  if (data.length < IV_BYTES + TAG_BYTES) throw new Error('That is not locked.');
  const cipher = createDecipheriv('aes-256-gcm', secret, data.subarray(0, IV_BYTES), { authTagLength: TAG_BYTES });
  cipher.setAAD(Buffer.from(about));
  cipher.setAuthTag(data.subarray(IV_BYTES, IV_BYTES + TAG_BYTES));
  return Buffer.concat([cipher.update(data.subarray(IV_BYTES + TAG_BYTES)), cipher.final()]).toString('utf8');
}

/** What an exchange with another computer looks like from outside. */
export interface LockedRequest { key: string; locked: string }
export interface LockedAnswer { locked: string }

const asked = (profile: string | null) => `asked about ${profile ?? 'their own'}`;
/** The answer names the question it's for, so an older one can't be given again. */
const answered = (question: string) => `answered ${createHash('sha256').update(question).digest('base64url')}`;

/** The app's side: lock a question for the Home, and open its answer. */
export function askLocked(own: KeyPair, home: string, profile: string | null, question: unknown): { request: LockedRequest; open: (answer: LockedAnswer) => unknown } {
  const secret = secretBetween(own, home);
  const locked = lock(secret, asked(profile), JSON.stringify(question));
  return { request: { key: own.publicKey, locked }, open: answer => JSON.parse(unlock(secret, answered(locked), answer.locked)) };
}

/** The Home's side: open a question, and lock its answer. Throws for one that wasn't locked for this Home. */
export function openLocked(home: KeyPair, profile: string | null, { key, locked }: LockedRequest): { question: unknown; answer: (value: unknown) => LockedAnswer } {
  const secret = secretBetween(home, key);
  const question = JSON.parse(unlock(secret, asked(profile), locked)) as unknown;
  return { question, answer: value => ({ locked: lock(secret, answered(locked), JSON.stringify(value)) }) };
}
