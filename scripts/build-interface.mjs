/**
 * Builds the Vite interface into `dist/interface/<build>/`, where `<build>` is
 * a hash of what's in it (docs/vite-interface.md). Each build has an address of
 * its own, so a tab opened on one keeps loading its own files after the next.
 * `dist/interface/current` names the one a Home that starts now serves.
 *
 *   node scripts/build-interface.mjs [checkout]      (pnpm interface:build)
 *
 * Plain Node runs it, not tsx: Vite copies some of its own functions into the
 * interface, and tsx rewrites them into ones that fail in a browser.
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { createRequire, isBuiltin } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build, createLogger, loadEnv, normalizePath } from 'vite';

// Vite names files with forward slashes on Windows too.
const repo = normalizePath(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'));
const katexFonts = normalizePath(path.join(path.dirname(createRequire(import.meta.url).resolve('katex/dist/katex.min.css')), 'fonts'));
/** Earlier builds to keep, for the tabs still open on them. */
const KEEP_EARLIER = 2;

/** Packages that only work on the Home. Reaching one means server code was about to ship to browsers. */
const SERVER_PACKAGES = /^(next|better-sqlite3|sqlite-vec|drizzle-orm\/better-sqlite3|node-pty|ws|electron|@agentex\/[^/]+|@beamd\/cli)(\/|$)/;

/**
 * Fails the build when the interface's own code reaches the server, naming the import.
 * @param {string} [root]
 * @returns {import('vite').Plugin}
 */
export function serverImportsFail(root = repo) {
  /** @type {Set<string>} */
  const reached = new Set();
  return {
    name: 'ri-server-imports',
    enforce: 'pre',
    resolveId(id, importer) {
      if (!importer || importer.includes('/node_modules/')) return null;
      if (isBuiltin(id) || SERVER_PACKAGES.test(id)) reached.add(`${path.posix.relative(root, importer)} imports ${id}`);
      return null;
    },
    buildEnd(error) {
      if (!error && reached.size) this.error(`The interface reaches code that only runs on the Home:\n  ${[...reached].sort().join('\n  ')}`);
    },
  };
}

/**
 * What a build and the live server (`dev-interface.mjs`) share.
 * @param {string} root @param {'production' | 'development'} mode
 * @returns {import('vite').InlineConfig}
 */
export function shared(root, mode = 'production') {
  return {
    configFile: false,
    root,
    mode,
    base: './',
    publicDir: false,
    logLevel: 'warn',
    resolve: {
      alias: [
        { find: /^@\/lib\/navigation(\/link)?$/, replacement: `${root}/src/lib/navigation/browser.tsx` },
        { find: /^@\//, replacement: `${root}/src/` },
        // Tailwind writes KaTeX's stylesheet into ours, and its font addresses stay relative to the package.
        { find: /^fonts\/(?=KaTeX_)/, replacement: `${katexFonts}/` },
      ],
    },
    define: {
      'process.env.NODE_ENV': JSON.stringify(mode),
      'process.env': JSON.stringify({ ...loadEnv(mode, root, 'NEXT_PUBLIC_'), NODE_ENV: mode }),
    },
  };
}

/** 'use client' is for Next. A module loaded both ways is only a missed split. @type {import('rolldown').InputOptions['onwarn']} */
const onwarn = (warning, warn) => {
  if (warning.code !== 'MODULE_LEVEL_DIRECTIVE' && warning.code !== 'INEFFECTIVE_DYNAMIC_IMPORT') warn(warning);
};

/**
 * What takes running the interface's own code: each page's outline, and the Ri
 * it was made for. An outline that can't be drawn is left out, since the page
 * still works without one.
 * @param {string} root @param {string} folder Somewhere under the checkout, for the code while it runs.
 * @returns {Promise<{ contract: number; drawn: Record<string, string>; failed: string[] }>}
 */
export async function drawOutlines(root, folder) {
  await build({ ...shared(root), ssr: { noExternal: true }, build: { ssr: true, minify: false, outDir: folder, rolldownOptions: {
    input: { outlines: path.join(root, 'src/interface/draw-outlines.tsx') }, output: { entryFileNames: '[name].mjs' }, onwarn,
  } } });
  const code = await import(pathToFileURL(path.join(folder, 'outlines.mjs')).href);
  const outlines = await code.drawOutlines();
  fs.rmSync(folder, { recursive: true });
  return { contract: code.contract, ...outlines };
}

/** @typedef {{ file: string; css?: string[]; imports?: string[] }} Chunk */

/**
 * A module's own file and everything it loads with it.
 * @param {Record<string, Chunk>} manifest @param {string} key
 */
function filesOf(manifest, key) {
  /** @type {Set<string>} */ const js = new Set();
  /** @type {Set<string>} */ const css = new Set();
  /** @param {string} name */
  const visit = name => {
    const chunk = manifest[name];
    if (!chunk) throw new Error(`The interface build has no ${name}.`);
    if (js.has(chunk.file)) return;
    js.add(chunk.file);
    // A module's styles follow the ones of what it imports, the order they were written in.
    for (const next of chunk.imports ?? []) visit(next);
    for (const file of chunk.css ?? []) css.add(file);
  };
  visit(key);
  return { js: [...js], css: [...css] };
}

export async function buildInterface(checkout = repo) {
  const root = normalizePath(checkout);
  const folder = path.join(root, 'dist/interface');
  fs.mkdirSync(folder, { recursive: true });
  const staging = fs.mkdtempSync(path.join(folder, '.building-'));
  try {
    // A file a stylesheet names and nothing finds is only a warning to Vite, and a missing font or picture to a person.
    /** @type {string[]} */ const unresolved = [];
    const logger = createLogger('warn');
    const warnOnce = logger.warnOnce;
    logger.warnOnce = (message, options) => {
      if (message.includes("didn't resolve at build time")) unresolved.push(message.trim().split(' ')[0]);
      else warnOnce(message, options);
    };
    await build({
      ...shared(root),
      customLogger: logger,
      plugins: [serverImportsFail(root)],
      build: {
        outDir: staging,
        assetsDir: '',
        manifest: 'manifest.json',
        // The browsers Next builds for.
        target: ['chrome111', 'edge111', 'firefox111', 'safari16.4'],
        reportCompressedSize: false,
        chunkSizeWarningLimit: Infinity,
        rolldownOptions: {
          input: path.join(root, 'src/interface/main.tsx'),
          onwarn,
        },
      },
    });
    if (unresolved.length) throw new Error(`The interface's styles name files nothing finds:\n  ${unresolved.join('\n  ')}`);
    const manifestFile = path.join(staging, 'manifest.json');
    /** @type {Record<string, Chunk>} */
    const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
    fs.rmSync(manifestFile);
    const { contract, drawn, failed } = await drawOutlines(root, path.join(staging, 'outlines'));
    for (const [name, html] of Object.entries(drawn)) fs.writeFileSync(path.join(staging, `${name}.html`), html);
    if (failed.length) console.warn(`These pages start empty, since their outline couldn't be drawn:\n  ${failed.join('\n  ')}`);
    const main = 'src/interface/main.tsx';
    const entry = filesOf(manifest, main);
    /** @type {import('../src/service/interface-build').InterfaceBuild} */
    const record = {
      entry: manifest[main].file,
      ...entry,
      pages: Object.fromEntries(fs.readdirSync(path.join(root, 'src/interface/pages')).map(name => {
        const files = filesOf(manifest, `src/interface/pages/${name}`);
        return [path.parse(name).name, { js: files.js.filter(file => !entry.js.includes(file)), css: files.css.filter(file => !entry.css.includes(file)) }];
      })),
      contract,
    };
    fs.writeFileSync(path.join(staging, 'build.json'), JSON.stringify(record));
    const names = fs.readdirSync(staging).sort();
    const hash = createHash('sha256');
    for (const name of names) hash.update(name).update('\0').update(fs.readFileSync(path.join(staging, name)));
    const id = hash.digest('hex').slice(0, 16);
    const target = path.join(folder, id);
    if (fs.existsSync(target)) fs.rmSync(staging, { recursive: true });
    else fs.renameSync(staging, target);
    fs.utimesSync(target, new Date(), new Date());
    const pointer = path.join(folder, `current.${process.pid}`);
    fs.writeFileSync(pointer, id);
    fs.renameSync(pointer, path.join(folder, 'current'));
    const earlier = fs.readdirSync(folder).filter(name => /^[a-f0-9]{16}$/.test(name) && name !== id)
      .sort((a, b) => fs.statSync(path.join(folder, b)).mtimeMs - fs.statSync(path.join(folder, a)).mtimeMs);
    for (const name of earlier.slice(KEEP_EARLIER)) fs.rmSync(path.join(folder, name), { recursive: true });
    return { id, files: names.length };
  } catch (error) {
    fs.rmSync(staging, { recursive: true, force: true });
    throw error;
  }
}

const invoked = (() => {
  try { return import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1] ?? '')).href; } catch { return false; }
})();
if (invoked) {
  // Vite believes this over the mode it's given, and the live server and an agent's shell can have another value.
  process.env.NODE_ENV = 'production';
  buildInterface(process.argv[2]).then(
    ({ id, files }) => console.info(`Vite interface ${id} built: ${files} files.`),
    error => { console.error(error instanceof Error ? error.message : error); process.exitCode = 1; },
    // Drawing an outline leaves the app's own timers running.
  ).finally(() => process.exit());
}
