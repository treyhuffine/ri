import { execFile } from 'node:child_process';
import { accessSync, constants, statSync } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { sanitizeChildEnv } from '@/lib/utils/sanitize-child-env';
import { untraced } from '@/lib/utils/untraced';
import { KNOWN_APPS, type KnownApp } from './known-apps';
import type { OpenTarget } from './open-target';

const run = promisify(execFile);

export interface DetectedApp {
  target: OpenTarget;
  label: string;
  /** App bundle on macOS, resolved executable elsewhere, null for OS defaults. */
  source: string | null;
  /** The exact launcher detection checked, so opening cannot select another PATH entry. */
  command?: string;
}

function platformPath() {
  return process.platform === 'win32' ? path.win32 : path.posix;
}

function pathCandidates(commands: readonly string[]): string[] {
  const p = platformPath();
  const dirs = (process.env.PATH ?? '').split(p.delimiter).filter(Boolean);
  const extensions = process.platform === 'win32'
    ? (process.env.PATHEXT ?? '.EXE;.CMD;.BAT;.COM').split(';').filter(Boolean)
    : [''];
  return commands.flatMap((command) => dirs.flatMap((dir) =>
    extensions.map((extension) => p.join(/* turbopackIgnore: true */ dir, `${command}${extension}`))));
}

export function resolveOnPath(cli: string): string | null {
  for (const candidate of pathCandidates([cli])) {
    try {
      if (!statSync(/* turbopackIgnore: true */ candidate).isFile()) continue;
      accessSync(/* turbopackIgnore: true */ candidate, process.platform === 'win32' ? constants.F_OK : constants.X_OK);
      return candidate;
    } catch { /* Try the next PATH entry. */ }
  }
  return null;
}

async function isFile(candidate: string): Promise<boolean> {
  try {
    if (!(await fs.stat(/* turbopackIgnore: true */ candidate)).isFile()) return false;
    await fs.access(/* turbopackIgnore: true */ candidate, process.platform === 'win32' ? constants.F_OK : constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

async function readDirectory(directory: string): Promise<string[]> {
  try { return await fs.readdir(/* turbopackIgnore: true */ directory); }
  catch { return []; }
}

async function probeEditor(command: string, target: 'cursor' | 'zed'): Promise<boolean> {
  try {
    const { stdout } = await run(untraced(command), ['--version'], {
      timeout: 1500, killSignal: 'SIGKILL', maxBuffer: 64 * 1024,
      windowsHide: true, env: sanitizeChildEnv(),
    });
    // Cursor's agent CLI also answers --version. Its IDE prints a version and a build commit.
    return target === 'zed'
      ? /^Zed\s+\d/i.test(stdout.trim())
      : /^\d+\.\d+\.\d+[^\r\n]*\r?\n[0-9a-f]{7,64}(?:\r?\n|$)/i.test(stdout.trim());
  } catch {
    return false;
  }
}

async function windowsExecutable(candidate: string, app: KnownApp): Promise<string | null> {
  if (!/\.(cmd|bat)$/i.test(candidate)) return candidate;
  const p = platformPath();
  let directory = p.dirname(candidate);
  // Standard Windows launch scripts sit in bin or resources/app/bin beside their GUI install.
  for (let depth = 0; depth < 4; depth++) {
    for (const name of app.windowsExeNames ?? []) {
      const executable = p.join(/* turbopackIgnore: true */ directory, name);
      if (await isFile(executable)) return executable;
    }
    directory = p.dirname(directory);
  }
  return null;
}

async function checkedCommand(app: KnownApp, candidate: string, knownInstall = false): Promise<string | null> {
  if (!(await isFile(candidate))) return null;
  const command = process.platform === 'win32' ? await windowsExecutable(candidate, app) : candidate;
  if (!command) return null;
  if (knownInstall) return command;
  if (app.target === 'cursor') {
    const real = await fs.realpath(/* turbopackIgnore: true */ command).catch(() => command);
    if (process.platform === 'win32') {
      const resources = platformPath().join(/* turbopackIgnore: true */ platformPath().dirname(real), 'resources/app');
      try { if (!(await fs.stat(/* turbopackIgnore: true */ resources)).isDirectory()) return null; }
      catch { return null; }
    } else if (!/[\\/]resources[\\/]app[\\/]bin[\\/]/i.test(real) && !(await probeEditor(command, 'cursor'))) return null;
  }
  // OpenZFS installs an unrelated executable named zed on Unix.
  if (app.target === 'zed' && process.platform !== 'win32' && platformPath().basename(command) === 'zed') {
    if (!(await probeEditor(command, 'zed'))) return null;
  }
  return command;
}

async function findMacApp(app: KnownApp): Promise<DetectedApp | null> {
  const p = platformPath();
  const roots = ['/Applications', p.join(/* turbopackIgnore: true */ os.homedir(), 'Applications')];
  for (const root of roots) {
    const bundles = app.macBundlePath ? [app.macBundlePath] : app.macAppName
      ? [p.join(/* turbopackIgnore: true */ root, `${app.macAppName}.app`)] : [];
    if (app.target === 'webstorm') {
      for (const entry of await readDirectory(root)) {
        if (/^WebStorm \d[\d.]*\.app$/.test(entry)) bundles.push(p.join(/* turbopackIgnore: true */ root, entry));
      }
    }
    for (const bundle of bundles) {
      if (!app.cliCommand) {
        try {
          if ((await fs.stat(/* turbopackIgnore: true */ bundle)).isDirectory()) return { target: app.target, label: app.label, source: bundle };
        } catch { /* Not installed here. */ }
      }
      for (const relative of app.macCliPaths ?? []) {
        const command = await checkedCommand(app, p.join(/* turbopackIgnore: true */ bundle, relative), true);
        if (command) return { target: app.target, label: app.label, source: bundle, command };
      }
    }
    if (app.macBundlePath) break;
  }
  return null;
}

async function installCandidates(app: KnownApp): Promise<string[]> {
  const p = platformPath();
  const home = os.homedir();
  const commands = [app.cliCommand, ...(app.cliAliases ?? [])].filter((value): value is string => !!value);
  if (process.platform === 'linux') {
    const candidates = [
      ...commands.map((command) => p.join(/* turbopackIgnore: true */ home, '.local/bin', command)),
      ...(app.linuxCliPaths ?? []),
    ];
    if (app.target === 'webstorm') {
      const dataHome = process.env.XDG_DATA_HOME || p.join(/* turbopackIgnore: true */ home, '.local/share');
      const scripts = p.join(/* turbopackIgnore: true */ dataHome, 'JetBrains/Toolbox/scripts');
      for (const entry of await readDirectory(scripts)) {
        if (/^webstorm\d*(?:\.sh)?$/.test(entry)) candidates.push(p.join(/* turbopackIgnore: true */ scripts, entry));
      }
    }
    return candidates;
  }
  if (process.platform !== 'win32') return [];
  const roots = [
    ...(process.env.LOCALAPPDATA ? [p.join(/* turbopackIgnore: true */ process.env.LOCALAPPDATA, 'Programs')] : []),
    process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.ProgramW6432,
  ].filter((value): value is string => !!value);
  const folders: string[] = [];
  for (const root of new Set(roots)) {
    for (const name of app.windowsInstallNames ?? []) folders.push(p.join(/* turbopackIgnore: true */ root, name));
    if (app.target === 'webstorm') {
      const jetbrains = p.join(/* turbopackIgnore: true */ root, 'JetBrains');
      for (const entry of await readDirectory(jetbrains)) {
        if (/^WebStorm(?: \d[\d.]*)?$/.test(entry)) folders.push(p.join(/* turbopackIgnore: true */ jetbrains, entry));
      }
    }
  }
  return folders.flatMap((folder) => (app.windowsExeNames ?? []).flatMap((name) => [
    p.join(/* turbopackIgnore: true */ folder, name), p.join(/* turbopackIgnore: true */ folder, 'bin', name),
  ]));
}

export async function detectInstalledApp(target: OpenTarget): Promise<DetectedApp | null> {
  const app = KNOWN_APPS.find((entry) => entry.target === target);
  if (!app || (app.platforms && !app.platforms.includes(process.platform as 'darwin' | 'linux' | 'win32'))) return null;
  if (process.platform === 'darwin') {
    const found = await findMacApp(app);
    if (found) return found;
  }
  if (app.cliCommand) {
    const checked = new Set<string>();
    const commands = process.platform === 'linux' && app.target === 'zed'
      ? [...(app.cliAliases ?? []), app.cliCommand] : [app.cliCommand, ...(app.cliAliases ?? [])];
    for (const candidate of pathCandidates(commands)) {
      if (checked.has(candidate)) continue;
      checked.add(candidate);
      const command = await checkedCommand(app, candidate);
      if (command) return { target: app.target, label: app.label, source: command, command };
    }
    for (const candidate of await installCandidates(app)) {
      if (checked.has(candidate)) continue;
      checked.add(candidate);
      const knownInstall = process.platform === 'win32' || (app.target !== 'cursor' && (app.target !== 'zed' || platformPath().basename(candidate) !== 'zed'));
      const command = await checkedCommand(app, candidate, knownInstall);
      if (command) return { target: app.target, label: app.label, source: command, command };
    }
  }
  return app.alwaysShow ? { target: app.target, label: app.label, source: null } : null;
}

export async function detectInstalledApps(): Promise<DetectedApp[]> {
  const results = await Promise.all(KNOWN_APPS.map((app) => detectInstalledApp(app.target)));
  return results.filter((app): app is DetectedApp => app !== null);
}
