import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire, isBuiltin } from 'node:module';
import ts from 'typescript';

/** Nothing runs with source maps (no --enable-source-maps, and Next reads none in
 * production), and they were a third of what a release downloaded. */
export function pruneDependencySourceMaps(directory) {
  let removed = 0;
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const file = path.join(directory, entry.name);
    if (entry.isDirectory()) removed += pruneDependencySourceMaps(file);
    else if (entry.isFile() && /(?:\.[cm]?js|\.css|\.d\.[cm]?ts)\.map$/.test(entry.name)) {
      fs.unlinkSync(file);
      removed++;
    }
  }
  return removed;
}

/**
 * onnxruntime-node (local search's engine) publishes every platform's build in
 * one package, about 290 MB. A release keeps only its own platform's. On a Mac
 * the package also carries its library twice, under its versioned name and
 * under the name the binding loads (libonnxruntime.1.dylib): keep the second.
 * Intel Macs have no build, so nothing is kept there (Ri says search by meaning
 * isn't available on them). Returns how many folders and files it removed.
 */
export function pruneForeignSearchEngines(server, platform = process.platform, arch = process.arch) {
  let root;
  try { root = path.dirname(fs.realpathSync(createRequire(path.join(server, 'package.json')).resolve('onnxruntime-node/package.json'))); }
  catch { return 0; }
  let removed = 0;
  const bin = path.join(root, 'bin');
  if (!fs.existsSync(bin)) return 0;
  for (const napi of fs.readdirSync(bin)) {
    for (const os of fs.readdirSync(path.join(bin, napi))) {
      for (const cpu of fs.readdirSync(path.join(bin, napi, os))) {
        const folder = path.join(bin, napi, os, cpu);
        if (os !== platform || cpu !== arch) { fs.rmSync(folder, { recursive: true, force: true }); removed++; continue; }
        if (os !== 'darwin' || !fs.existsSync(path.join(folder, 'libonnxruntime.1.dylib'))) continue;
        for (const name of fs.readdirSync(folder)) {
          if (/^libonnxruntime\.\d+\.\d+\.\d+\.dylib$/.test(name)) { fs.rmSync(path.join(folder, name)); removed++; }
        }
      }
      if (fs.readdirSync(path.join(bin, napi, os)).length === 0) fs.rmdirSync(path.join(bin, napi, os));
    }
  }
  return removed;
}

/**
 * Local speech uses the processor on Linux and Windows (src/lib/stt/managed/engine.ts),
 * so the graphics-card build its packages carry there, 43 MB, stays out of a
 * release. The engine loads whichever builds it finds. Returns how many files it removed.
 */
export function pruneSpeechGraphicsBuild(server) {
  let modules;
  try { modules = path.dirname(fs.realpathSync(path.join(server, 'node_modules/transcribe-cpp'))); }
  catch { return 0; }
  const builds = path.join(modules, '@transcribe-cpp');
  if (!fs.existsSync(builds)) return 0;
  let removed = 0;
  for (const name of fs.readdirSync(builds)) {
    for (const file of ['libggml-vulkan.so', 'ggml-vulkan.dll']) {
      const library = path.join(fs.realpathSync(path.join(builds, name)), file);
      if (fs.existsSync(library)) { fs.rmSync(library); removed++; }
    }
  }
  return removed;
}

/**
 * A release serves one build of the Vite interface (docs/vite-interface.md).
 * A checkout keeps earlier ones for the tabs still open on them, 22 MB each,
 * so those stay out. Stops when the current one isn't there.
 */
export function keepCurrentInterface(server) {
  const folder = path.join(server, 'dist/interface');
  const current = path.join(folder, 'current');
  const id = fs.existsSync(current) ? fs.readFileSync(current, 'utf8').trim() : '';
  if (!/^[a-f0-9]{16}$/.test(id) || !fs.existsSync(path.join(folder, id, 'build.json'))) throw new Error('The Vite interface is missing. Run pnpm interface:build.');
  const earlier = fs.readdirSync(folder).filter((name) => name !== 'current' && name !== id);
  for (const name of earlier) fs.rmSync(path.join(folder, name), { recursive: true });
  return earlier.length;
}

const CPP_RUNTIME = ['msvcp140.dll', 'vcruntime140.dll', 'vcruntime140_1.dll'];

/**
 * The speech engine on Windows is built with Visual C++, whose runtime a new PC
 * may not have. Its files go beside the engine, where Windows looks first, from
 * the Visual Studio that builds the installer (Microsoft's "app-local"
 * deployment, for the files in its Redist folder).
 */
export function copySpeechCppRuntime(server, { platform = process.platform, programFiles = process.env.ProgramFiles ?? 'C:\\Program Files' } = {}) {
  if (platform !== 'win32') return null;
  const found = [];
  const list = (folder) => (fs.existsSync(folder) ? fs.readdirSync(folder).map((name) => path.join(folder, name)) : []);
  for (const year of list(path.join(programFiles, 'Microsoft Visual Studio'))) {
    for (const edition of list(year)) for (const version of list(path.join(edition, 'VC/Redist/MSVC'))) {
      for (const folder of list(path.join(version, 'x64'))) {
        if (/^Microsoft\.VC\d+\.CRT$/.test(path.basename(folder)) && CPP_RUNTIME.every((name) => fs.existsSync(path.join(folder, name)))) found.push({ version: path.basename(version), folder });
      }
    }
  }
  const newest = found.sort((a, b) => a.version.localeCompare(b.version, 'en', { numeric: true })).at(-1);
  if (!newest) throw new Error('No Visual C++ runtime to ship with local speech. Install the Visual Studio C++ build tools.');
  const engine = path.join(path.dirname(fs.realpathSync(path.join(server, 'node_modules/transcribe-cpp'))), '@transcribe-cpp/win32-x64-cpu-vulkan');
  for (const name of CPP_RUNTIME) fs.copyFileSync(path.join(newest.folder, name), path.join(engine, name));
  return newest.version;
}

/** Names electron-builder's AppImage target never copies. It stages the packed app
 * through builder-util's copyDir, whose walk skips these names outright and makes a
 * folder only when something is copied into it. */
export const INSTALLER_SKIPPED_NAMES = new Set(['.gitkeep', '.DS_Store']);

/** Removes what the AppImage would drop: files with those names, then every folder
 * left with nothing in it. Run on the staged resources before the manifest and the
 * runtime archive are made, so the runtime, its manifest and every installer hold
 * the same files, and the release check comparing them passes. Returns how many
 * files and folders it removed. */
export function removeWhatInstallersDrop(directory) {
  let removed = 0;
  const visit = (folder) => {
    let kept = 0;
    for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
      const file = path.join(folder, entry.name);
      if (INSTALLER_SKIPPED_NAMES.has(entry.name)) { fs.rmSync(file, { recursive: true, force: true }); removed++; }
      else if (entry.isDirectory() && !visit(file)) { fs.rmdirSync(file); removed++; }
      else kept++;
    }
    return kept > 0;
  };
  visit(directory);
  return removed;
}

/** pnpm's deploy leaves a second copy of every package under .pnpm/@, which no link
 * points at. Refuses if one ever does, so a new pnpm can't quietly break a release. */
export function removeUnusedPackageCopy(server) {
  const copy = path.join(server, 'node_modules/.pnpm/@');
  if (!fs.existsSync(copy)) return false;
  const check = (directory) => {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const file = path.join(directory, entry.name);
      if (entry.isDirectory()) { if (file !== copy) check(file); continue; }
      if (!entry.isSymbolicLink()) continue;
      const target = path.resolve(directory, fs.readlinkSync(file));
      if (target === copy || target.startsWith(`${copy}${path.sep}`)) throw new Error(`${path.relative(server, file)} links into node_modules/.pnpm/@, which packaging removes as unused. Check what this pnpm does with that folder.`);
    }
  };
  check(server);
  fs.rmSync(copy, { recursive: true, force: true });
  return true;
}

/** sqlite-vec finds its extension in a sibling package using __dirname.
 * Windows materializes Next's junctions, so preserve that sibling layout. */
export function copyNextVectorExtension(server) {
  if (process.platform !== 'win32') return;
  const modules = path.join(server, '.next-desktop/node_modules');
  if (!fs.existsSync(modules) || !fs.readdirSync(modules).some(name => /^sqlite-vec-[a-f0-9]+$/.test(name))) return;
  const native = 'sqlite-vec-windows-x64';
  fs.cpSync(path.join(server, 'node_modules', native), path.join(modules, native), { recursive: true });
}

/** Node's default copy resolves symlinks to the staging directory. Rebase them
 * before removing staging, then reject every link escaping the shipped tree. */
export function rebaseResourceLinks(root, sourceRoot, server) {
  const sourceRoots = [...new Set([path.resolve(sourceRoot), fs.realpathSync(sourceRoot)])];
  const links = [];
  const inside = (parent, child) => child === parent || child.startsWith(`${parent}${path.sep}`);
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const file = path.join(dir, entry.name);
      if (entry.isSymbolicLink()) links.push(file);
      else if (entry.isDirectory()) walk(file);
    }
  };
  walk(root);
  for (const link of links) {
    const target = path.resolve(path.dirname(link), fs.readlinkSync(link));
    const source = sourceRoots.find((candidate) => inside(candidate, target));
    let mapped = source ? path.join(root, path.relative(source, target)) : target;
    // Windows Next externals are absolute junctions into the build checkout.
    // Resolve those against the deployed graph, which is hoisted on Windows.
    if (process.platform === 'win32' && server && !inside(root, mapped) && inside(path.join(server, '.next-desktop/node_modules'), link)) {
      const original = JSON.parse(fs.readFileSync(path.join(target, 'package.json'), 'utf8'));
      mapped = path.join(server, 'node_modules', original.name);
      const deployed = JSON.parse(fs.readFileSync(path.join(mapped, 'package.json'), 'utf8'));
      if (original.name !== deployed.name || original.version !== deployed.version) throw new Error(`Next external does not match the deployed package: ${original.name}`);
    }
    if (!inside(root, mapped)) throw new Error(`Packaged symlink escapes resources: ${path.relative(root, link)}`);
    fs.unlinkSync(link);
    // Windows junctions carry absolute targets and NSIS cannot install them
    // portably. The Windows deployment is hoisted, so only build asset links
    // remain and can be shipped as ordinary files/directories.
    if (process.platform === 'win32') fs.cpSync(mapped, link, { recursive: true, dereference: true });
    else fs.symlinkSync(path.relative(path.dirname(link), mapped), link);
  }
  const physicalRoot = fs.realpathSync(root);
  for (const link of links) {
    if (!inside(physicalRoot, fs.realpathSync(link))) throw new Error(`Packaged dependency is not portable: ${path.relative(root, link)}`);
  }
  return links.length;
}

/** Checkout folders that ship beside the server as they are: static files,
 * migrations, the bundled skills, the user guide that `read_docs` and the
 * website read (src/lib/guide/guide.ts finds it at `<server>/guide`), the
 * audio decoder with its license and source (src/lib/stt/managed/decoder.ts),
 * and the built CLI and service. */
export const SERVER_FOLDERS = ['public', 'drizzle', 'skills', 'guide', 'assets/audio-decoder', 'dist'];
export const SHELL_ENTRYPOINTS = ['main.cjs', 'preload.cjs', 'maintenance-preload.cjs', 'companion-preload.cjs', 'local-preload.cjs', 'find-preload.cjs', 'page-preload.cjs', 'team-navigation.cjs'];
export const MAC_SIGN_IGNORE = ['Contents/Resources/server(?:/|$)', 'Contents/Resources/node(?:/|$)'];
export const MAC_MINIMUM_SYSTEM_VERSION = '13.5';
/** What a Mac's Info.plist and a Linux desktop entry say Ri opens. The web is so it can be chosen as
 * the default browser (desktop/default-browser.ts). Windows has its own list, in windows-installer.nsh. */
export const PROTOCOLS = [{ name: 'Ri OAuth callback', schemes: ['ri'] }, { name: 'Web site URL', role: 'Viewer', schemes: ['http', 'https'] }];
/** System Settings only lists a browser that opens saved pages too. Not to be the first choice for them until it is one. */
export const MAC_DOCUMENT_TYPES = [
  { CFBundleTypeName: 'HTML document', CFBundleTypeRole: 'Viewer', LSHandlerRank: 'Alternate', LSItemContentTypes: ['public.html'] },
  { CFBundleTypeName: 'XHTML document', CFBundleTypeRole: 'Viewer', LSHandlerRank: 'Alternate', LSItemContentTypes: ['public.xhtml'] },
];
/** What macOS says when it asks for each, once for all of Ri. */
export const MAC_USAGE = {
  NSMicrophoneUsageDescription: 'Ri uses the microphone when you record a voice message, and on sites you allow in its browser.',
  NSCameraUsageDescription: 'Ri uses the camera when you scan a pairing code, and on sites you allow in its browser.',
};
/** Electron lets a page opened from a file read every other file and send what it finds anywhere. Ri opens
 * saved web pages (desktop/browser-pane.ts), so it's turned off, as in Chrome. The change breaks the signature
 * Electron comes with, which a Mac won't run without, so a build that nobody signs afterwards signs it again. */
export const electronFuses = (/** @type {{ platform?: NodeJS.Platform, identity: string | null }} */ { platform = process.platform, identity }) =>
  ({ grantFileProtocolExtraPrivileges: false, resetAdHocDarwinSignature: platform === 'darwin' && identity === null });
export const LINUX_ICON_RELATIVE_PATH = 'assets/brand/icons/icon-512.png';

/** What the app's own part is: its bundles and its Electron. It leaves out the
 * version in its package.json, so a release that only changed pages and server
 * code has the same part, and nobody downloads the app for it. */
export function appPartId(bundles, electronVersion, entries = SHELL_ENTRYPOINTS) {
  const hash = createHash('sha256').update(electronVersion);
  for (const name of entries) hash.update(name).update(fs.readFileSync(path.join(bundles, name)));
  return hash.digest('hex');
}

/** New companion releases must contain role setup, supervised worker and the
 * offline appearance assets used before a Home or Next.js can start.
 * Validate at publication, without rejecting prior Home-only rollback runtimes. */
export function assertCompanionPackage(server, shell) {
  const serverFiles = ['dist/desktop/connection-setup-entry.cjs', 'dist/service/worker.cjs', 'src/styles/theme.css',
    'public/fonts/inter-latin.woff2', 'public/fonts/OFL.txt', 'public/brand/ri-mark-white.svg'];
  const shellFiles = SHELL_ENTRYPOINTS;
  for (const file of [...serverFiles.map(file => path.join(server, file)), ...shellFiles.map(file => path.join(shell, file))]) {
    if (!fs.existsSync(file) || !fs.lstatSync(file).isFile()) throw new Error(`Companion package entry is missing or unsafe: ${file}`);
  }
}

/** The Electron shell has no node_modules. Its bundled entrypoints may only
 * load Electron or Node builtins, never the app's separate Node/native graph.
 * Parse JavaScript so comments, strings, escaped specifiers and multiline calls
 * cannot hide a missing dependency or create a false positive. */
export function assertShellDependencies(shell) {
  let bundles = 0;
  const walk = (directory) => {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const file = path.join(directory, entry.name);
      if (entry.isSymbolicLink()) throw new Error(`Shell dependency boundary: unsafe symlink ${path.relative(shell, file)}`);
      if (entry.isDirectory()) { walk(file); continue; }
      if (!/\.(?:cjs|mjs|js)$/.test(entry.name)) continue;
      if (!entry.isFile()) throw new Error(`Shell dependency boundary: unsafe bundle ${path.relative(shell, file)}`);
      bundles++;
      const source = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
      const fail = (node, message) => {
        const { line, character } = source.getLineAndCharacterOfPosition(node.getStart(source));
        throw new Error(`Shell dependency boundary: ${path.relative(shell, file)}:${line + 1}:${character + 1} ${message}`);
      };
      if (source.parseDiagnostics.length) fail(source, 'contains invalid JavaScript');
      const check = (node, specifier) => {
        if (!specifier || !ts.isStringLiteralLike(specifier)) fail(node, 'uses a computed module loader');
        if (specifier.text !== 'electron' && !isBuiltin(specifier.text)) fail(node, `loads external module ${JSON.stringify(specifier.text)}. Bundle it or move it to the separate Node runtime.`);
      };
      const visit = (node) => {
        if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier) check(node, node.moduleSpecifier);
        if (ts.isCallExpression(node)) {
          const callee = node.expression;
          const identifier = ts.isIdentifier(callee) ? callee.text : null;
          const property = ts.isPropertyAccessExpression(callee) ? callee.name.text
            : ts.isElementAccessExpression(callee) && ts.isStringLiteralLike(callee.argumentExpression) ? callee.argumentExpression.text : null;
          const requireResolve = property === 'resolve' && ts.isIdentifier(callee.expression) && ['require', '__require'].includes(callee.expression.text);
          if (callee.kind === ts.SyntaxKind.ImportKeyword || ['require', '__require'].includes(identifier) || property === 'require' || requireResolve) check(node, node.arguments[0]);
          // A fresh loader hides its target behind an alias. The shell never
          // needs one because all accepted dependencies resolve directly.
          if (identifier === 'createRequire' || property === 'createRequire') fail(node, 'creates an indirect module loader');
        }
        ts.forEachChild(node, visit);
      };
      visit(source);
    }
  };
  walk(shell);
  if (!bundles) throw new Error('Shell dependency boundary: no shell bundles found');
  return bundles;
}

/** Every BrowserWindow preload named by source must be in the shipped shell. */
export function assertWindowPreloadsShipped(desktopSource, entries = SHELL_ENTRYPOINTS) {
  const missing = [];
  const files = fs.readdirSync(desktopSource, { recursive: true }).filter(file => file.endsWith('.ts') && !/(?:test|smoke)\.ts$/.test(file));
  for (const file of files) {
    const source = ts.createSourceFile(file, fs.readFileSync(path.join(desktopSource, file), 'utf8'), ts.ScriptTarget.Latest, true);
    const bindings = new Map();
    const collectBindings = node => {
      if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) bindings.set(node.name.text, node.initializer);
      ts.forEachChild(node, collectBindings);
    };
    collectBindings(source);
    // Resolve ordinary static declarations, never execute source or infer a
    // runtime destination. Packaging still validates the real built inventory.
    const value = (node, seen = new Set()) => {
      if (ts.isStringLiteralLike(node)) return node.text;
      if (ts.isIdentifier(node)) {
        if (node.text === '__dirname') return '';
        if (seen.has(node.text) || !bindings.has(node.text)) return null;
        return value(bindings.get(node.text), new Set([...seen, node.text]));
      }
      if (ts.isTemplateExpression(node)) {
        let text = node.head.text;
        for (const span of node.templateSpans) { const part = value(span.expression, seen); if (part === null) return null; text += part + span.literal.text; }
        return text;
      }
      if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && ['join', 'resolve'].includes(node.expression.name.text)) {
        const parts = node.arguments.map(arg => value(arg, seen));
        if (parts.every(part => part !== null)) return path.posix.join(...parts);
      }
      return null;
    };
    const inspect = (node, seen = new Set()) => {
      const resolved = value(node, seen);
      if (resolved !== null) {
        if (resolved.endsWith('.cjs')) {
          const name = resolved.replace(/^\/+/, '');
          if (!entries.includes(name)) missing.push(`${file}: ${name}`);
        }
        return;
      }
      if (ts.isIdentifier(node) && bindings.has(node.text) && !seen.has(node.text)) inspect(bindings.get(node.text), new Set([...seen, node.text]));
      else ts.forEachChild(node, child => inspect(child, seen));
    };
    const visit = node => {
      if (ts.isPropertyAssignment(node) && node.name.getText(source).replace(/['"]/g, '') === 'preload') inspect(node.initializer);
      if (ts.isShorthandPropertyAssignment(node) && node.name.text === 'preload') inspect(node.name);
      if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === 'registerPreloadScript') for (const arg of node.arguments) inspect(arg);
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  if (missing.length) throw new Error('Unshipped window preloads: ' + [...new Set(missing)].join(', '));
}
