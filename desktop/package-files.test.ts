import { afterEach, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { build } from 'tsup';
import { copyNextVectorExtension, copySpeechCppRuntime, appPartId, assertCompanionPackage, assertShellDependencies, keepCurrentInterface, pruneDependencySourceMaps, pruneForeignSearchEngines, pruneSpeechGraphicsBuild, removeUnusedPackageCopy, removeWhatInstallersDrop, assertWindowPreloadsShipped, SERVER_FOLDERS, SHELL_ENTRYPOINTS, rebaseResourceLinks } from './package-files.mjs';
import { guideRoot, loadGuide } from '@/lib/guide/guide';

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => fs.rmSync(d, { recursive: true, force: true })));
it('removes optional dependency source maps while preserving executable code, types and assets', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ri-dependency-maps-')); dirs.push(root);
  const modules = path.join(root, 'node_modules');
  fs.mkdirSync(path.join(modules, 'example/nested'), { recursive: true });
  const remove = ['example/index.js.map', 'example/nested/index.d.ts.map', 'example/style.css.map'];
  const keep = ['example/index.js', 'example/index.d.ts', 'example/location.map', 'example/LICENSE'];
  for (const name of [...remove, ...keep]) fs.writeFileSync(path.join(modules, name), 'fixture');
  fs.mkdirSync(path.join(root, 'dist'));
  fs.writeFileSync(path.join(root, 'dist/main.cjs.map'), 'Ri debug map');
  expect(pruneDependencySourceMaps(modules)).toBe(3);
  for (const name of remove) expect(fs.existsSync(path.join(modules, name))).toBe(false);
  for (const name of keep) expect(fs.readFileSync(path.join(modules, name), 'utf8')).toBe('fixture');
  expect(fs.readFileSync(path.join(root, 'dist/main.cjs.map'), 'utf8')).toBe('Ri debug map');
});
it('removes the .gitkeep, .DS_Store and empty folders the AppImage would drop, and nothing else', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ri-installer-drops-')); dirs.push(root);
  const server = path.join(root, 'server');
  // The fixture that stopped v0.1.0: resolve ships an empty .gitkeep beside an empty foo.js.
  const fixture = path.join(server, 'node_modules/.pnpm/resolve@1.22.12/node_modules/resolve/test/resolver/symlinked');
  fs.mkdirSync(path.join(fixture, '_/symlink_target'), { recursive: true });
  fs.mkdirSync(path.join(fixture, '_/node_modules'), { recursive: true });
  fs.writeFileSync(path.join(fixture, '_/symlink_target/.gitkeep'), '');
  fs.writeFileSync(path.join(fixture, '_/node_modules/foo.js'), '');
  fs.mkdirSync(path.join(server, 'empty/nested/deeper'), { recursive: true });
  fs.mkdirSync(path.join(server, 'links'));
  fs.symlinkSync('../public', path.join(server, 'links/public'));
  fs.mkdirSync(path.join(server, 'public'));
  fs.writeFileSync(path.join(server, 'public/.DS_Store'), 'x');
  fs.writeFileSync(path.join(server, 'public/icon.svg'), '<svg/>');
  fs.writeFileSync(path.join(server, '.gitkeep-not'), 'kept');

  // .gitkeep, symlink_target, .DS_Store, deeper, nested, empty
  expect(removeWhatInstallersDrop(server)).toBe(6);
  expect(fs.existsSync(path.join(fixture, '_/symlink_target'))).toBe(false);
  expect(fs.readFileSync(path.join(fixture, '_/node_modules/foo.js'), 'utf8')).toBe('');
  expect(fs.existsSync(path.join(server, 'empty'))).toBe(false);
  expect(fs.readlinkSync(path.join(server, 'links/public'))).toBe('../public');
  expect(fs.existsSync(path.join(server, 'public/.DS_Store'))).toBe(false);
  expect(fs.readFileSync(path.join(server, 'public/icon.svg'), 'utf8')).toBe('<svg/>');
  expect(fs.readFileSync(path.join(server, '.gitkeep-not'), 'utf8')).toBe('kept');
  expect(fs.existsSync(server)).toBe(true);
  expect(removeWhatInstallersDrop(server)).toBe(0);
});
it('checks static constant, shorthand, nested and registered preloads against the shipped inventory', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ri-preload-inventory-')); dirs.push(root);
  fs.mkdirSync(path.join(root, 'windows'));
  const file = path.join(root, 'windows/example.ts');
  for (const source of [
    'const preload = "missing.cjs"; new BrowserWindow({ webPreferences: { preload } });',
    'const name = "missing"; const preload = `${name}.cjs`; new BrowserWindow({ webPreferences: { preload } });',
    'session.registerPreloadScript({ filePath: path.join(__dirname, "nested", "preload.cjs") });',
  ]) {
    fs.writeFileSync(file, source);
    expect(() => assertWindowPreloadsShipped(root)).toThrow(/Unshipped/);
  }
  fs.writeFileSync(file, 'const preload = path.join(__dirname, "team-navigation.cjs"); new BrowserWindow({ webPreferences: { preload } });');
  expect(() => assertWindowPreloadsShipped(root)).not.toThrow();
});
it('preserves pnpm links after the staging folder is removed and refuses external dependencies', () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'ri-package-links-')); dirs.push(temp);
  const source = path.join(temp, 'stage'); const output = path.join(temp, 'Resources');
  fs.mkdirSync(path.join(source, 'server/node_modules/.pnpm/dep'), { recursive: true });
  fs.writeFileSync(path.join(source, 'server/node_modules/.pnpm/dep/index.js'), 'portable');
  fs.symlinkSync('.pnpm/dep', path.join(source, 'server/node_modules/dep'));
  fs.cpSync(source, output, { recursive: true });
  expect(rebaseResourceLinks(output, source)).toBe(1);
  fs.rmSync(source, { recursive: true });
  expect(fs.readFileSync(path.join(output, 'server/node_modules/dep/index.js'), 'utf8')).toBe('portable');
  fs.mkdirSync(source);
  fs.symlinkSync(temp, path.join(output, 'outside'));
  expect(() => rebaseResourceLinks(output, source)).toThrow('escapes resources');
});

it.each([true, false])('materializes Windows Next externals only from a matching deployed package (%s)', (matching) => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'ri-next-junction-')); dirs.push(temp);
  const stage = path.join(temp, 'stage'); const server = path.join(stage, 'server');
  const original = path.join(temp, 'checkout/node_modules/@ri/example');
  const deployed = path.join(server, 'node_modules/@ri/example');
  for (const directory of [original, deployed]) fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(path.join(original, 'package.json'), JSON.stringify({ name: '@ri/example', version: '1.0.0' }));
  fs.writeFileSync(path.join(deployed, 'package.json'), JSON.stringify({ name: '@ri/example', version: matching ? '1.0.0' : '2.0.0' }));
  fs.writeFileSync(path.join(deployed, 'index.js'), 'deployed bytes');
  const link = path.join(server, '.next-desktop/node_modules/@ri/example-hash');
  fs.mkdirSync(path.dirname(link), { recursive: true });
  fs.symlinkSync(original, link, process.platform === 'win32' ? 'junction' : 'dir');
  const platform = process.platform;
  Object.defineProperty(process, 'platform', { value: 'win32' });
  try {
    if (!matching) expect(() => rebaseResourceLinks(stage, stage, server)).toThrow('does not match');
    else {
      expect(rebaseResourceLinks(stage, stage, server)).toBe(1);
      fs.rmSync(path.join(temp, 'checkout'), { recursive: true });
      expect(fs.lstatSync(link).isSymbolicLink()).toBe(false);
      expect(fs.readFileSync(path.join(link, 'index.js'), 'utf8')).toBe('deployed bytes');
    }
  } finally { Object.defineProperty(process, 'platform', { value: platform }); }
});

it('keeps the native sibling beside a materialized Windows Next sqlite-vec external', () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'ri-next-vector-')); dirs.push(temp);
  const server = path.join(temp, 'server');
  const external = path.join(server, '.next-desktop/node_modules/sqlite-vec-123abc');
  const native = path.join(server, 'node_modules/sqlite-vec-windows-x64');
  fs.mkdirSync(external, { recursive: true }); fs.mkdirSync(native, { recursive: true });
  fs.copyFileSync(require.resolve('sqlite-vec'), path.join(external, 'index.cjs'));
  fs.writeFileSync(path.join(native, 'vec0.dll'), 'native extension');
  const platform = process.platform; const arch = process.arch;
  Object.defineProperty(process, 'platform', { value: 'win32' });
  Object.defineProperty(process, 'arch', { value: 'x64' });
  try {
    const adapter = createRequire(path.join(temp, 'package.json'))(path.join(external, 'index.cjs'));
    expect(() => adapter.getLoadablePath()).toThrow('extension for sqlite-vec not found');
    copyNextVectorExtension(server);
    expect(fs.readFileSync(adapter.getLoadablePath(), 'utf8')).toBe('native extension');
  } finally {
    Object.defineProperty(process, 'platform', { value: platform });
    Object.defineProperty(process, 'arch', { value: arch });
  }
});

it('refuses a new companion package missing setup, worker, privileged preload or offline appearance assets', () => {
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'ri-package-companion-')); dirs.push(temporary);
  const server = path.join(temporary, 'server'); const shell = path.join(temporary, 'shell');
  const assets = ['src/styles/theme.css', 'public/fonts/inter-latin.woff2', 'public/fonts/OFL.txt', 'public/brand/ri-mark-white.svg'].map(file => path.join(server, file));
  const files = [path.join(server, 'dist/desktop/connection-setup-entry.cjs'), path.join(server, 'dist/service/worker.cjs'), ...SHELL_ENTRYPOINTS.map(name => path.join(shell, name)), ...assets];
  for (const file of files) {
    expect(() => assertCompanionPackage(server, shell)).toThrow(/missing or unsafe/);
    fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, 'built');
  }
  expect(() => assertCompanionPackage(server, shell)).not.toThrow();
  for (const file of [files[2], ...assets]) {
    fs.unlinkSync(file);
    expect(() => assertCompanionPackage(server, shell)).toThrow(file);
    fs.symlinkSync(files[0], file);
    expect(() => assertCompanionPackage(server, shell)).toThrow(file);
    fs.unlinkSync(file); fs.mkdirSync(file);
    expect(() => assertCompanionPackage(server, shell)).toThrow(file);
    fs.rmdirSync(file); fs.writeFileSync(file, 'built');
  }
  expect(() => assertCompanionPackage(server, shell)).not.toThrow();
});

function shellFixture(files: Record<string, string>) {
  const shell = fs.mkdtempSync(path.join(os.tmpdir(), 'ri-shell-boundary-')); dirs.push(shell);
  for (const [name, source] of Object.entries(files)) {
    const file = path.join(shell, name);
    fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, source);
  }
  return shell;
}

it('checks every shell bundle and permits only Electron and actual Node builtins', () => {
  const shell = shellFixture({
    'main.cjs': `const electron = require('electron'); require('node:fs'); require('path');
      // require('better-sqlite3') is only an explanatory comment.
      const message = "require('missing-package')";`,
    'preload.cjs': `require /* multiline */ (
 'electron'
);`,
    'nested/helper.mjs': `import fs from 'node:fs'; export { join } from 'path';`,
    'companion-preload.js': `import('electron'); module.require('node:os'); require.resolve('node:crypto');`,
  });
  expect(assertShellDependencies(shell)).toBe(4);
});

it('builds a window that loads nothing but Electron and Node builtins', async () => {
  const shell = fs.mkdtempSync(path.join(os.tmpdir(), 'ri-shell-build-')); dirs.push(shell);
  // The window's real code. `ri update` and every installer stop on this check.
  await build({ config: path.resolve(__dirname, 'tsup.config.ts'), outDir: shell, silent: true });
  for (const name of fs.readdirSync(shell)) if (!SHELL_ENTRYPOINTS.includes(name)) fs.rmSync(path.join(shell, name), { recursive: true });
  expect(assertShellDependencies(shell)).toBe(SHELL_ENTRYPOINTS.length);
}, 60_000);

it.each([
  `require('better-sqlite3')`,
  `require /* native binding */ (
 'better-sqlite3'
)`,
  String.raw`require('better-\x73qlite3')`,
  `__require('sqlite-vec')`,
  `module['require']('node-pty')`,
  `require.resolve('better-sqlite3')`,
  `import('../server/database.js')`,
  `import sqlite from 'better-sqlite3'`,
  `export { default } from 'better-sqlite3'`,
  `require('node:not-a-builtin')`,
])('rejects application dependencies even inside a deferred preload: %s', (dependency) => {
  const shell = shellFixture({ 'main.cjs': `require('electron')`, 'companion-preload.cjs': `function deferred() { ${dependency.startsWith('import sqlite') || dependency.startsWith('export ') ? '' : dependency} }
${dependency.startsWith('import sqlite') || dependency.startsWith('export ') ? dependency : ''}` });
  expect(() => assertShellDependencies(shell)).toThrow(/companion-preload.cjs:.*loads external module/);
});

it.each([
  `require(process.env.MODULE)`,
  `import('./' + name)`,
  `require('better-' + 'sqlite3')`,
  `const loader = createRequire(__filename); loader('better-sqlite3')`,
  `require('node:module').createRequire(__filename)('better-sqlite3')`,
])('fails closed on a loader whose target cannot be checked: %s', (source) => {
  expect(() => assertShellDependencies(shellFixture({ 'main.cjs': source }))).toThrow(/module loader/);
});

it('refuses malformed, empty or symlinked shell bundles', () => {
  expect(() => assertShellDependencies(shellFixture({ 'main.cjs': 'require(' }))).toThrow(/invalid JavaScript/);
  expect(() => assertShellDependencies(shellFixture({}))).toThrow(/no shell bundles/);
  const shell = shellFixture({ 'main.cjs': `require('electron')` });
  fs.symlinkSync(path.join(shell, 'main.cjs'), path.join(shell, 'preload.cjs'));
  expect(() => assertShellDependencies(shell)).toThrow(/unsafe symlink/);
});

it('ships every real BrowserWindow preload, including Team navigation', () => {
  expect(() => assertWindowPreloadsShipped(path.resolve('desktop'))).not.toThrow();
  expect(() => assertWindowPreloadsShipped(path.resolve('desktop'), SHELL_ENTRYPOINTS.filter(name => name !== 'team-navigation.cjs'))).toThrow('team-window.ts: team-navigation.cjs');
});

it('names the app part by its bundles and Electron, whatever the version says', () => {
  const bundles = fs.mkdtempSync(path.join(os.tmpdir(), 'ri-app-part-'));
  try {
    const entries = ['main.cjs', 'preload.cjs'];
    for (const name of entries) fs.writeFileSync(path.join(bundles, name), `// ${name}`);
    fs.writeFileSync(path.join(bundles, 'package.json'), '{"version":"0.1.0"}');
    const first = appPartId(bundles, '44.4.5', entries);
    fs.writeFileSync(path.join(bundles, 'package.json'), '{"version":"0.2.0"}');
    fs.writeFileSync(path.join(bundles, 'backend.cjs'), 'not part of the app');
    expect(appPartId(bundles, '44.4.5', entries)).toBe(first);
    expect(appPartId(bundles, '44.4.6', entries)).not.toBe(first);
    fs.writeFileSync(path.join(bundles, 'main.cjs'), 'changed');
    expect(appPartId(bundles, '44.4.5', entries)).not.toBe(first);
  } finally { fs.rmSync(bundles, { recursive: true, force: true }); }
});

it('leaves out what no release uses, and refuses if something turns out to use it', () => {
  const server = fs.mkdtempSync(path.join(os.tmpdir(), 'ri-prune-'));
  try {
    const copy = path.join(server, 'node_modules/.pnpm/@/next/1.0.0/node_modules/next');
    const real = path.join(server, 'node_modules/.pnpm/next@1.0.0/node_modules/next');
    for (const folder of [copy, real]) { fs.mkdirSync(folder, { recursive: true }); fs.writeFileSync(path.join(folder, 'index.js'), ''); }
    fs.writeFileSync(path.join(real, 'index.js.map'), '{}');
    fs.writeFileSync(path.join(real, 'types.d.ts.map'), '{}');
    fs.writeFileSync(path.join(real, 'world.map'), 'a data file, not a source map');
    fs.symlinkSync('.pnpm/next@1.0.0/node_modules/next', path.join(server, 'node_modules/next'));

    const link = path.join(server, 'node_modules/next-copy');
    fs.symlinkSync('.pnpm/@/next/1.0.0/node_modules/next', link);
    expect(() => removeUnusedPackageCopy(server)).toThrow('links into node_modules/.pnpm/@');
    expect(fs.existsSync(copy)).toBe(true);
    fs.unlinkSync(link);

    expect(removeUnusedPackageCopy(server)).toBe(true);
    expect(fs.existsSync(path.join(server, 'node_modules/.pnpm/@'))).toBe(false);
    expect(fs.existsSync(path.join(server, 'node_modules/next/index.js'))).toBe(true);
    expect(removeUnusedPackageCopy(server)).toBe(false);

    expect(pruneDependencySourceMaps(path.join(server, 'node_modules'))).toBe(2);
    expect(fs.readdirSync(real).sort()).toEqual(['index.js', 'world.map']);
  } finally { fs.rmSync(server, { recursive: true, force: true }); }
});

it('ships the user guide beside the server, where read_docs finds it in a release', () => {
  const repo = path.resolve(__dirname, '..');
  // Packaging copies exactly this list (desktop/package.mjs), and every entry but the build output is in the checkout.
  expect(SERVER_FOLDERS).toContain('guide');
  expect(fs.readFileSync(path.join(repo, 'desktop/package.mjs'), 'utf8')).toContain('for (const name of SERVER_FOLDERS) fs.cpSync(path.join(repo, name), path.join(server, name)');
  for (const folder of SERVER_FOLDERS.filter((name) => name !== 'dist')) expect(fs.existsSync(path.join(repo, folder)), folder).toBe(true);

  const server = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ri-package-guide-')), 'server'); dirs.push(path.dirname(server));
  fs.cpSync(path.join(repo, 'guide'), path.join(server, 'guide'), { recursive: true });
  vi.stubEnv('RI_RUNTIME_REPO', server);
  try {
    expect(guideRoot()).toBe(path.join(server, 'guide'));
    const shipped = loadGuide();
    expect(shipped?.map((page) => page.id)).toEqual(loadGuide(path.join(repo, 'guide'))?.map((page) => page.id));
    expect(shipped?.[0]?.id).toBe('index');
  } finally { vi.unstubAllEnvs(); }
});

it('keeps only this platform’s search engine, once, and the library name its binding loads', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ri-search-engines-')); dirs.push(root);
  const server = path.join(root, 'server');
  const engine = path.join(server, 'node_modules/onnxruntime-node');
  fs.mkdirSync(engine, { recursive: true });
  fs.writeFileSync(path.join(server, 'package.json'), '{"name":"server"}');
  fs.writeFileSync(path.join(engine, 'package.json'), '{"name":"onnxruntime-node","main":"index.js"}');
  const builds = {
    'darwin/arm64': ['libonnxruntime.1.31.1.dylib', 'libonnxruntime.1.dylib', 'onnxruntime_binding.node'],
    'linux/x64': ['libonnxruntime.so.1', 'onnxruntime_binding.node'],
    'linux/arm64': ['libonnxruntime.so.1', 'onnxruntime_binding.node'],
    'win32/x64': ['onnxruntime.dll', 'DirectML.dll', 'onnxruntime_binding.node'],
  };
  for (const [target, files] of Object.entries(builds)) {
    fs.mkdirSync(path.join(engine, 'bin/napi-v6', target), { recursive: true });
    for (const file of files) fs.writeFileSync(path.join(engine, 'bin/napi-v6', target, file), target);
  }
  // Three other platforms' folders, and the Mac's second copy of its library.
  expect(pruneForeignSearchEngines(server, 'darwin', 'arm64')).toBe(4);
  expect(fs.readdirSync(path.join(engine, 'bin/napi-v6'))).toEqual(['darwin']);
  expect(fs.readdirSync(path.join(engine, 'bin/napi-v6/darwin/arm64')).sort()).toEqual(['libonnxruntime.1.dylib', 'onnxruntime_binding.node']);
  // Nothing to keep on an Intel Mac, and nothing to do without the package.
  expect(pruneForeignSearchEngines(server, 'darwin', 'x64')).toBe(1);
  expect(fs.readdirSync(path.join(engine, 'bin/napi-v6'))).toEqual([]);
  expect(pruneForeignSearchEngines(path.join(root, 'elsewhere'))).toBe(0);
});
it('leaves out the speech engine build for graphics cards, wherever pnpm put it', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ri-speech-engines-')); dirs.push(root);
  // Linked, as on Linux, and hoisted, as on Windows.
  const linked = path.join(root, 'linked');
  const store = path.join(linked, 'node_modules/.pnpm');
  const build = path.join(store, '@transcribe-cpp+linux-x64-cpu-vulkan@0.6.0/node_modules/@transcribe-cpp/linux-x64-cpu-vulkan');
  const engine = path.join(store, 'transcribe-cpp@0.6.0/node_modules');
  for (const folder of [build, path.join(engine, 'transcribe-cpp'), path.join(engine, '@transcribe-cpp')]) fs.mkdirSync(folder, { recursive: true });
  fs.symlinkSync(path.relative(path.join(engine, '@transcribe-cpp'), build), path.join(engine, '@transcribe-cpp/linux-x64-cpu-vulkan'));
  fs.symlinkSync('.pnpm/transcribe-cpp@0.6.0/node_modules/transcribe-cpp', path.join(linked, 'node_modules/transcribe-cpp'));
  const hoisted = path.join(root, 'hoisted');
  const windows = path.join(hoisted, 'node_modules/@transcribe-cpp/win32-x64-cpu-vulkan');
  for (const folder of [windows, path.join(hoisted, 'node_modules/transcribe-cpp')]) fs.mkdirSync(folder, { recursive: true });
  for (const name of ['libggml-vulkan.so', 'libggml-cpu-x64.so', 'libtranscribe.so']) fs.writeFileSync(path.join(build, name), name);
  for (const name of ['ggml-vulkan.dll', 'ggml-cpu-x64.dll', 'transcribe.dll']) fs.writeFileSync(path.join(windows, name), name);
  expect(pruneSpeechGraphicsBuild(linked)).toBe(1);
  expect(fs.readdirSync(build).sort()).toEqual(['libggml-cpu-x64.so', 'libtranscribe.so']);
  expect(pruneSpeechGraphicsBuild(hoisted)).toBe(1);
  expect(fs.readdirSync(windows).sort()).toEqual(['ggml-cpu-x64.dll', 'transcribe.dll']);
  expect(pruneSpeechGraphicsBuild(hoisted)).toBe(0);
  expect(pruneSpeechGraphicsBuild(path.join(root, 'elsewhere'))).toBe(0);
});
it('ships the current build of the Vite interface and no earlier one, or stops', () => {
  const server = fs.mkdtempSync(path.join(os.tmpdir(), 'ri-package-interface-')); dirs.push(server);
  const folder = path.join(server, 'dist/interface');
  expect(() => keepCurrentInterface(server)).toThrow('pnpm interface:build');
  for (const id of ['0123456789abcdef', 'fedcba9876543210']) {
    fs.mkdirSync(path.join(folder, id), { recursive: true });
    fs.writeFileSync(path.join(folder, id, 'build.json'), '{}');
  }
  fs.writeFileSync(path.join(folder, 'current'), 'fedcba9876543210');
  expect(keepCurrentInterface(server)).toBe(1);
  expect(fs.readdirSync(folder).sort()).toEqual(['current', 'fedcba9876543210']);
  fs.rmSync(path.join(folder, 'fedcba9876543210/build.json'));
  expect(() => keepCurrentInterface(server)).toThrow('pnpm interface:build');
});
it('ships the newest Visual C++ runtime beside the speech engine on Windows, or stops', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ri-speech-runtime-')); dirs.push(root);
  const engine = path.join(root, 'server/node_modules/@transcribe-cpp/win32-x64-cpu-vulkan');
  for (const folder of [engine, path.join(root, 'server/node_modules/transcribe-cpp')]) fs.mkdirSync(folder, { recursive: true });
  const server = path.join(root, 'server');
  const programFiles = path.join(root, 'Program Files');
  expect(copySpeechCppRuntime(server, { platform: 'linux', programFiles })).toBe(null);
  expect(() => copySpeechCppRuntime(server, { platform: 'win32', programFiles })).toThrow('No Visual C++ runtime');
  for (const [version, folder, files] of [
    ['14.9.1', 'Microsoft.VC143.CRT', ['msvcp140.dll', 'vcruntime140.dll', 'vcruntime140_1.dll']],
    ['14.44.35112', 'Microsoft.VC143.CRT', ['msvcp140.dll', 'vcruntime140.dll', 'vcruntime140_1.dll']],
    // Not the runtime, and one that's incomplete.
    ['14.50.1', 'Microsoft.VC143.OpenMP', ['vcomp140.dll']],
    ['14.51.1', 'Microsoft.VC145.CRT', ['msvcp140.dll']],
  ] as const) {
    const from = path.join(programFiles, 'Microsoft Visual Studio/2022/Enterprise/VC/Redist/MSVC', version, 'x64', folder);
    fs.mkdirSync(from, { recursive: true });
    for (const name of files) fs.writeFileSync(path.join(from, name), version);
  }
  expect(copySpeechCppRuntime(server, { platform: 'win32', programFiles })).toBe('14.44.35112');
  expect(fs.readdirSync(engine).sort()).toEqual(['msvcp140.dll', 'vcruntime140.dll', 'vcruntime140_1.dll']);
  expect(fs.readFileSync(path.join(engine, 'msvcp140.dll'), 'utf8')).toBe('14.44.35112');
});
