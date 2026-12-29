/**
 * The other browsers on this computer whose sign-ins Ri can bring in, and where
 * each keeps them (docs/shared-home-browser.md, "Bringing sign-ins in").
 *
 * The Home and the desktop app both use this, each for the computer it's on,
 * so nothing here may reach the server or the database. Finding them reads no
 * sign-ins and asks for nothing.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** A computer to look on. Tests make one up. */
export interface Computer {
  platform: NodeJS.Platform;
  home: string;
  env: Record<string, string | undefined>;
}
export const thisComputer = (): Computer => ({ platform: process.platform, home: os.homedir(), env: process.env });

type Engine = 'chromium' | 'firefox' | 'safari';
export const SOURCE_KINDS = ['chrome', 'safari', 'firefox', 'edge', 'brave', 'arc', 'zen', 'vivaldi', 'opera', 'chromium'] as const;
type SourceKind = (typeof SOURCE_KINDS)[number];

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

/** Why its sign-ins can't be read as things are. */
export type ImportBlock =
  /** macOS keeps Safari's files from an app until the person says otherwise in System Settings. */
  | 'disk-access'
  /** On Windows, browsers made from Chromium lock theirs to themselves. */
  | 'locked';

/** One place to bring sign-ins in from: a browser, or one profile of it. */
export interface ImportSource {
  id: string;
  browser: string;
  /** Which profile, by the name that browser shows. Null when it only has one. */
  profile: string | null;
  blocked: ImportBlock | null;
  /** macOS asks for their password before this one's can be read. */
  asks: boolean;
}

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

const isFile = (file: string) => { try { return fs.statSync(/* turbopackIgnore: true */ file).isFile(); } catch { return false; } };
const changedAt = (file: string) => Math.max(...[file, `${file}-wal`].map(each => { try { return fs.statSync(/* turbopackIgnore: true */ each).mtimeMs; } catch { return 0; } }));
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

function chromiumProfiles(root: string): FoundProfile[] {
  let known: Record<string, { name?: string; user_name?: string }> = {};
  try { known = (JSON.parse(read(path.join(/* turbopackIgnore: true */ root, 'Local State'))) as { profile?: { info_cache?: typeof known } }).profile?.info_cache ?? {}; } catch { /* it's never been opened */ }
  const called = Object.values(known).map(({ name }) => name?.trim());
  const nameOf = (folder: string) => {
    const name = known[folder]?.name?.trim();
    // Chrome suggests the person's own name for every profile, so two can be called the same.
    const account = known[folder]?.user_name?.trim();
    return name && account && called.filter(each => each === name).length > 1 ? `${name} (${account})` : name || folder || 'Default';
  };
  // Opera keeps its only profile at the top.
  return ['', ...folders(root)].flatMap(folder => {
    // Chrome moved it into Network, and leaves the old one behind.
    const file = [path.join(/* turbopackIgnore: true */ root, folder, 'Network', 'Cookies'), path.join(/* turbopackIgnore: true */ root, folder, 'Cookies')].find(isFile);
    if (!file || folder === 'System Profile' || folder === 'Guest Profile') return [];
    return [{ file, folder: folder || 'Default', name: nameOf(folder) }];
  });
}

/** What Firefox calls each, from `profiles.ini`. */
function firefoxNames(root: string): Map<string, string> {
  const names = new Map<string, string>();
  for (const block of read(path.join(/* turbopackIgnore: true */ root, 'profiles.ini')).split(/^\s*(?=\[)/m)) {
    if (!/^\[Profile\d+\]/i.test(block)) continue;
    const field = (name: string) => new RegExp(`^\\s*${name}\\s*=\\s*(.+?)\\s*$`, 'im').exec(block)?.[1];
    const folder = field('Path');
    if (folder) names.set(field('IsRelative') === '0' ? path.resolve(/* turbopackIgnore: true */ folder) : path.resolve(/* turbopackIgnore: true */ root, folder), field('Name') ?? path.basename(folder));
  }
  return names;
}

function firefoxProfiles(root: string): FoundProfile[] {
  const names = firefoxNames(root);
  const all = new Set([...names.keys(), ...[root, path.join(/* turbopackIgnore: true */ root, 'Profiles')].flatMap(at => folders(at).map(folder => path.join(/* turbopackIgnore: true */ at, folder)))]);
  return [...all].flatMap(folder => {
    const file = path.join(/* turbopackIgnore: true */ folder, 'cookies.sqlite');
    return isFile(file) ? [{ file, folder: path.basename(folder), name: names.get(folder) ?? path.basename(folder).replace(/^[a-z0-9]{8}\./, '') }] : [];
  });
}

/** Safari's own, then each profile's. Their names are in a file only an app with access can read. */
function safariProfiles(root: string): FoundProfile[] {
  const file = path.join(/* turbopackIgnore: true */ root, 'Cookies.binarycookies');
  const stores = path.join(/* turbopackIgnore: true */ path.dirname(root), 'WebKit', 'WebsiteDataStore');
  return [
    ...(isFile(file) ? [{ file, folder: 'Default', name: 'Personal' }] : []),
    ...folders(stores).map(id => ({ folder: id, file: path.join(/* turbopackIgnore: true */ stores, id, 'Cookies', 'Cookies.binarycookies') })).filter(found => isFile(found.file))
      .map((found, index) => ({ ...found, name: `Profile ${index + 2}` })),
  ];
}

const PROFILES = { chromium: chromiumProfiles, firefox: firefoxProfiles, safari: safariProfiles };

/** macOS lets any app see that the file is there, but only one with access open it. */
function keptAway(file: string): boolean {
  try { fs.closeSync(fs.openSync(/* turbopackIgnore: true */ file, 'r')); return false; }
  catch (error) { return ['EPERM', 'EACCES'].includes((error as NodeJS.ErrnoException).code ?? ''); }
}

/** Every browser here that has sign-ins, the one they used last first. */
export function findSources(computer: Computer = thisComputer()): FoundSource[] {
  return KNOWN.flatMap(known => {
    const profiles = placesOf(known, computer).flatMap(PROFILES[known.engine]);
    return profiles.map(({ file, folder, name }): FoundSource => ({
      id: `${known.id}:${file}`, kind: known.id, browser: known.name, profile: profiles.length > 1 ? name : null, engine: known.engine, file, folder,
      asks: known.engine === 'chromium' && computer.platform === 'darwin', keychain: known.keychain, keyring: known.keyring,
      blocked: known.engine === 'chromium' && computer.platform === 'win32' ? 'locked' : known.engine === 'safari' && keptAway(file) ? 'disk-access' : null,
    }));
  }).map(found => ({ found, at: changedAt(found.file) }))
    .sort((a, b) => Number(!!a.found.blocked) - Number(!!b.found.blocked) || b.at - a.at)
    .map(({ found }) => found);
}

/** The same, with only what's shown. */
export const listImportSources = (computer?: Computer): ImportSource[] => findSources(computer).map(({ id, browser, profile, blocked, asks }) => ({ id, browser, profile, blocked, asks }));
