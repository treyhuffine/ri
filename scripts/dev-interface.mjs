/**
 * Live editing for a version of the interface of your own (docs/vite-interface.md):
 * a save in this checkout shows at once in every browser and app that chose it.
 *
 *   node scripts/dev-interface.mjs      (pnpm interface:dev)
 *
 * Only the interface runs here. The page, its data and its sign-in are the
 * Home's, which finds this server by `dist/interface/live.json` and passes the
 * browser's requests on, so a phone needs no address of its own for it.
 *
 * Plain Node runs it, not tsx, for the reason `build-interface.mjs` gives.
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import react from '@vitejs/plugin-react';
import { createServer, normalizePath } from 'vite';
import { shared } from './build-interface.mjs';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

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

const invoked = (() => {
  try { return import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1] ?? '')).href; } catch { return false; }
})();
if (invoked) {
  serveInterface().then(({ folder, port, close }) => {
    const link = `/interface?${new URLSearchParams({ folder, name: path.basename(folder) })}`;
    console.info(`Live editing is running for ${folder} (port ${port}).\n\nTo use it, open this address on your Ri and add the folder. Once is enough:\n  ${link}\n`);
    let closing = false;
    for (const signal of /** @type {const} */ (['SIGINT', 'SIGTERM', 'SIGHUP'])) {
      process.on(signal, () => { if (!closing) { closing = true; void close().finally(() => process.exit(0)); } });
    }
  }, error => { console.error(error instanceof Error ? error.message : error); process.exitCode = 1; });
}
