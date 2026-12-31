/** Whether two computers share sign-ins: who is asked, and what they said. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { makeKeys } from '../src/lib/browser/sign-ins/lock';
import { createSharing, everShared, type SharingHome } from './browser-sharing';

let directory: string;
let file: string;
beforeEach(() => { directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ri-sharing-')); file = path.join(directory, 'browser', 'home-sharing.json'); });
afterEach(() => { fs.rmSync(directory, { recursive: true, force: true }); });

const answers = (key: string | null) => vi.fn(async () => (key ? Response.json({ key, computer: 'Studio Mac' }) : new Response('{}', { status: 404 })));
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
  expect([sharing.state(), sharing.isOn(), changed.mock.calls.length]).toEqual([{ state: 'ask', computer: 'Studio Mac' }, false, 1]);
  expect(everShared(file)).toBe(false);
  await sharing.set(true);
  expect([sharing.state(), sharing.isOn(), await sharing.key()]).toEqual([{ state: 'on', computer: 'Studio Mac' }, true, publicKey]);
  // On from the start the next time, before the Home has said anything.
  const again = createSharing({ file, home: home(publicKey), changed });
  expect([again.isOn(), again.state()]).toEqual([true, { state: 'on' }]);
  await again.set(false);
  expect([again.isOn(), again.state()]).toEqual([false, { state: 'off' }]);
  // What came from there is still on this computer.
  expect(everShared(file)).toBe(true);
  expect((await open(home(publicKey))).sharing.state()).toEqual({ state: 'off', computer: 'Studio Mac' });
});

it.each([[true], [false]])('still does and says what it did when a change can\'t be saved (from %s)', async on => {
  const { sharing, changed } = await open(home(makeKeys().publicKey));
  await sharing.set(on);
  const before = [sharing.isOn(), sharing.state()];
  changed.mockClear();
  // Nothing can be written over a folder.
  fs.mkdirSync(`${file}.tmp`);
  await expect(sharing.set(!on)).rejects.toThrow();
  expect([sharing.isOn(), sharing.state()]).toEqual(before);
  expect(changed).not.toHaveBeenCalled();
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
  expect(older.sharing.state()).toEqual({ state: 'ask', computer: 'Studio Mac' });
});

it('goes on with a Home that was restored or moved, without a word', async () => {
  const [first, second] = [makeKeys().publicKey, makeKeys().publicKey];
  const { sharing } = await open(home(first));
  await sharing.set(true);
  sharing.carryOn(home(second));
  // What it was sent wasn't locked for the key it has now, so the app asks for that.
  expect(await sharing.key(true)).toBe(second);
  expect([sharing.isOn(), await sharing.key()]).toEqual([true, second]);
});
