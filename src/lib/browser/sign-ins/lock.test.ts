import { describe, expect, it } from 'vitest';
import { pairingFromFragment, pairingLink, withFingerprint } from '@/lib/devices/pairing-link';
import { askLocked, fingerprintOf, lock, makeKeys, openLocked, secretAtHome, secretBetween, unlock } from './lock';

const home = makeKeys(), laptop = makeKeys();
const question = { changes: ['sid=Robin'] };

describe('the lock between two computers', () => {
  it('gives both sides the same secret, and nobody else', () => {
    expect(secretBetween(home, laptop.publicKey)).toEqual(secretBetween(laptop, home.publicKey));
    expect(secretBetween(makeKeys(), home.publicKey)).not.toEqual(secretBetween(laptop, home.publicKey));
  });

  it('carries a question and its answer, and shows neither on the way', () => {
    const asked = askLocked(laptop, home.publicKey, null, question);
    expect(JSON.stringify(asked.request)).not.toMatch(/Robin|changes/);
    const opened = openLocked(home, null, asked.request);
    expect(opened.question).toEqual(question);
    const answer = opened.answer({ rev: 7, changes: ['sid=Sam'] });
    expect(JSON.stringify(answer)).not.toMatch(/Sam|rev/);
    expect(asked.open(answer)).toEqual({ rev: 7, changes: ['sid=Sam'] });
  });

  it('is never the same twice', () => {
    expect(askLocked(laptop, home.publicKey, null, question).request.locked).not.toBe(askLocked(laptop, home.publicKey, null, question).request.locked);
  });

  it('refuses what was meant for another Home, another profile or another question', () => {
    const asked = askLocked(laptop, home.publicKey, null, question);
    expect(() => openLocked(makeKeys(), null, asked.request)).toThrow();
    expect(() => openLocked(home, 'p-1', asked.request)).toThrow();
    expect(() => openLocked(home, null, { ...asked.request, key: makeKeys().publicKey })).toThrow();
    const earlier = openLocked(home, null, askLocked(laptop, home.publicKey, null, question).request).answer('old');
    expect(() => asked.open(earlier)).toThrow();
  });

  it('refuses what someone changed, and what was never locked', () => {
    const secret = secretAtHome(home);
    const locked = lock(secret, 'the record', 'text');
    expect(unlock(secret, 'the record', locked)).toBe('text');
    const bytes = Buffer.from(locked, 'base64url');
    for (const at of [0, 12, bytes.length - 1]) { const changed = Buffer.from(bytes); changed[at] ^= 1; expect(() => unlock(secret, 'the record', changed.toString('base64url'))).toThrow(); }
    for (const text of ['', 'short']) expect(() => unlock(secret, 'the record', text)).toThrow('not locked');
    for (const key of ['', 'nonsense', 'A'.repeat(43)]) expect(() => secretBetween(home, key)).toThrow();
  });

  it('has a fingerprint that fits a pairing link', () => {
    const fingerprint = fingerprintOf(home.publicKey);
    expect(pairingFromFragment(new URL(pairingLink('https://home.example', withFingerprint('rg_code-1_x', fingerprint))).hash)).toEqual({ code: 'rg_code-1_x', fingerprint });
    expect(fingerprint).not.toBe(fingerprintOf(laptop.publicKey));
  });
});
