import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash, generateKeyPairSync } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ARCHES, INSTALL_SCRIPT, checkDebs, compareVersions, debsFromDownloads, decide, parseSrcinfo, plan, renderPkgbuild, stableRelease, trustedKeys } from './aur-package.mjs';
import { signEnvelope, signKeys } from './release-keys.mjs';

const RELEASES = 'https://github.com/dynamismlabs/ri/releases/download';
const sha = (text: string) => createHash('sha256').update(text).digest('hex');
const deb = (version: string, listed: string, name: string, body = name) =>
  ({ platform: 'linux', arch: listed, kind: 'deb', name, url: `${RELEASES}/v${version}/${name}`, sha256: sha(body), size: body.length });
// The shape release-downloads.mjs writes, with the files around the debs that must be ignored.
const downloads = (version: string) => ({
  format: 1, version, files: [
    { platform: 'mac', arch: 'arm64', kind: 'dmg', name: `Ri-${version}-arm64.dmg`, url: `${RELEASES}/v${version}/Ri-${version}-arm64.dmg`, sha256: sha('dmg') },
    { platform: 'linux', arch: 'arm64', kind: 'appimage', name: `Ri-${version}-arm64.AppImage`, url: `${RELEASES}/v${version}/Ri-${version}-arm64.AppImage`, sha256: sha('appimage') },
    deb(version, 'arm64', `ri-desktop_${version}_arm64.deb`),
    deb(version, 'x64', `ri-desktop_${version}_amd64.deb`),
  ],
});
const stableEntry = (overrides: object = {}) => ({ format: 1, channel: 'stable', platform: 'linux', arch: 'x64', version: '0.1.2', withdrawn: false, ...overrides });
const unsigned = (release: object) => ({ keyid: 'k', payload: Buffer.from(JSON.stringify(release)).toString('base64'), signature: 's' });

let root: string;
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'ri-aur-')); });
afterEach(() => { fs.rmSync(root, { recursive: true, force: true }); });

describe('versions', () => {
  it('orders x.y.z by number, not text', () => {
    expect(compareVersions('0.1.10', '0.1.9')).toBeGreaterThan(0);
    expect(compareVersions('0.2.0', '0.10.0')).toBeLessThan(0);
    expect(compareVersions('1.0.0', '1.0.0')).toBe(0);
  });
  it('refuses anything that is not a release version', () => {
    expect(() => compareVersions('0.1.2-beta', '0.1.2')).toThrow('Not a release version');
  });
});

describe('the stable channel', () => {
  // A root key, an online key it lists, and a stable entry the online key signs, as publishing makes them.
  const keys = () => {
    const rootPair = generateKeyPairSync('ed25519');
    const online = generateKeyPairSync('ed25519');
    const rootPublic = rootPair.publicKey.export({ type: 'spki', format: 'pem' }).toString();
    const keysFile = path.join(root, 'release-keys.json');
    fs.writeFileSync(keysFile, JSON.stringify(signKeys(1, [online.publicKey], rootPair.privateKey)));
    return { rootPair, online, rootPublic, keysFile };
  };

  it('reads the version and the withdraw mark from a signed entry', () => {
    const { online, rootPublic, keysFile } = keys();
    const trusted = trustedKeys(rootPublic, null, keysFile);
    expect(stableRelease(signEnvelope(stableEntry(), online.privateKey), trusted)).toEqual({ version: '0.1.2', withdrawn: false });
    expect(stableRelease(signEnvelope(stableEntry({ withdrawn: true }), online.privateKey), trusted)).toEqual({ version: '0.1.2', withdrawn: true });
  });
  it('refuses an entry no listed key signed, or one whose payload changed', () => {
    const { online, rootPublic, keysFile } = keys();
    const trusted = trustedKeys(rootPublic, null, keysFile);
    const stranger = generateKeyPairSync('ed25519');
    expect(() => stableRelease(signEnvelope(stableEntry(), stranger.privateKey), trusted)).toThrow('which no keys file lists');
    const forged = { ...signEnvelope(stableEntry(), online.privateKey), payload: Buffer.from(JSON.stringify(stableEntry({ version: '0.1.5' }))).toString('base64') };
    expect(() => stableRelease(forged, trusted)).toThrow('bad signature');
  });
  it("uses the feed's keys file when it is newer than the checkout's", () => {
    const { rootPair, rootPublic, keysFile } = keys();
    const rotated = generateKeyPairSync('ed25519');
    const feedKeys = signKeys(2, [rotated.publicKey], rootPair.privateKey);
    expect(stableRelease(signEnvelope(stableEntry(), rotated.privateKey), trustedKeys(rootPublic, feedKeys, keysFile)).version).toBe('0.1.2');
  });
  it('refuses another channel or platform', () => {
    expect(() => stableRelease(unsigned(stableEntry({ channel: 'latest' })))).toThrow('Not the stable');
    expect(() => stableRelease(unsigned(stableEntry({ platform: 'darwin' })))).toThrow('Not the stable');
  });
});

describe('whether a run packages anything', () => {
  const stable = { version: '0.1.5', withdrawn: false };
  it('packages a requested version as is, and refuses one that is not a version', () => {
    expect(decide({ event: 'workflow_dispatch', requested: '0.1.2', stable: undefined })).toMatchObject({ version: '0.1.2', needed: true });
    expect(() => decide({ event: 'workflow_dispatch', requested: 'v0.1.2' })).toThrow('Not a release version');
  });
  it('publishes nothing for a withdrawn stable, and still builds it as a pull request check', () => {
    for (const event of ['workflow_run', 'push', 'workflow_dispatch']) expect(decide({ event, stable: { ...stable, withdrawn: true } })).toMatchObject({ needed: false });
    expect(decide({ event: 'pull_request', stable: { ...stable, withdrawn: true } })).toMatchObject({ version: '0.1.5', needed: true });
  });
  it('skips a release run when the AUR already has stable or newer', () => {
    expect(decide({ event: 'workflow_run', stable, published: '0.1.5-2' })).toMatchObject({ needed: false });
    expect(decide({ event: 'workflow_run', stable, published: '0.1.6-1' })).toMatchObject({ needed: false });
    expect(decide({ event: 'workflow_run', stable, published: '0.1.2-1' })).toMatchObject({ needed: true });
    expect(decide({ event: 'workflow_run', stable })).toMatchObject({ needed: true });
  });
  it('still rebuilds the same version for a packaging change on main', () => {
    expect(decide({ event: 'push', stable, published: '0.1.5-1' })).toMatchObject({ needed: true });
  });
});

describe('the debs', () => {
  it('takes one deb for each architecture from the downloads list', () => {
    expect(debsFromDownloads(downloads('0.1.2'), '0.1.2')).toEqual([
      { arch: 'x86_64', deb: 'amd64', name: 'ri-desktop_0.1.2_amd64.deb', sha256: sha('ri-desktop_0.1.2_amd64.deb'), repo: 'dynamismlabs/ri' },
      { arch: 'aarch64', deb: 'arm64', name: 'ri-desktop_0.1.2_arm64.deb', sha256: sha('ri-desktop_0.1.2_arm64.deb'), repo: 'dynamismlabs/ri' },
    ]);
  });
  it("takes a release from where the repository is now, and packages that address", () => {
    const now = JSON.parse(JSON.stringify(downloads('0.1.2')).replaceAll('dynamismlabs/ri', 'treyhuffine/ri'));
    const debs = debsFromDownloads(now, '0.1.2');
    expect(debs.map(d => d.repo)).toEqual(['treyhuffine/ri', 'treyhuffine/ri']);
    const pkgbuild = renderPkgbuild({ version: '0.1.2', pkgrel: 1, debs });
    expect(pkgbuild).toContain('::https://github.com/treyhuffine/ri/releases/download/v${pkgver}/ri-desktop_${pkgver}_amd64.deb")');
    expect(pkgbuild).not.toContain('dynamismlabs');
  });
  it('refuses a list for another version, a missing architecture, or a deb from elsewhere', () => {
    expect(() => debsFromDownloads(downloads('0.1.2'), '0.1.3')).toThrow('not 0.1.3');
    const missing = downloads('0.1.2');
    missing.files = missing.files.filter(f => f.arch !== 'x64');
    expect(() => debsFromDownloads(missing, '0.1.2')).toThrow('no x64 deb');
    const moved = downloads('0.1.2');
    moved.files[3].url = 'https://example.com/ri-desktop_0.1.2_amd64.deb';
    expect(() => debsFromDownloads(moved, '0.1.2')).toThrow('Unexpected deb address');
    moved.files[3].url = 'https://github.com/someone-else/ri/releases/download/v0.1.2/ri-desktop_0.1.2_amd64.deb';
    expect(() => debsFromDownloads(moved, '0.1.2')).toThrow('Unexpected deb address');
  });
  it('refuses a downloaded deb whose bytes differ from the list', async () => {
    const debs = debsFromDownloads(downloads('0.1.2'), '0.1.2');
    for (const d of debs) fs.writeFileSync(path.join(root, d.name), d.name);
    await expect(checkDebs(debs, root)).resolves.toBeUndefined();
    fs.writeFileSync(path.join(root, debs[1].name), 'something else');
    await expect(checkDebs(debs, root)).rejects.toThrow('but the release lists');
  });
});

describe('the PKGBUILD', () => {
  const debs = debsFromDownloads(downloads('0.1.2'), '0.1.2');
  const pkgbuild = renderPkgbuild({ version: '0.1.2', pkgrel: 1, debs });

  it('downloads each architecture deb from its release and pins its checksum', () => {
    expect(pkgbuild).toContain('pkgver=0.1.2\npkgrel=1\n');
    expect(pkgbuild).toContain(`source_x86_64=("ri-desktop_\${pkgver}_amd64.deb::${RELEASES}/v\${pkgver}/ri-desktop_\${pkgver}_amd64.deb")`);
    expect(pkgbuild).toContain(`source_aarch64=("ri-desktop_\${pkgver}_arm64.deb::${RELEASES}/v\${pkgver}/ri-desktop_\${pkgver}_arm64.deb")`);
    expect(pkgbuild).toContain(`sha256sums_x86_64=('${sha('ri-desktop_0.1.2_amd64.deb')}')`);
    expect(pkgbuild).toContain(`sha256sums_aarch64=('${sha('ri-desktop_0.1.2_arm64.deb')}')`);
    expect(pkgbuild).toContain(`arch=(${ARCHES.map(a => `'${a.arch}'`).join(' ')})`);
  });
  it("reads the app straight from this architecture's deb, never a leftover data.tar", () => {
    expect(pkgbuild).toContain('noextract=("ri-desktop_${pkgver}_amd64.deb" "ri-desktop_${pkgver}_arm64.deb")');
    expect(pkgbuild).toContain('    x86_64) deb=amd64 ;;\n    aarch64) deb=arm64 ;;');
    expect(pkgbuild).toContain(`bsdtar -xOf "ri-desktop_\${pkgver}_\${deb}.deb" 'data.tar.*' | bsdtar -xf - -C "$pkgdir"`);
  });
  it("leaves /usr/bin/ri to Ruby and marks the copy as pacman's", () => {
    expect(pkgbuild).toContain('ln -s /opt/Ri/ri "$pkgdir/usr/bin/ri-desktop"');
    expect(pkgbuild).not.toMatch(/\$pkgdir\/usr\/bin\/ri["/]/);
    expect(pkgbuild).toContain(`printf 'pacman\\n' > "$pkgdir/opt/Ri/resources/package-type"`);
    expect(pkgbuild).toContain("options=('!strip' '!debug')");
  });
  it('refuses a bad pkgrel', () => {
    expect(() => renderPkgbuild({ version: '0.1.2', pkgrel: 0, debs })).toThrow('Bad pkgrel');
  });
});

describe('the install script', () => {
  const script = fs.readFileSync(INSTALL_SCRIPT, 'utf8');
  it("keeps Chromium's setuid helper wherever a kernel turns off unprivileged namespaces", () => {
    expect(script).toContain('/proc/sys/kernel/unprivileged_userns_clone');
    expect(script).toContain('/proc/sys/user/max_user_namespaces');
    expect(script).toContain('chmod 4755 /opt/Ri/chrome-sandbox');
  });
});

describe('what the AUR gets', () => {
  const debs = (version: string) => debsFromDownloads(downloads(version), version);
  const srcinfo = (pkgver: string, pkgrel: number | string, epoch?: number) =>
    `pkgbase = ri-bin\n\tpkgdesc = Ri\n\tpkgver = ${pkgver}\n\tpkgrel = ${pkgrel}\n${epoch ? `\tepoch = ${epoch}\n` : ''}\tarch = x86_64\n`;
  const published = (version: string, pkgrel: number) =>
    ({ srcinfo: srcinfo(version, pkgrel), pkgbuild: renderPkgbuild({ version, pkgrel, debs: debs(version) }), install: fs.readFileSync(INSTALL_SCRIPT, 'utf8') });

  it('reads pkgver and pkgrel from .SRCINFO, and treats an empty repository as new', () => {
    expect(parseSrcinfo(srcinfo('0.1.2', 3))).toEqual({ pkgver: '0.1.2', pkgrel: 3 });
    expect(parseSrcinfo(undefined)).toBeNull();
    expect(parseSrcinfo('')).toBeNull();
  });
  it('stops at anything this script never writes, rather than publish over it', () => {
    expect(() => parseSrcinfo(srcinfo('0.1.2', '2.1'))).toThrow('0.1.2-2.1')
    expect(() => parseSrcinfo(srcinfo('0.1.2', 1, 1))).toThrow('epoch 1');
    expect(() => parseSrcinfo('pkgbase = ri-bin\n')).toThrow('undefined-undefined');
    expect(() => plan({ version: '0.1.3', debs: debs('0.1.3'), current: { ...published('0.1.2', 2), srcinfo: srcinfo('0.1.2', '2.1') } })).toThrow('by hand');
  });
  it('starts a new package, and each new version, at pkgrel 1', () => {
    expect(plan({ version: '0.1.2', debs: debs('0.1.2') })).toMatchObject({ publish: true, pkgver: '0.1.2', pkgrel: 1 });
    expect(plan({ version: '0.1.5', debs: debs('0.1.5'), current: published('0.1.2', 2) })).toMatchObject({ publish: true, pkgver: '0.1.5', pkgrel: 1 });
  });
  it('skips a package the AUR already has', () => {
    expect(plan({ version: '0.1.2', debs: debs('0.1.2'), current: published('0.1.2', 2) })).toEqual({ publish: false, reason: 'the AUR already has 0.1.2-2' });
  });
  it('takes the next pkgrel when only the packaging changed', () => {
    const current = { ...published('0.1.2', 2), install: 'post_install() { :; }\n' };
    expect(plan({ version: '0.1.2', debs: debs('0.1.2'), current })).toMatchObject({ publish: true, pkgver: '0.1.2', pkgrel: 3 });
  });
  it('never moves the AUR back to an older stable', () => {
    expect(plan({ version: '0.1.2', debs: debs('0.1.2'), current: published('0.1.5', 1) }))
      .toEqual({ publish: false, reason: 'the AUR has 0.1.5, newer than stable 0.1.2' });
  });
});
