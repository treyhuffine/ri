/** Every browser and everything in it is made up here, and nothing asks this computer's keychain. */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { lock, makeChromium, makeFirefox, makeSafari } from './fixtures';
import { KEYCHAIN_PROGRAM, readPicked, readProfiles, readSignIns, type Ask, type ReadOptions } from './read';
import { listImportSources, type Computer, type SourceKind } from './sources';

let home: string;
let computer: Computer;
beforeEach(() => { home = fs.mkdtempSync(path.join(os.tmpdir(), 'ri-import-test-')); computer = { platform: 'darwin', home, env: {} }; });
afterEach(() => { fs.rmSync(home, { recursive: true, force: true }); });

const support = (...at: string[]) => path.join(home, 'Library', 'Application Support', ...at);
const never: Ask = async () => { throw new Error('Nothing should ask'); };
const secret = 'made up';
const locked = (domain: string, name: string, value: string) => ({ domain, name, value, locked: lock(value, { secret, rounds: 1003, host: domain }) });
const pick = (id: string, options: ReadOptions = {}) => readPicked(id, { computer, ask: never, ...options });
const read = async (index = 0, options: ReadOptions = {}) => {
  const picked = await pick(listImportSources(computer)[index].id, options);
  if (!('cookies' in picked)) throw new Error(`Got ${JSON.stringify(picked)}`);
  return picked.cookies;
};
const names = async (kind: SourceKind) => (await readProfiles(kind, { computer })).map(({ profile }) => profile).sort();
const values = async (from: Promise<Array<{ domain: string; name: string; value: string }>>) => (await from).map(({ domain, name, value }) => `${domain} ${name}=${value}`).sort();

describe('finding the other browsers', () => {
  it('lists the ones here, the one they used last first, and a profile\'s name only when there are several', () => {
    computer = { platform: 'linux', home, env: {} };
    expect(listImportSources(computer)).toEqual([]);
    const chrome = (...at: string[]) => path.join(home, '.config', 'google-chrome', ...at), firefox = path.join(home, '.mozilla', 'firefox', 'abcd1234.default-release', 'cookies.sqlite');
    const [work, own] = ['Profile 1', 'Default'].map(folder => chrome(folder, 'Network', 'Cookies'));
    for (const file of [work, own]) makeChromium(file, []).close();
    makeFirefox(firefox, []);
    fs.writeFileSync(chrome('Local State'), JSON.stringify({ profile: { info_cache: { Default: { name: 'Robin', user_name: 'robin@home.example' }, 'Profile 1': { name: 'Client work' } } } }));
    const at = (file: string, minutes: number) => fs.utimesSync(file, new Date(), new Date(Date.now() - minutes * 60_000));
    at(work, 3); at(own, 9); at(firefox, 5);
    expect(listImportSources(computer).map(({ browser, profile, locked, asks }) => [browser, profile, locked, asks])).toEqual([
      ['Chrome', 'Client work', false, null], ['Firefox', null, false, null], ['Chrome', 'Robin', false, null],
    ]);
    // What's only used to read them stays here.
    expect(Object.keys(listImportSources(computer)[0]).sort()).toEqual(['asks', 'browser', 'id', 'locked', 'profile']);
  });

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('opens nothing of theirs on a Mac, where that waits for the person, and asks which profile once they\'ve picked one', async () => {
    for (const folder of ['Default', 'Profile 12']) makeChromium(support('Google', 'Chrome', folder, 'Cookies'), [locked('.a.example', 'sid', folder)]).close();
    makeChromium(support('BraveSoftware', 'Brave-Browser', 'Default', 'Cookies'), []).close();
    const state = support('Google', 'Chrome', 'Local State');
    fs.writeFileSync(state, JSON.stringify({ profile: { info_cache: { Default: { name: 'Robin' }, 'Profile 12': { name: 'Client work' } } } }));
    makeFirefox(support('Firefox', 'Profiles', 'abcd1234.default-release', 'cookies.sqlite'), [{ domain: '.b.example', name: 'sid', value: 'Fox' }]);
    makeSafari(path.join(home, 'Library', 'Containers', 'com.apple.Safari', 'Data', 'Library', 'Cookies', 'Cookies.binarycookies'), []);
    // As macOS has it before they've answered: what's in there can be seen by its name, and not opened or listed.
    const kept = [support('Google', 'Chrome'), support('BraveSoftware', 'Brave-Browser'), support('Firefox')];
    const opened = [vi.spyOn(fs, 'openSync'), vi.spyOn(fs, 'readFileSync'), vi.spyOn(fs, 'readdirSync'), vi.spyOn(fs, 'accessSync')];
    for (const at of kept) fs.chmodSync(at, 0o100);
    fs.chmodSync(state, 0);
    try {
      expect(listImportSources(computer).map(({ id, browser, profile, asks }) => [id.split(path.sep)[0], browser, profile, asks]).sort()).toEqual([
        ['brave:', 'Brave', null, 'files-and-key'], ['chrome', 'Chrome', null, 'files-and-key'], ['firefox', 'Firefox', null, 'files'], ['safari:', 'Safari', null, 'settings'],
      ]);
      for (const each of opened) expect(each).not.toHaveBeenCalled();
      // They said no.
      expect(await pick('chrome')).toEqual({ needsAccess: true });
      await expect(readProfiles('chrome', { computer })).rejects.toThrow('macOS doesn\'t let Ri read what Chrome has. Give Ri Full Disk Access');
    } finally { vi.restoreAllMocks(); for (const at of kept) fs.chmodSync(at, 0o700); fs.chmodSync(state, 0o600); }

    const picked = await pick('chrome');
    expect(picked).toMatchObject({ choose: expect.arrayContaining([expect.objectContaining({ profile: 'Robin' }), expect.objectContaining({ profile: 'Client work' })]) });
    const work = (picked as { choose: Array<{ id: string; profile: string }> }).choose.find(({ profile }) => profile === 'Client work')!;
    expect(await pick(work.id, { ask: async () => secret })).toMatchObject({ cookies: [{ value: 'Profile 12' }] });
    // With only one there's nothing to choose.
    expect(await pick('firefox')).toMatchObject({ cookies: [{ value: 'Fox' }] });
    for (const id of ['edge', 'chrome:/etc/passwd', 'netscape', '']) await expect(pick(id)).rejects.toThrow('That browser isn\'t on this computer any more');
  });

  it.skipIf(process.platform === 'win32')('goes on with everything else while macOS waits for an answer, and gives up in the end', async () => {
    const chrome = support('Google', 'Chrome');
    for (const folder of ['Default', 'Profile 1']) makeChromium(path.join(chrome, folder, 'Cookies'), []).close();
    // Opening one of these waits for someone at the other end.
    fs.rmSync(path.join(chrome, 'Default', 'Cookies'));
    execFileSync('mkfifo', [path.join(chrome, 'Default', 'Cookies')]);
    let turns = 0;
    const turning = setInterval(() => { turns++; }, 5);
    const all = Array.from({ length: 6 }, () => readSignIns({ id: 'x', kind: 'chrome', engine: 'chromium', browser: 'Chrome', profile: null, locked: false, asks: 'files-and-key', folder: 'Default', file: path.join(chrome, 'Default', 'Cookies') }, { computer, ask: never, waitMs: 1_000 }));
    // More than Node opens at a time, and the rest of Ri still reads its files.
    await fs.promises.readFile(path.join(chrome, 'Profile 1', 'Cookies'));
    expect(turns).toBeLessThan(150);
    for (const each of await Promise.allSettled(all)) expect(each).toMatchObject({ status: 'rejected', reason: { message: 'Nobody answered when macOS asked if Ri can use Chrome\'s data. Try again, and choose Allow.' } });
    clearInterval(turning);
    expect(turns).toBeGreaterThan(50);
    expect(execFileSync('ps', ['-Ao', 'command']).toString()).not.toContain(chrome);
  });

  it('tells two profiles of one name apart by their accounts', async () => {
    for (const folder of ['Default', 'Profile 1', 'Profile 2']) makeChromium(support('Google', 'Chrome', folder, 'Cookies'), []).close();
    fs.writeFileSync(support('Google', 'Chrome', 'Local State'), JSON.stringify({ profile: { info_cache: { Default: { name: 'Robin', user_name: 'robin@home.example' }, 'Profile 1': { name: 'Robin', user_name: 'robin@work.example' }, 'Profile 2': { name: 'Robin' } } } }));
    expect(await names('chrome')).toEqual(['Robin', 'Robin (robin@home.example)', 'Robin (robin@work.example)']);
  });

  it('knows Firefox\'s profiles by their names, wherever they are', async () => {
    const elsewhere = path.join(home, 'Elsewhere');
    makeFirefox(support('Firefox', 'Profiles', 'x.work', 'cookies.sqlite'), []);
    makeFirefox(path.join(elsewhere, 'cookies.sqlite'), []);
    fs.writeFileSync(support('Firefox', 'profiles.ini'), `[Install4F96]\nDefault=Profiles/x.work\n\n[Profile0]\nName=Work\nIsRelative=1\nPath=Profiles/x.work\n\n[Profile1]\nName=On a drive\nIsRelative=0\nPath=${elsewhere}\n\n[Profile2]\nName=Never opened\nIsRelative=1\nPath=Profiles/none\n`);
    expect(await names('firefox')).toEqual(['On a drive', 'Work']);
  });

  it('says what stands in the way of the ones it can\'t read', () => {
    computer = { platform: 'win32', home, env: { LOCALAPPDATA: path.join(home, 'Local'), APPDATA: path.join(home, 'Roaming') } };
    makeChromium(path.join(home, 'Local', 'Google', 'Chrome', 'User Data', 'Default', 'Network', 'Cookies'), []).close();
    makeFirefox(path.join(home, 'Roaming', 'Mozilla', 'Firefox', 'Profiles', 'x.default', 'cookies.sqlite'), []);
    expect(listImportSources(computer).map(({ browser, locked }) => [browser, locked])).toEqual([['Firefox', false], ['Chrome', true]]);
  });

  it('looks where Linux keeps them, in a package of its own too', () => {
    computer = { platform: 'linux', home, env: { XDG_CONFIG_HOME: path.join(home, 'settings') } };
    makeChromium(path.join(home, 'settings', 'google-chrome', 'Default', 'Cookies'), []).close();
    makeChromium(path.join(home, '.var', 'app', 'com.brave.Browser', 'config', 'BraveSoftware', 'Brave-Browser', 'Default', 'Cookies'), []).close();
    makeFirefox(path.join(home, 'snap', 'firefox', 'common', '.mozilla', 'firefox', 'x.default', 'cookies.sqlite'), []);
    expect(listImportSources(computer).map(({ browser }) => browser).sort()).toEqual(['Brave', 'Chrome', 'Firefox']);
  });
});

describe('Chrome and the browsers made from it', () => {
  const file = () => support('Google', 'Chrome', 'Default', 'Network', 'Cookies');

  it('unlocks what it has on a Mac, with the key macOS gives, while it stays open', async () => {
    const db = makeChromium(file(), [
      locked('.northwind.example', 'sid', 'Robin'), locked('app.northwind.example', 'seat', '4'),
      { domain: 'localhost', name: 'dev', value: 'plain', secure: false },
      { ...locked('.northwind.example', 'gone', 'x'), expires: 1_700_000_000 },
      // Nothing about who they are: a bot check, a counter, and what a site has inside another.
      locked('.northwind.example', 'cf_clearance', 'x'), locked('.northwind.example', '_ga', 'x'), { ...locked('.widget.example', 'w', 'x'), inside: 'https://northwind.example' },
      // Locked with a key nobody has any more.
      { domain: '.old.example', name: 'sid', value: '', locked: lock('x', { secret: 'another', rounds: 1003, host: '.old.example' }) },
    ], { unsaved: true });
    const ask = vi.fn<Ask>(async () => secret);
    const cookies = await read(0, { ask });
    expect(await values(Promise.resolve(cookies))).toEqual(['.northwind.example sid=Robin', 'app.northwind.example seat=4', 'localhost dev=plain']);
    expect(cookies[0]).toMatchObject({ path: '/', httpOnly: true, secure: true, sameSite: 'Lax', partition: null, expires: expect.closeTo(Date.now() / 1000 + 86_400, -2) });
    expect(ask).toHaveBeenCalledExactlyOnceWith(KEYCHAIN_PROGRAM, ['find-generic-password', '-w', '-s', 'Chrome Safe Storage', '-a', 'Chrome'], undefined);
    db.close();
  });

  it('reads an older one, where nothing says which site a value is for', async () => {
    makeChromium(support('Google', 'Chrome', 'Default', 'Cookies'), [{ domain: '.a.example', name: 'sid', value: '', locked: lock('Robin', { secret, rounds: 1003, host: '.a.example', bound: false }) }], { version: 23 }).close();
    expect(await values(read(0, { ask: async () => secret }))).toEqual(['.a.example sid=Robin']);
  });

  it('takes one site by any address of it, and all of that site', async () => {
    makeChromium(file(), [
      locked('.northwind.example', 'sid', '1'), locked('accounts.northwind.example', 'login', '2'), locked('.other.example', 'sid', '3'), locked('.example-northwind.example', 'sid', '4'),
    ]).close();
    const ask = async () => secret;
    const all = ['.northwind.example sid=1', 'accounts.northwind.example login=2'];
    for (const site of ['northwind.example', 'www.northwind.example', 'mail.northwind.example']) expect(await values(read(0, { ask, site }))).toEqual(all);
    await expect(read(0, { ask: never, site: 'www.elsewhere.example' })).rejects.toThrow('You aren\'t signed in to elsewhere.example in Chrome.');
  });

  it('says what to do when macOS doesn\'t hand the key over', async () => {
    makeChromium(file(), [locked('.a.example', 'sid', 'x')]).close();
    const fails = (code: number): Ask => async () => { throw Object.assign(new Error('security failed'), { code }); };
    await expect(read(0, { ask: fails(128) })).rejects.toThrow('Try again, and choose Allow when macOS asks.');
    await expect(read(0, { ask: fails(44) })).rejects.toThrow('Open Chrome once, then try again.');
    await expect(read(0, { ask: fails(36) })).rejects.toThrow('This Mac\'s keychain is locked.');
    await expect(read(0, { ask: async () => 'the wrong one' })).rejects.toThrow('Ri couldn\'t unlock what Chrome has.');
  });

  it('uses the key everyone has on Linux, and the keyring\'s when there is one', async () => {
    computer = { platform: 'linux', home, env: {} };
    const at = path.join(home, '.config', 'microsoft-edge', 'Default', 'Cookies');
    const made = (domain: string, value: string, key: string, kind: string) => ({ domain, name: 'sid', value: '', locked: lock(value, { secret: key, rounds: 1, kind, host: domain }) });
    makeChromium(at, [made('.a.example', 'open', 'peanuts', 'v10'), made('.b.example', 'empty', '', 'v10'), made('.c.example', 'ring', secret, 'v11')]).close();
    const ask = vi.fn<Ask>(async command => { if (command === 'secret-tool') return secret; throw new Error('not installed'); });
    expect(await values(read(0, { ask }))).toEqual(['.a.example sid=open', '.b.example sid=empty', '.c.example sid=ring']);
    // Whichever name this one's keyring has it under.
    const underChromium: Ask = async (_command, args) => (args.at(-1) === 'chromium' ? secret : '');
    expect(await values(read(0, { ask: underChromium, site: 'c.example' }))).toEqual(['.c.example sid=ring']);
    // Without a keyring, what it doesn't need one for still comes along.
    expect(await values(read(0))).toEqual(['.a.example sid=open', '.b.example sid=empty']);
    await expect(read(0, { site: 'c.example' })).rejects.toThrow('Unlock the keyring');
  });

  it('says so when there\'s nothing, or nothing it can read', async () => {
    makeChromium(file(), []).close();
    await expect(read()).rejects.toThrow('You aren\'t signed in to anything in Chrome.');
    const [source] = await readProfiles('chrome', { computer });
    fs.writeFileSync(file(), 'not a database, and long enough to look at'.repeat(40));
    await expect(readSignIns(source, { computer, ask: never })).rejects.toThrow('Ri couldn\'t read what Chrome has.');
    fs.rmSync(file());
    await expect(readSignIns(source, { computer, ask: never })).rejects.toThrow('Chrome isn\'t on this computer any more.');
    await expect(readSignIns({ ...source, locked: true }, { computer, ask: never })).rejects.toThrow('Windows doesn\'t let other apps read what Chrome has.');
  });

  it('leaves no copy behind', async () => {
    makeChromium(file(), [locked('.a.example', 'sid', 'x')]).close();
    const temporary = fs.mkdtempSync(path.join(home, 'tmp-'));
    vi.spyOn(os, 'tmpdir').mockReturnValue(temporary);
    try {
      await read(0, { ask: async () => { expect(fs.readdirSync(temporary)).toEqual([]); return secret; } });
      await expect(read(0, { ask: async () => 'wrong' })).rejects.toThrow();
      expect(fs.readdirSync(temporary)).toEqual([]);
    } finally { vi.restoreAllMocks(); }
  });
});

describe('Firefox and Safari', () => {
  const firefox = () => support('Firefox', 'Profiles', 'x.default', 'cookies.sqlite');

  it('reads Firefox, except what it keeps apart', async () => {
    makeFirefox(firefox(), [
      { domain: '.northwind.example', name: 'sid', value: 'Robin', sameSite: 0 }, { domain: 'insecure.example', name: 'sid', value: 'a', sameSite: 0, secure: false }, { domain: 'quiet.example', name: 'sid', value: 'b', sameSite: 256 },
      { domain: '.northwind.example', name: 'sid', value: 'In a container', inside: '^userContextId=2' }, { domain: '.widget.example', name: 'w', value: 'x', inside: '^partitionKey=%28https%2Cnorthwind.example%29' },
    ]);
    const cookies = await read();
    expect(cookies.map(({ domain, value, sameSite }) => [domain, value, sameSite])).toEqual([['.northwind.example', 'Robin', 'None'], ['insecure.example', 'a', null], ['quiet.example', 'b', null]]);
    expect(cookies[0].expires).toBeCloseTo(Date.now() / 1000 + 86_400, -2);
  });

  it('reads an older Firefox, which counted in seconds and guessed what a site never said', async () => {
    makeFirefox(firefox(), [{ domain: '.a.example', name: 'said', value: 'x', sameSite: 1, raw: 1 }, { domain: '.a.example', name: 'never', value: 'x', sameSite: 1, raw: 0 }], 12);
    const cookies = await read();
    expect(cookies.map(({ name, sameSite }) => [name, sameSite])).toEqual([['said', 'Lax'], ['never', null]]);
    expect(cookies[0].expires).toBeCloseTo(Date.now() / 1000 + 86_400, -2);
  });

  it('reads Safari\'s own file, and refuses one it doesn\'t understand', async () => {
    const file = path.join(home, 'Library', 'Containers', 'com.apple.Safari', 'Data', 'Library', 'Cookies', 'Cookies.binarycookies');
    makeSafari(file, [{ domain: '.northwind.example', name: 'sid', value: 'Robin' }, { domain: 'app.northwind.example', name: 'ends', value: 'with it', path: '/app', expires: 0, secure: false, httpOnly: false }]);
    const [first, second] = await read();
    expect(first).toMatchObject({ domain: '.northwind.example', name: 'sid', value: 'Robin', path: '/', secure: true, httpOnly: true, sameSite: null });
    expect(first.expires).toBeCloseTo(Date.now() / 1000 + 86_400, -2);
    expect(second).toMatchObject({ domain: 'app.northwind.example', path: '/app', expires: null, secure: false, httpOnly: false });
    const whole = fs.readFileSync(file);
    for (const broken of [whole.subarray(0, 60), Buffer.from('something else'), Buffer.concat([whole.subarray(0, 20), Buffer.alloc(8, 0xff), whole.subarray(28)])]) {
      fs.writeFileSync(file, broken);
      await expect(read()).rejects.toThrow('Ri couldn\'t read what Safari has.');
    }
  });

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('sees that Safari is kept away from it', async () => {
    const file = path.join(home, 'Library', 'Containers', 'com.apple.Safari', 'Data', 'Library', 'Cookies', 'Cookies.binarycookies');
    makeSafari(file, []);
    fs.chmodSync(file, 0);
    const [safari] = listImportSources(computer);
    expect(safari).toMatchObject({ browser: 'Safari', asks: 'settings' });
    expect(await pick(safari.id)).toEqual({ needsAccess: true });
  });
});
