/**
 * The Arch Linux package: ri-bin on the AUR (docs/publishing.md, "Arch Linux").
 * It repackages the stable release's .deb for x86_64 and aarch64, the way most
 * Electron apps reach Arch. pacman owns the app, and the Ri inside it keeps updating
 * from the feed, exactly as in the deb.
 *
 *   node desktop/aur-package.mjs decide --event <name> [--version <x.y.z>] [--published <pkgver-pkgrel>]
 *     prints version=, needed= and reason= lines for the workflow: the requested version,
 *     or the one the signed stable channel offers
 *   node desktop/aur-package.mjs stable
 *     prints the version the signed stable channel offers, and "withdrawn" when it is
 *   node desktop/aur-package.mjs render --version <x.y.z> --downloads <downloads.json> --debs <folder> --out <folder> [--current <AUR clone>]
 *     checks both debs against the release's downloads list, writes PKGBUILD and
 *     ri-bin.install, and prints `publish <pkgver>-<pkgrel>` or `skip <reason>`
 *
 * The stable channel is read from its signed feed entry, checked against the release root
 * key in RI_RELEASE_PUBLIC_KEY (docs/publishing.md, "Signing keys").
 * Runs in .github/workflows/aur.yml, which also builds, installs, opens and publishes it.
 */
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { sha256File } from './release-downloads.mjs';
import { KEYS_FILE, openEnvelope, openKeys, readKeysFile } from './release-keys.mjs';

export const FEED = 'https://releases.ri.app/';
/** Ri's repository on GitHub, where it is and where it was before December 2026. A release's
 * files keep the address they were published under, and GitHub forwards the old one. */
export const REPOSITORIES = ['treyhuffine/ri', 'dynamismlabs/ri'];
const releasesOf = repo => `https://github.com/${repo}/releases/download`;
export const INSTALL_SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), 'aur', 'ri-bin.install');

/** Each architecture: Arch's name, the deb's, and the downloads list's. */
export const ARCHES = [
  { arch: 'x86_64', deb: 'amd64', listed: 'x64' },
  { arch: 'aarch64', deb: 'arm64', listed: 'arm64' },
];

const debName = (version, deb) => `ri-desktop_${version}_${deb}.deb`;

export function parseVersion(version) {
  if (typeof version !== 'string' || !/^\d+\.\d+\.\d+$/.test(version)) throw new Error(`Not a release version: ${version}`);
  return version.split('.').map(Number);
}

/** Negative when a is older than b, as `vercmp` orders plain x.y.z versions. */
export function compareVersions(a, b) {
  const [x, y] = [parseVersion(a), parseVersion(b)];
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i];
  return 0;
}

/** The online keys allowed to sign the feed: the newer of the checkout's keys file and
 * the feed's own, each checked against the root key, the way publishing chooses. */
export function trustedKeys(root, feedKeys, keysFile = KEYS_FILE) {
  const local = readKeysFile(keysFile, root);
  const remote = feedKeys ? openKeys(feedKeys, root, "The feed's keys file") : null;
  return (remote && remote.version > local.version ? remote : local).keys;
}

/** What the stable channel offers for Linux: its version, and whether it was withdrawn.
 * A withdraw keeps the signed entry and marks it (desktop/publish-release.mjs). Without
 * `keys` the entry is read unchecked, which only a pull request's check may do. */
export function stableRelease(entry, keys) {
  const release = keys ? openEnvelope(entry, keys, 'The stable feed entry') : JSON.parse(Buffer.from(entry.payload, 'base64').toString('utf8'));
  if (release?.channel !== 'stable' || release?.platform !== 'linux') throw new Error(`Not the stable Linux feed entry: ${release?.channel} ${release?.platform}`);
  parseVersion(release.version);
  return { version: release.version, withdrawn: release.withdrawn === true };
}

/**
 * Whether a run packages anything, and which version. A requested version is used as is.
 * Otherwise stable's, except that a withdrawn stable publishes nothing (a pull request
 * still builds it, as a check that can't publish). After a release run (which also comes
 * weekly, to refresh the feed), nothing is built when the AUR already has stable or newer.
 * Packaging changes on main still rebuild, to publish the same version's next pkgrel.
 * @param {{ event: string, requested?: string, stable?: { version: string, withdrawn: boolean }, published?: string }} run
 */
export function decide({ event, requested, stable, published }) {
  if (requested) {
    parseVersion(requested);
    return { version: requested, needed: true, reason: `packaging ${requested}, as requested` };
  }
  const { version, withdrawn } = stable;
  if (withdrawn && event !== 'pull_request') return { version, needed: false, reason: `stable ${version} is withdrawn, so nothing publishes until a newer version is promoted` };
  const onAur = /^(\d+\.\d+\.\d+)-\d+$/.exec(published ?? '')?.[1];
  if (event === 'workflow_run' && onAur && compareVersions(version, onAur) <= 0) return { version, needed: false, reason: `the AUR already has ${published}` };
  return { version, needed: true, reason: `packaging stable ${version}${withdrawn ? ' (withdrawn, built as a check)' : ''}${published ? `, the AUR has ${published}` : ''}` };
}

/** Each architecture's deb from a version's downloads list, with the checksum it promises. */
export function debsFromDownloads(downloads, version) {
  if (downloads.version !== version) throw new Error(`The downloads list is for ${downloads.version}, not ${version}`);
  return ARCHES.map(({ arch, deb, listed }) => {
    const file = downloads.files.find(f => f.platform === 'linux' && f.kind === 'deb' && f.arch === listed);
    if (!file) throw new Error(`${version} has no ${listed} deb`);
    if (file.name !== debName(version, deb)) throw new Error(`Unexpected deb name ${file.name}`);
    const repo = REPOSITORIES.find(name => file.url === `${releasesOf(name)}/v${version}/${file.name}`);
    if (!repo) throw new Error(`Unexpected deb address ${file.url}`);
    if (!/^[0-9a-f]{64}$/.test(file.sha256)) throw new Error(`No checksum for ${file.name}`);
    return { arch, deb, name: file.name, sha256: file.sha256, repo };
  });
}

/** Hashes the downloaded debs and refuses any that differs from the list. */
export async function checkDebs(debs, folder) {
  for (const deb of debs) {
    const { sha256 } = await sha256File(path.join(folder, deb.name));
    if (sha256 !== deb.sha256) throw new Error(`${deb.name} is ${sha256}, but the release lists ${deb.sha256}`);
  }
}

const q = value => `'${value}'`;

export function renderPkgbuild({ version, pkgrel, debs }) {
  parseVersion(version);
  if (!Number.isInteger(pkgrel) || pkgrel < 1) throw new Error(`Bad pkgrel ${pkgrel}`);
  const byArch = Object.fromEntries(debs.map(deb => [deb.arch, deb]));
  const lines = [
    '# Maintainer: Ri contributors',
    `# Written by desktop/aur-package.mjs in https://github.com/${byArch[ARCHES[0].arch].repo} for each stable release. Change it there.`,
    'pkgname=ri-bin',
    `pkgver=${version}`,
    `pkgrel=${pkgrel}`,
    "pkgdesc='Your agents, tasks and notes in one place, on the AI plans you already pay for'",
    `arch=(${ARCHES.map(a => q(a.arch)).join(' ')})`,
    "url='https://ri.app'",
    // The repository has no license file yet. The deb says "unknown" too.
    "license=('LicenseRef-unknown')",
    // electron-builder's deb dependencies in Arch's names, and what namcap finds the app
    // links beyond them: dbus (Electron), libatomic (the bundled Node), the icon theme.
    "depends=('alsa-lib' 'at-spi2-core' 'dbus' 'gtk3' 'hicolor-icon-theme' 'libatomic' 'libnotify' 'libsecret' 'libxss' 'libxtst' 'nss' 'util-linux-libs' 'xdg-utils')",
    "optdepends=('git: for agents working in git folders'",
    "            'chromium: the agent browser, or any Chromium-based browser'",
    "            'libappindicator-gtk3: the tray icon on desktops that need it')",
    "provides=('ri-desktop')",
    "conflicts=('ri-desktop')",
    "options=('!strip' '!debug')",
    'install=ri-bin.install',
    ...ARCHES.map(({ arch, deb }) => `source_${arch}=("${debName('${pkgver}', deb)}::${releasesOf(byArch[arch].repo)}/v\${pkgver}/${debName('${pkgver}', deb)}")`),
    ...ARCHES.map(({ arch }) => `sha256sums_${arch}=(${q(byArch[arch].sha256)})`),
    // Read straight from the deb in package(), so a data.tar left by an older build can't get in.
    `noextract=(${ARCHES.map(({ deb }) => `"${debName('${pkgver}', deb)}"`).join(' ')})`,
    '',
    'package() {',
    '  local deb',
    '  case "$CARCH" in',
    ...ARCHES.map(({ arch, deb }) => `    ${arch}) deb=${deb} ;;`),
    '  esac',
    `  bsdtar -xOf "ri-desktop_\${pkgver}_\${deb}.deb" 'data.tar.*' | bsdtar -xf - -C "$pkgdir"`,
    '  # pacman owns this copy, so the app says to update it with the system (desktop/shell-update.ts).',
    `  printf 'pacman\\n' > "$pkgdir/opt/Ri/resources/package-type"`,
    "  # /usr/bin/ri is Ruby's documentation tool (ruby-rdoc). The app is ri-desktop, and",
    "  # Ri's own ri command goes in ~/.local/bin from the app's Settings, as on every Linux.",
    '  install -d "$pkgdir/usr/bin"',
    '  ln -s /opt/Ri/ri "$pkgdir/usr/bin/ri-desktop"',
    '  rm -rf "$pkgdir/usr/share/doc"',
    '  install -d "$pkgdir/usr/share/licenses/$pkgname"',
    '  ln -s /opt/Ri/LICENSE.electron.txt /opt/Ri/LICENSES.chromium.html "$pkgdir/usr/share/licenses/$pkgname/"',
    '}',
    '',
  ];
  return lines.join('\n');
}

/**
 * The pkgver and pkgrel a package's .SRCINFO declares, or null for a package not on the
 * AUR yet. Anything this script didn't write stops it: an epoch, a pkgrel like 2.1 (a fix
 * made by hand on the AUR) or another kind of version. Publishing over one could move every
 * installed copy backwards, so a person decides (docs/publishing.md, "Arch Linux").
 */
export function parseSrcinfo(text) {
  if (!text?.trim()) return null;
  const field = name => text.match(new RegExp(`^\\s*${name} = (.+)$`, 'm'))?.[1].trim();
  const [epoch, pkgver, pkgrel] = ['epoch', 'pkgver', 'pkgrel'].map(field);
  const handMade = 'which this script never writes. Publish the next version on the AUR by hand, or make .SRCINFO plain again, then run it again.';
  if (epoch) throw new Error(`The AUR package has epoch ${epoch}, ${handMade}`);
  if (!/^\d+\.\d+\.\d+$/.test(pkgver ?? '') || !/^[1-9]\d*$/.test(pkgrel ?? '')) throw new Error(`The AUR package is ${pkgver}-${pkgrel}, ${handMade}`);
  return { pkgver, pkgrel: Number(pkgrel) };
}

/**
 * What the AUR should get. A new version starts at pkgrel 1, a packaging change to the
 * version already there takes the next pkgrel, and an identical package is skipped.
 * The AUR never moves back: a withdrawn stable stays until a newer version ships.
 * `current` is the AUR clone's files ({ srcinfo, pkgbuild, install }), empty for a new package.
 */
export function plan({ version, debs, current = {} }) {
  const install = fs.readFileSync(INSTALL_SCRIPT, 'utf8');
  const published = parseSrcinfo(current.srcinfo);
  const render = pkgrel => ({ pkgver: version, pkgrel, pkgbuild: renderPkgbuild({ version, pkgrel, debs }), install });
  if (!published) return { publish: true, ...render(1) };
  const order = compareVersions(version, published.pkgver);
  if (order < 0) return { publish: false, reason: `the AUR has ${published.pkgver}, newer than stable ${version}` };
  if (order > 0) return { publish: true, ...render(1) };
  const same = render(published.pkgrel);
  if (same.pkgbuild === current.pkgbuild && same.install === current.install) return { publish: false, reason: `the AUR already has ${version}-${published.pkgrel}` };
  return { publish: true, ...render(published.pkgrel + 1) };
}

const read = file => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : undefined);

async function fetchJson(name) {
  const response = await fetch(new URL(name, FEED), { headers: { 'user-agent': 'Ri/0.0.0 (ci)' } });
  if (!response.ok) throw new Error(`The feed's ${name} answered ${response.status}`);
  return response.json();
}

/** The stable channel, checked against the release root key when one is given. */
async function readStable({ unchecked = false } = {}) {
  const root = process.env.RI_RELEASE_PUBLIC_KEY?.trim();
  if (!root && !unchecked) throw new Error('RI_RELEASE_PUBLIC_KEY is needed to check the stable feed entry (docs/publishing.md, "Signing keys")');
  if (!root) console.warn('No RI_RELEASE_PUBLIC_KEY: reading the stable feed entry unchecked, which only a check that never publishes may do.');
  const keys = root ? trustedKeys(root, await fetchJson('keys.json').catch(() => null)) : undefined;
  return stableRelease(await fetchJson('stable-linux-x64.json'), keys);
}

const invoked = (() => {
  try { return import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1] ?? '')).href; } catch { return false; }
})();
if (invoked) {
  const [command] = process.argv.slice(2);
  const { values: v } = parseArgs({ args: process.argv.slice(3), options: {
    version: { type: 'string' }, downloads: { type: 'string' }, debs: { type: 'string' }, out: { type: 'string' }, current: { type: 'string' },
    event: { type: 'string' }, published: { type: 'string' },
  } });
  if (command === 'decide') {
    if (!v.event) throw new Error('Missing --event');
    const requested = v.version?.trim() || undefined;
    const stable = requested ? undefined : await readStable({ unchecked: v.event === 'pull_request' });
    const result = decide({ event: v.event, requested, stable, published: v.published?.trim() || undefined });
    console.info(`version=${result.version}\nneeded=${result.needed}\nreason=${result.reason}`);
  } else if (command === 'stable') {
    const stable = await readStable();
    console.info(`${stable.version}${stable.withdrawn ? ' withdrawn' : ''}`);
  } else if (command === 'render') {
    for (const key of ['version', 'downloads', 'debs', 'out']) if (!v[key]) throw new Error(`Missing --${key}`);
    const debs = debsFromDownloads(JSON.parse(fs.readFileSync(v.downloads, 'utf8')), v.version);
    await checkDebs(debs, v.debs);
    const current = v.current ? { srcinfo: read(path.join(v.current, '.SRCINFO')), pkgbuild: read(path.join(v.current, 'PKGBUILD')), install: read(path.join(v.current, 'ri-bin.install')) } : {};
    const result = plan({ version: v.version, debs, current });
    fs.mkdirSync(v.out, { recursive: true });
    // Without a publish, the workflow still builds, installs and opens this version's package as a check.
    const files = result.publish ? result : plan({ version: v.version, debs });
    fs.writeFileSync(path.join(v.out, 'PKGBUILD'), files.pkgbuild);
    fs.writeFileSync(path.join(v.out, 'ri-bin.install'), files.install);
    console.info(result.publish ? `publish ${result.pkgver}-${result.pkgrel}` : `skip ${result.reason}`);
  } else throw new Error('Use decide, stable or render');
}
