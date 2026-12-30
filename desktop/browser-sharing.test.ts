/** Whether two computers share sign-ins: who is asked, what they said, and whose key it is. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { fingerprintOf, makeKeys } from '../src/lib/browser/sign-ins/lock';
import { createSharing, everShared, type SharingHome } from './browser-sharing';

let directory: string;
let file: string;
beforeEach(() => { directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ri-sharing-')); file = path.join(directory, 'browser', 'home-sharing.json'); });
afterEach(() => { fs.rmSync(directory, { recursive: true, force: true }); });

const answers = (key: string | null) => vi.fn(async () => (key ? Response.json({ key }) : new Response('{}', { status: 404 })));
const home = (key: string | null, more: Partial<SharingHome> = {}): SharingHome => ({ here: false, request: answers(key), ...more });
const settled = () => new Promise(resolve => setTimeout(resolve, 5));
async function open(on: SharingHome) {
  const changed = vi.fn();
  const sharing = createSharing({ file, home: on, changed });
  sharing.look();
  await settled();
  return { sharing, changed };
}

it('asks once, keeps the answer, and hands over the key it was given for', async () => {
  const { publicKey } = makeKeys();
  const { sharing, changed } = await open(home(publicKey));
  expect([sharing.state(), sharing.isOn(), changed.mock.calls.length]).toEqual([{ state: 'ask' }, false, 1]);
  expect(everShared(file)).toBe(false);
  await sharing.set(true);
  expect([sharing.state(), sharing.isOn(), await sharing.key()]).toEqual([{ state: 'on' }, true, publicKey]);
  // On from the start the next time, before the Home has said anything.
  const again = createSharing({ file, home: home(publicKey), changed });
  expect([again.isOn(), again.state()]).toEqual([true, { state: 'on' }]);
  await again.set(false);
  expect([again.isOn(), again.state()]).toEqual([false, { state: 'off' }]);
  // What came from there is still on this computer.
  expect(everShared(file)).toBe(true);
  expect((await open(home(publicKey))).sharing.state()).toEqual({ state: 'off' });
});

it('has nothing to ask on the Home\'s own computer, or with a Home that can\'t', async () => {
  const own = await open(home(null, { here: true }));
  expect([own.sharing.state(), own.sharing.isOn()]).toEqual([{ state: 'here' }, true]);
  const older = await open(home(null));
  expect([older.sharing.state(), older.sharing.isOn(), older.changed.mock.calls.length]).toEqual([{ state: 'unknown' }, false, 0]);
  await expect(older.sharing.set(true)).rejects.toThrow();
  expect(older.sharing.isOn()).toBe(false);
  // It was updated since.
  older.sharing.carryOn(home(makeKeys().publicKey));
  await settled();
  expect(older.sharing.state()).toEqual({ state: 'ask' });
});

it('says so before the first yes when the key isn\'t the one on the pairing link', async () => {
  const [mine, other] = [makeKeys().publicKey, makeKeys().publicKey];
  expect((await open(home(mine, { fingerprint: fingerprintOf(mine) }))).sharing.state()).toEqual({ state: 'ask' });
  expect((await open(home(other, { fingerprint: fingerprintOf(mine) }))).sharing.state()).toEqual({ state: 'ask', newKey: true });
});

it('stops at once when the Home has another key, and asks again', async () => {
  const [first, second] = [makeKeys().publicKey, makeKeys().publicKey];
  const { sharing } = await open(home(first));
  await sharing.set(true);
  sharing.carryOn(home(second));
  // The Home said what it got wasn't locked for it.
  await expect(sharing.key(true)).rejects.toThrow('another key');
  expect([sharing.isOn(), sharing.state()]).toEqual([false, { state: 'ask', newKey: true }]);
  await sharing.set(true);
  expect([sharing.isOn(), await sharing.key()]).toEqual([true, second]);
  expect((await open(home(second))).sharing.state()).toEqual({ state: 'on' });
});

it('doesn\'t take a yes from Settings for a key they were never told is new', async () => {
  const [first, second] = [makeKeys().publicKey, makeKeys().publicKey];
  const { sharing } = await open(home(first));
  await sharing.set(true);
  await sharing.set(false);
  const later = createSharing({ file, home: home(second), changed: () => {} });
  await later.set(true);
  expect([later.isOn(), later.state()]).toEqual([false, { state: 'off', newKey: true }]);
  await later.set(true);
  expect(later.isOn()).toBe(true);
});

it('goes on with a Home that has a new key once it was connected again with a new link', async () => {
  const [first, second] = [makeKeys().publicKey, makeKeys().publicKey];
  await (await open(home(first))).sharing.set(true);
  expect((await open(home(second, { fingerprint: fingerprintOf(second) }))).sharing.state()).toEqual({ state: 'on' });
  expect((await open(home(second))).sharing.state()).toEqual({ state: 'on' });
});
