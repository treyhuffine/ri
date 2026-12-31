import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const disk = vi.hoisted(() => {
  const entries = new Map<string, { kind: 'file' | 'directory'; executable: boolean }>();
  const children = new Map<string, string[]>();
  const links = new Map<string, string>();
  const key = (value: string) => process.platform === 'win32' ? value.toLowerCase() : value;
  const stat = (value: string) => {
    const entry = entries.get(key(value));
    if (!entry) throw new Error('ENOENT');
    return { isFile: () => entry.kind === 'file', isDirectory: () => entry.kind === 'directory' };
  };
  const access = (value: string, mode?: number) => {
    const entry = entries.get(key(value));
    if (!entry || (mode === 1 && !entry.executable)) throw new Error('EACCES');
  };
  return { entries, children, links, key, stat, access, run: vi.fn() };
});

vi.mock('node:fs', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:fs')>()),
  statSync: disk.stat,
  accessSync: disk.access,
}));
vi.mock('node:fs/promises', () => ({ default: {
  stat: async (value: string) => disk.stat(value),
  access: async (value: string, mode?: number) => disk.access(value, mode),
  realpath: async (value: string) => disk.links.get(disk.key(value)) ?? value,
  readdir: async (value: string) => disk.children.get(disk.key(value)) ?? [],
} }));
vi.mock('node:child_process', () => {
  const execFile = Object.assign(() => { throw new Error('Use promisified execFile'); }, {
    [Symbol.for('nodejs.util.promisify.custom')]: disk.run,
  });
  return { execFile };
});
vi.mock('node:os', () => ({ default: { homedir: () => process.platform === 'win32' ? 'C:\\Users\\me' : '/home/me' } }));

import { detectInstalledApp, detectInstalledApps, resolveOnPath } from './detect-apps';

const originalPlatform = process.platform;
function setPlatform(platform: NodeJS.Platform) {
  Object.defineProperty(process, 'platform', { value: platform, configurable: true });
}
function addEntry(value: string, kind: 'file' | 'directory' = 'file', executable = true) {
  const p = process.platform === 'win32' ? path.win32 : path.posix;
  disk.entries.set(disk.key(value), { kind, executable });
  const parent = p.dirname(value);
  if (parent !== value) {
    const children = disk.children.get(disk.key(parent)) ?? [];
    if (!children.includes(p.basename(value))) children.push(p.basename(value));
    disk.children.set(disk.key(parent), children);
    addEntry(parent, 'directory');
  }
}

beforeEach(() => {
  setPlatform('linux');
  vi.stubEnv('PATH', '/usr/bin');
  vi.stubEnv('PATHEXT', '.EXE;.CMD;.BAT');
  vi.stubEnv('LOCALAPPDATA', 'C:\\Users\\me\\AppData\\Local');
  vi.stubEnv('ProgramFiles', 'C:\\Program Files');
  vi.stubEnv('ProgramFiles(x86)', 'C:\\Program Files (x86)');
  vi.stubEnv('ProgramW6432', 'C:\\Program Files');
  vi.stubEnv('XDG_DATA_HOME', '');
  disk.entries.clear();
  disk.children.clear();
  disk.links.clear();
  disk.run.mockReset().mockRejectedValue(new Error('Not an editor'));
});
afterEach(() => {
  setPlatform(originalPlatform);
  vi.unstubAllEnvs();
});

describe('installed editor detection', () => {
  it('finds a macOS bundle launcher without requiring a PATH command', async () => {
    setPlatform('darwin');
    const bundle = '/Applications/Visual Studio Code.app';
    const command = `${bundle}/Contents/Resources/app/bin/code`;
    addEntry(command);
    expect(await detectInstalledApp('vscode')).toEqual({ target: 'vscode', label: 'Open in VS Code', source: bundle, command });
    expect(disk.run).not.toHaveBeenCalled();
  });

  it('recognizes versioned JetBrains bundles in the user Applications folder', async () => {
    setPlatform('darwin');
    const bundle = '/home/me/Applications/WebStorm 2026.3.app';
    addEntry(`${bundle}/Contents/MacOS/webstorm`);
    expect(await detectInstalledApp('webstorm')).toMatchObject({ source: bundle, command: `${bundle}/Contents/MacOS/webstorm` });
  });

  it('does not mistake Antigravity Hub or its CLI for the IDE', async () => {
    setPlatform('darwin');
    addEntry('/Applications/Antigravity.app/Contents/Resources/app/bin/antigravity');
    addEntry('/usr/bin/antigravity');
    expect(await detectInstalledApp('antigravity')).toBeNull();
    const command = '/Applications/Antigravity IDE.app/Contents/Resources/app/bin/antigravity-ide';
    addEntry(command);
    expect(await detectInstalledApp('antigravity')).toMatchObject({ command });
  });

  it('rejects the Cursor agent CLI even when it answers --version', async () => {
    vi.stubEnv('PATH', '/home/me/.local/bin');
    addEntry('/home/me/.local/bin/cursor');
    disk.run.mockResolvedValue({ stdout: '2026.12.15-abcdef\n', stderr: '' });
    expect(await detectInstalledApp('cursor')).toBeNull();
    expect(disk.run).toHaveBeenCalledTimes(1);
    expect(disk.run).toHaveBeenCalledWith('/home/me/.local/bin/cursor', ['--version'], expect.objectContaining({ timeout: 1500, killSignal: 'SIGKILL', maxBuffer: 65536 }));
  });

  it('continues after a shadowing Cursor agent CLI and uses the checked IDE launcher', async () => {
    vi.stubEnv('PATH', '/agent/bin:/ide/bin');
    addEntry('/agent/bin/cursor');
    addEntry('/ide/bin/cursor');
    disk.links.set('/ide/bin/cursor', '/opt/cursor/resources/app/bin/cursor');
    expect(await detectInstalledApp('cursor')).toMatchObject({ command: '/ide/bin/cursor' });
    expect(disk.run).toHaveBeenCalledTimes(1);
  });

  it('accepts a Cursor wrapper with an IDE build version and commit', async () => {
    addEntry('/usr/bin/cursor');
    disk.run.mockResolvedValue({ stdout: '2.1.0\n0123456789abcdef0123456789abcdef01234567\narm64\n', stderr: '' });
    expect(await detectInstalledApp('cursor')).toMatchObject({ command: '/usr/bin/cursor' });
  });

  it('finds a standard Cursor installation outside PATH without running it', async () => {
    const command = '/opt/cursor/resources/app/bin/cursor';
    addEntry(command);
    expect(await detectInstalledApp('cursor')).toMatchObject({ command });
    expect(disk.run).not.toHaveBeenCalled();
  });

  it('rejects OpenZFS zed and prefers the distinct Linux zeditor launcher', async () => {
    addEntry('/usr/bin/zed');
    disk.run.mockResolvedValue({ stdout: 'ZFS Event Daemon\n', stderr: '' });
    expect(await detectInstalledApp('zed')).toBeNull();
    disk.run.mockClear();
    addEntry('/usr/bin/zeditor');
    expect(await detectInstalledApp('zed')).toMatchObject({ command: '/usr/bin/zeditor' });
    expect(disk.run).not.toHaveBeenCalled();
  });

  it('continues after an unrelated zed and accepts an IDE later on PATH', async () => {
    vi.stubEnv('PATH', '/zfs/bin:/editor/bin');
    addEntry('/zfs/bin/zed');
    addEntry('/editor/bin/zed');
    disk.run.mockImplementation(async (command: string) => ({ stdout: command === '/editor/bin/zed' ? 'Zed 0.216.0\n' : 'ZFS Event Daemon\n' }));
    expect(await detectInstalledApp('zed')).toMatchObject({ command: '/editor/bin/zed' });
  });

  it('ignores directories and non-executable files on PATH', async () => {
    vi.stubEnv('PATH', '/first:/second:/third');
    addEntry('/first/code', 'directory');
    addEntry('/second/code', 'file', false);
    addEntry('/third/code');
    expect(resolveOnPath('code')).toBe('/third/code');
    expect(await detectInstalledApp('vscode')).toMatchObject({ command: '/third/code' });
  });

  it('finds numbered JetBrains Toolbox launch scripts outside PATH', async () => {
    const command = '/home/me/.local/share/JetBrains/Toolbox/scripts/webstorm2';
    addEntry(command);
    expect(await detectInstalledApp('webstorm')).toMatchObject({ command });
  });

  it('finds Windows GUI executables outside PATH', async () => {
    setPlatform('win32');
    vi.stubEnv('PATH', 'C:\\Windows\\System32');
    const command = 'C:\\Program Files\\Microsoft VS Code\\Code.exe';
    addEntry(command);
    expect(await detectInstalledApp('vscode')).toMatchObject({ command });
  });

  it('resolves a Windows batch launcher to the GUI executable rather than a shell command', async () => {
    setPlatform('win32');
    vi.stubEnv('PATH', 'C:\\Editors\\VS Code\\bin');
    addEntry('C:\\Editors\\VS Code\\bin\\code.cmd');
    const command = 'C:\\Editors\\VS Code\\Code.exe';
    addEntry(command);
    expect(resolveOnPath('code')).toBe('C:\\Editors\\VS Code\\bin\\code.CMD');
    expect(await detectInstalledApp('vscode')).toMatchObject({ command });
  });

  it('finds versioned JetBrains Windows installs', async () => {
    setPlatform('win32');
    vi.stubEnv('PATH', 'C:\\Windows\\System32');
    const command = 'C:\\Program Files\\JetBrains\\WebStorm 2026.3\\bin\\webstorm64.exe';
    addEntry(command);
    expect(await detectInstalledApp('webstorm')).toMatchObject({ command });
  });

  it('checks a Windows Cursor install layout without launching an ambiguous executable', async () => {
    setPlatform('win32');
    vi.stubEnv('PATH', 'C:\\agent;C:\\Editors\\Cursor\\resources\\app\\bin');
    addEntry('C:\\agent\\cursor.exe');
    addEntry('C:\\Editors\\Cursor\\resources\\app\\bin\\cursor.cmd');
    const command = 'C:\\Editors\\Cursor\\Cursor.exe';
    addEntry(command);
    expect(await detectInstalledApp('cursor')).toMatchObject({ command });
    expect(disk.run).not.toHaveBeenCalled();
  });

  it('preserves menu order and OS defaults without inventing installed editors', async () => {
    addEntry('/usr/bin/code');
    expect((await detectInstalledApps()).map((app) => app.target)).toEqual(['finder', 'terminal', 'vscode']);
    expect(await detectInstalledApp('iterm')).toBeNull();
  });
});
