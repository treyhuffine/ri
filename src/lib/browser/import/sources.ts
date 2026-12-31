/**
 * The other browsers on this computer whose sign-ins Ri can bring in, and where
 * each keeps them (docs/shared-home-browser.md, "Bringing sign-ins in").
 *
 * The Home and the desktop app both use this, each for the computer it's on,
 * so nothing here may reach the server or the database. Finding them reads no
 * sign-ins and asks for nothing.
 *
 * On a Mac that means never opening their files or listing their folders.
 * Since macOS 27, whoever does is held up until the person has answered
 * whether they may, and all of Ri would stand still with it. Seeing that a file
 * is there is always allowed, so that's all listing does. The rest waits until
 * they've picked a browser (`pickSource`), and then another program is held up
 * instead (`reach.ts`).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Reach } from './reach';

/** A computer to look on. Tests make one up. */
export interface Computer {
  platform: NodeJS.Platform;
  home: string;
  env: Record<string, string | undefined>;
}
export const thisComputer = (): Computer => ({ platform: process.platform, home: os.homedir(), env: process.env });

type Engine = 'chromium' | 'firefox' | 'safari';
export const SOURCE_KINDS = ['chrome', 'safari', 'firefox', 'edge', 'brave', 'arc', 'zen', 'vivaldi', 'opera', 'chromium'] as const;
export type SourceKind = (typeof SOURCE_KINDS)[number];

interface Known {
  id: SourceKind;
  name: string;
  engine: Engine;
  /** Where it keeps its profiles, on each kind of computer. */
  folders: { mac?: string[]; linux?: string[]; windows?: string[] };
  /** What a Mac's keychain has its key under. */
  keychain?: { service: string; account: string };
  /** What a Linux keyring has its key under. Some keep Chromium's name for it. */
  keyring?: string[];
}

const support = (...at: string[]) => path.join('Library', 'Application Support', ...at);
const config = (...at: string[]) => path.join('.config', ...at);
const local = (...at: string[]) => path.join('%LOCALAPPDATA%', ...at);
const roaming = (...at: string[]) => path.join('%APPDATA%', ...at);
const flatpak = (app: string, ...at: string[]) => path.join('.var', 'app', app, ...at);

const chromium = (id: SourceKind, name: string, folders: Known['folders'], keyring: string[] = [id], keychain = name): Known => ({
  id, name, engine: 'chromium', folders, keyring, keychain: { service: `${keychain} Safe Storage`, account: keychain },
});

const KNOWN: Known[] = [
  chromium('chrome', 'Chrome', {
    mac: [support('Google', 'Chrome')], windows: [local('Google', 'Chrome', 'User Data')],
    linux: [config('google-chrome'), flatpak('com.google.Chrome', 'config', 'google-chrome')],
  }),
  {
    id: 'safari', name: 'Safari', engine: 'safari',
    folders: { mac: [path.join('Library', 'Containers', 'com.apple.Safari', 'Data', 'Library', 'Cookies'), path.join('Library', 'Cookies')] },
  },
  {
    id: 'firefox', name: 'Firefox', engine: 'firefox',
    folders: {
      mac: [support('Firefox')], windows: [roaming('Mozilla', 'Firefox')],
      linux: [path.join('.mozilla', 'firefox'), config('mozilla', 'firefox'), path.join('snap', 'firefox', 'common', '.mozilla', 'firefox'), flatpak('org.mozilla.firefox', '.mozilla', 'firefox')],
    },
  },
  chromium('edge', 'Edge', {
    mac: [support('Microsoft Edge')], windows: [local('Microsoft', 'Edge', 'User Data')],
    linux: [config('microsoft-edge'), flatpak('com.microsoft.Edge', 'config', 'microsoft-edge')],
  }, ['msedge', 'chromium'], 'Microsoft Edge'),
  chromium('brave', 'Brave', {
    mac: [support('BraveSoftware', 'Brave-Browser')], windows: [local('BraveSoftware', 'Brave-Browser', 'User Data')],
    linux: [config('BraveSoftware', 'Brave-Browser'), flatpak('com.brave.Browser', 'config', 'BraveSoftware', 'Brave-Browser')],
  }),
  chromium('arc', 'Arc', { mac: [support('Arc', 'User Data')] }),
  {
    id: 'zen', name: 'Zen', engine: 'firefox',
    folders: { mac: [support('zen')], windows: [roaming('zen')], linux: [config('zen'), '.zen', flatpak('app.zen_browser.zen', '.zen'), flatpak('app.zen_browser.zen', 'zen')] },
  },
  // Vivaldi's key on Linux is kept under Chrome's name.
  chromium('vivaldi', 'Vivaldi', { mac: [support('Vivaldi')], windows: [local('Vivaldi', 'User Data')], linux: [config('vivaldi')] }, ['chrome']),
  chromium('opera', 'Opera', { mac: [support('com.operasoftware.Opera')], windows: [roaming('Opera Software', 'Opera Stable')], linux: [config('opera')] }, ['opera', 'chromium']),
  chromium('chromium', 'Chromium', { mac: [support('Chromium')], windows: [local('Chromium', 'User Data')], linux: [config('chromium'), path.join('snap', 'chromium', 'common', 'chromium')] }),
];

/** One place to bring sign-ins in from: a browser, or one profile of it. */
export interface ImportSource {
  id: string;
  browser: string;
  /** Which profile, by the name that browser shows. Null when it only has one, or when that's only known once it's picked. */
  profile: string | null;
  /** On Windows, browsers made from Chromium keep theirs from every other app. */
  locked: boolean;
  /**
   * What macOS asks before they can be read: whether Ri may use the browser's
   * files, and for most of them also for the key they're locked with. Safari's
   * need more than an answer. They have to give Ri access in System Settings.
   */
  asks: 'files' | 'files-and-key' | 'settings' | null;
}

/** What came of importing: how many, the profiles to pick from, or that macOS keeps them from Ri. */
export type ImportAnswer = { imported: number } | { choose: ImportSource[] } | { needsAccess: true };

/** The same place, with what reading it takes. */
export interface FoundSource extends ImportSource {
  kind: SourceKind;
  engine: Engine;
  file: string;
  /** What the profile's folder is called, such as `Profile 1`. */
  folder: string;
  keychain?: Known['keychain'];
  keyring?: Known['keyring'];
}

// ── Looking from outside ────────────────────────────────────────────────────

const isFile = (file: string) => { try { return fs.statSync(/* turbopackIgnore: true */ file).isFile(); } catch { return false; } };
const isFolder = (at: string) => { try { return fs.statSync(/* turbopackIgnore: true */ at).isDirectory(); } catch { return false; } };
const changedAt = (file: string) => Math.max(...[file, `${file}-wal`].map(each => { try { return fs.statSync(/* turbopackIgnore: true */ each).mtimeMs; } catch { return 0; } }));
// These two open something, so not on a Mac.
const read = (file: string) => { try { return fs.readFileSync(/* turbopackIgnore: true */ file, 'utf8'); } catch { return ''; } };
const folders = (at: string) => { try { return fs.readdirSync(/* turbopackIgnore: true */ at, { withFileTypes: true }).filter(entry => entry.isDirectory()).map(entry => entry.name).sort(); } catch { return []; } };

function placesOf(known: Known, { platform, home, env }: Computer): string[] {
  const at = platform === 'darwin' ? known.folders.mac : platform === 'win32' ? known.folders.windows : known.folders.linux;
  return (at ?? []).map(folder => {
    const [first, ...rest] = folder.split(path.sep);
    if (first === '%LOCALAPPDATA%') return path.join(/* turbopackIgnore: true */ env.LOCALAPPDATA ?? path.join(/* turbopackIgnore: true */ home, 'AppData', 'Local'), ...rest);
    if (first === '%APPDATA%') return path.join(/* turbopackIgnore: true */ env.APPDATA ?? path.join(/* turbopackIgnore: true */ home, 'AppData', 'Roaming'), ...rest);
    if (first === '.config' && env.XDG_CONFIG_HOME && path.isAbsolute(env.XDG_CONFIG_HOME)) return path.join(/* turbopackIgnore: true */ env.XDG_CONFIG_HOME, ...rest);
    return path.join(/* turbopackIgnore: true */ home, folder);
  });
}

interface FoundProfile { file: string; folder: string; name: string }

const stateOf = (root: string) => path.join(/* turbopackIgnore: true */ root, 'Local State');
const iniOf = (root: string) => path.join(/* turbopackIgnore: true */ root, 'profiles.ini');
const profilesOf = (root: string) => path.join(/* turbopackIgnore: true */ root, 'Profiles');
const storesOf = (root: string) => path.join(/* turbopackIgnore: true */ path.dirname(root), 'WebKit', 'WebsiteDataStore');

/** What Chromium calls its profiles' folders, one after another. Opera keeps its only one at the top. */
const CHROMIUM_FOLDERS = ['', 'Default', ...Array.from({ length: 200 }, (_, index) => `Profile ${index + 1}`)];

/** `state`: what's in its `Local State`, which has their names. */
function chromiumProfiles(root: string, within: string[], state: string): FoundProfile[] {
  let known: Record<string, { name?: string; user_name?: string }> = {};
  try { known = (JSON.parse(state) as { profile?: { info_cache?: typeof known } }).profile?.info_cache ?? {}; } catch { /* it's never been opened, or that isn't known yet */ }
  const called = Object.values(known).map(({ name }) => name?.trim());
  const nameOf = (folder: string) => {
    const name = known[folder]?.name?.trim();
    // Chrome suggests the person's own name for every profile, so two can be called the same.
    const account = known[folder]?.user_name?.trim();
    return name && account && called.filter(each => each === name).length > 1 ? `${name} (${account})` : name || folder || 'Default';
  };
  return within.flatMap(folder => {
    // Chrome moved it into Network, and leaves the old one behind.
    const file = [path.join(/* turbopackIgnore: true */ root, folder, 'Network', 'Cookies'), path.join(/* turbopackIgnore: true */ root, folder, 'Cookies')].find(isFile);
    if (!file || folder === 'System Profile' || folder === 'Guest Profile') return [];
    return [{ file, folder: folder || 'Default', name: nameOf(folder) }];
  });
}

/** `ini`: what's in its `profiles.ini`, which has their names and where they are. */
function firefoxProfiles(root: string, within: string[], ini: string): FoundProfile[] {
  const names = new Map<string, string>();
  for (const block of ini.split(/^\s*(?=\[)/m)) {
    if (!/^\[Profile\d+\]/i.test(block)) continue;
    const field = (name: string) => new RegExp(`^\\s*${name}\\s*=\\s*(.+?)\\s*$`, 'im').exec(block)?.[1];
    const folder = field('Path');
    if (folder) names.set(field('IsRelative') === '0' ? path.resolve(/* turbopackIgnore: true */ folder) : path.resolve(/* turbopackIgnore: true */ root, folder), field('Name') ?? path.basename(folder));
  }
  return [...new Set([...names.keys(), ...within])].flatMap(folder => {
    const file = path.join(/* turbopackIgnore: true */ folder, 'cookies.sqlite');
    return isFile(file) ? [{ file, folder: path.basename(folder), name: names.get(folder) ?? path.basename(folder).replace(/^[a-z0-9]{8}\./, '') }] : [];
  });
}

/** Safari's own, then each profile's. `stores` is what they're filed under. */
function safariProfiles(root: string, stores: string[]): FoundProfile[] {
  const file = path.join(/* turbopackIgnore: true */ root, 'Cookies.binarycookies');
  return [
    ...(isFile(file) ? [{ file, folder: 'Default', name: 'Personal' }] : []),
    ...stores.map(id => ({ folder: id, file: path.join(/* turbopackIgnore: true */ storesOf(root), id, 'Cookies', 'Cookies.binarycookies') })).filter(found => isFile(found.file))
      .map((found, index) => ({ ...found, name: `Profile ${index + 2}` })),
  ];
}

/** The profiles in one of a browser's places. Null on a Mac when seeing which there are takes opening something. */
function profilesAt(known: Known, root: string, mac: boolean): FoundProfile[] | null {
  if (known.engine === 'chromium') return mac ? chromiumProfiles(root, isFolder(root) ? CHROMIUM_FOLDERS : [], '') : chromiumProfiles(root, ['', ...folders(root)], read(stateOf(root)));
  if (known.engine === 'safari') return isFolder(storesOf(root)) ? null : safariProfiles(root, []);
  if (mac) return isFile(iniOf(root)) || isFolder(profilesOf(root)) ? null : [];
  return firefoxProfiles(root, [root, profilesOf(root)].flatMap(at => folders(at).map(folder => path.join(/* turbopackIgnore: true */ at, folder))), read(iniOf(root)));
}

const aboutOf = (known: Known, { platform }: Computer): Omit<FoundSource, 'id' | 'profile' | 'file' | 'folder'> => ({
  kind: known.id, browser: known.name, engine: known.engine, keychain: known.keychain, keyring: known.keyring,
  locked: known.engine === 'chromium' && platform === 'win32',
  asks: platform !== 'darwin' ? null : known.engine === 'chromium' ? 'files-and-key' : known.engine === 'safari' ? 'settings' : 'files',
});

const sourcesOf = (known: Known, profiles: FoundProfile[], computer: Computer): FoundSource[] =>
  profiles.map(({ file, folder, name }) => ({ ...aboutOf(known, computer), id: `${known.id}:${file}`, profile: profiles.length > 1 ? name : null, file, folder }));

/** The one they used last first, and those nobody can read last. */
const inOrder = <T extends ImportSource>(found: Array<{ source: T; at: number }>): T[] =>
  found.sort((a, b) => Number(a.source.locked) - Number(b.source.locked) || b.at - a.at).map(({ source }) => source);

/** Every browser here that has sign-ins, for the person to pick from. On a Mac one with several profiles is there once. */
export function listImportSources(computer: Computer = thisComputer()): ImportSource[] {
  const mac = computer.platform === 'darwin';
  return inOrder(KNOWN.flatMap((known): Array<{ source: ImportSource; at: number }> => {
    const roots = placesOf(known, computer);
    const seen = roots.map(root => profilesAt(known, root, mac));
    const sources = sourcesOf(known, seen.flatMap(profiles => profiles ?? []), computer);
    const listed = sources.map(source => ({ source: shown(source), at: changedAt(source.file) }));
    if (!mac || (sources.length < 2 && !seen.includes(null))) return listed;
    const { browser, locked, asks } = aboutOf(known, computer);
    const at = Math.max(...listed.map(each => each.at), ...roots.flatMap(root => [iniOf(root), profilesOf(root), storesOf(root)].map(changedAt)));
    return [{ source: { id: known.id, browser, profile: null, locked, asks }, at }];
  }));
}

/** What people call it. */
export const browserCalled = (id: string): string => KNOWN.find(each => id === each.id || id.startsWith(`${each.id}:`))?.name ?? 'That browser';

/** Only what's shown. */
export const shown = ({ id, browser, profile, locked, asks }: ImportSource): ImportSource => ({ id, browser, profile, locked, asks });

// ── Looking inside ──────────────────────────────────────────────────────────

/** Every profile of one browser, by the names it shows. On a Mac this can wait for the person. */
export async function profilesIn(kind: SourceKind, computer: Computer, reach: Reach): Promise<FoundSource[]> {
  const known = KNOWN.find(({ id }) => id === kind)!;
  const roots = placesOf(known, computer);
  const foldersIn = async (at: string) => (isFolder(at) ? reach.folders(at) : []);
  const text = async (file: string) => (isFile(file) ? (await reach.open(file)).toString('utf8') : '');
  const found = computer.platform !== 'darwin' ? roots.map(root => profilesAt(known, root, false) ?? [])
    : await Promise.all(roots.map(async (root): Promise<FoundProfile[]> => {
      if (known.engine === 'chromium') return isFolder(root) ? chromiumProfiles(root, CHROMIUM_FOLDERS, await text(stateOf(root))) : [];
      if (known.engine === 'firefox') return firefoxProfiles(root, (await foldersIn(profilesOf(root))).map(folder => path.join(/* turbopackIgnore: true */ profilesOf(root), folder)), await text(iniOf(root)));
      return safariProfiles(root, await foldersIn(storesOf(root)));
    }));
  return inOrder(sourcesOf(known, found.flat(), computer).map(source => ({ source, at: changedAt(source.file) })));
}

/** What the person picked. Several when that browser has more than one profile, which on a Mac is only known now. */
export async function pickSource(id: string, computer: Computer, reach: Reach): Promise<FoundSource[]> {
  const known = KNOWN.find(each => id === each.id || id.startsWith(`${each.id}:`));
  if (!known) return [];
  if (id === known.id) return profilesIn(known.id, computer, reach);
  // Its name isn't needed any more, so there's nothing to ask for one that can be seen.
  const seen = sourcesOf(known, placesOf(known, computer).flatMap(root => profilesAt(known, root, computer.platform === 'darwin') ?? []), computer).filter(source => source.id === id);
  return seen.length ? seen : (await profilesIn(known.id, computer, reach)).filter(source => source.id === id);
}
