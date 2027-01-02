/**
 * Live editing for a version of the interface of your own (docs/vite-interface.md):
 * a save in this checkout shows at once in every browser and app that chose it.
 *
 *   node scripts/dev-interface.mjs             (pnpm interface:dev)
 *   node scripts/dev-interface.mjs --screens   (under pnpm dev)
 *
 * It also builds the folder each time edits pause, so the version is still
 * there when this stops: after an update of Ri, or a restart of the computer.
 *
 * Only the interface runs here. The page, its data and its sign-in are the
 * Home's, which finds this server by `dist/interface/live.json` and passes the
 * browser's requests on, so a phone needs no address of its own for it.
 *
 * Plain Node runs it, not tsx, for the reason `build-interface.mjs` gives.
 */
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import react from '@vitejs/plugin-react';
import { createServer, normalizePath } from 'vite';
import { shared } from './build-interface.mjs';

const scripts = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(scripts, '..');
/** How long edits have to pause before a build, since an agent saves many files in a row. */
const PAUSE = 3000;

/** The same id the Home gives this folder (`ownId` in `src/service/own-interface.ts`). @param {string} folder */
const ownId = folder => `own-${createHash('sha256').update(folder).digest('hex').slice(0, 12)}`;

export async function serveInterface(checkout = repo) {
  const folder = fs.realpathSync.native(checkout);
  const root = normalizePath(folder);
  const id = ownId(folder);
  const base = `/_interface/${id}/live/`;
  const server = await createServer({
    ...shared(root, 'development'),
    base,
    appType: 'custom',
    plugins: [react(), {
      name: 'ri-home',
      configureServer(vite) {
        // What the Home asks before it writes each page.
        vite.middlewares.use(`${base}__ri`, (_request, response, next) => {
          Promise.all([
            vite.ssrLoadModule('/src/interface/contract.ts'),
            vite.transformIndexHtml('/', '<head><script type="module" src="/src/interface/main.tsx"></script></head>'),
          ]).then(([{ INTERFACE_CONTRACT }, html]) => {
            response.setHeader('content-type', 'application/json');
            response.end(JSON.stringify({ id, contract: INTERFACE_CONTRACT, head: /<head>([\s\S]*)<\/head>/.exec(html)?.[1] }));
          }).catch(next);
        });
      },
    }],
    server: {
      host: '127.0.0.1',
      // Someone is using Ri while an agent edits it. Until broken code works again, the screen stays as it was, and the error is in this server's log.
      hmr: { overlay: false },
      // A worktree can borrow another checkout's packages.
      fs: { allow: [root, normalizePath(fs.realpathSync(path.join(root, 'node_modules')))] },
      warmup: { clientFiles: ['./src/interface/main.tsx', './src/interface/pages/dashboard.tsx'] },
    },
    optimizeDeps: { entries: ['src/interface/main.tsx', 'src/interface/pages/*.tsx'] },
  });
  await server.listen();
  const address = server.httpServer?.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  const record = path.join(root, 'dist/interface/live.json');
  fs.mkdirSync(path.dirname(record), { recursive: true });
  fs.writeFileSync(record, JSON.stringify({ port }));
  return {
    id, folder, port, server,
    async close() {
      // Another one can have started in this folder since.
      try { if (JSON.parse(fs.readFileSync(record, 'utf8')).port === port) fs.rmSync(record); } catch { /* It's gone already. */ }
      await server.close();
    },
  };
}

/**
 * Builds the folder once, and again each time its edits pause. A build that
 * fails leaves the last one. Each is a process of its own, so a page never
 * waits for one. Returns a function that builds anything still waiting.
 * @param {Pick<Awaited<ReturnType<typeof serveInterface>>, 'folder' | 'server'>} live
 */
export function keepBuilt({ folder, server }) {
  let changed = false;
  /** @type {NodeJS.Timeout | undefined} */ let timer;
  let building = Promise.resolve();
  const build = () => {
    clearTimeout(timer);
    building = building.then(() => {
      if (!changed) return;
      changed = false;
      return new Promise(done => {
        spawn(process.execPath, [path.join(scripts, 'build-interface.mjs'), folder], { stdio: ['ignore', 'ignore', 'inherit'] })
          .once('error', () => done()).once('exit', () => done());
      });
    });
    return building;
  };
  const wait = () => {
    changed = true;
    clearTimeout(timer);
    timer = setTimeout(build, PAUSE);
  };
  const source = `${normalizePath(folder)}/src/`;
  server.watcher.on('all', (_event, file) => { if (normalizePath(file).startsWith(source)) wait(); });
  wait();
  return build;
}

const invoked = (() => {
  try { return import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1] ?? '')).href; } catch { return false; }
})();
if (invoked) {
  serveInterface().then(live => {
    const { folder, port } = live;
    // Under `pnpm dev` they're this checkout's own Home's, which has no need of a build.
    const screensOnly = process.argv.includes('--screens');
    const finishBuild = screensOnly ? async () => {} : keepBuilt(live);
    process.send?.('ready');
    if (!screensOnly) console.info(`Live editing is running for ${folder} (port ${port}). Each time edits pause, it also builds the folder, which Ri shows once this stops.\n\nTo use it, open this address on your Ri, or add the folder in Settings, General, Interface:\n  /interface?${new URLSearchParams({ folder })}\n`);
    let closing = false;
    for (const signal of /** @type {const} */ (['SIGINT', 'SIGTERM', 'SIGHUP'])) {
      process.on(signal, () => { if (!closing) { closing = true; void Promise.allSettled([live.close(), finishBuild()]).then(() => process.exit(0)); } });
    }
  }, error => { console.error(error instanceof Error ? error.message : error); process.exitCode = 1; });
}
